import base64

from django.test import SimpleTestCase, TestCase, override_settings

import jwt
import responses
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from parameterized import parameterized
from rest_framework.test import APIClient

from posthog.egress.web_push import push_service_for_endpoint
from posthog.models import Organization, User

from products.notifications.backend.facade.contracts import WebPushMessage
from products.notifications.backend.models import WebPushSubscription
from products.notifications.backend.web_push import encrypt_payload, send_web_push, vapid_authorization


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def _b64_decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


_VAPID_KEY = ec.generate_private_key(ec.SECP256R1())
_VAPID_SETTINGS = {
    "WEB_PUSH_VAPID_PRIVATE_KEY": _b64(_VAPID_KEY.private_numbers().private_value.to_bytes(32, "big")),
    "WEB_PUSH_VAPID_PUBLIC_KEY": _b64(
        _VAPID_KEY.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    ),
    "WEB_PUSH_VAPID_SUBJECT": "mailto:push@example.com",
}


def _browser_keys() -> tuple[str, str]:
    browser_key = ec.generate_private_key(ec.SECP256R1())
    p256dh = browser_key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    return _b64(p256dh), _b64(b"0123456789abcdef")


class TestWebPushProtocol(SimpleTestCase):
    def test_encryption_matches_the_rfc_8291_test_vector(self):
        as_private_key = ec.derive_private_key(
            int.from_bytes(_b64_decode("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"), "big"), ec.SECP256R1()
        )

        body = encrypt_payload(
            b"When I grow up, I want to be a watermelon",
            ua_public_b64="BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
            auth_secret_b64="BTBZMqHH6r4Tts7J_aSIgg",
            salt=_b64_decode("DGv6ra1nlYgDCS1FRnbzlw"),
            as_private_key=as_private_key,
        )

        self.assertEqual(
            _b64(body),
            "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6"
            "PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
        )

    @override_settings(**_VAPID_SETTINGS)
    def test_vapid_token_is_signed_for_the_push_service_origin(self):
        header = vapid_authorization("https://fcm.googleapis.com/fcm/send/abc123", now=1_700_000_000)

        token, key = header.removeprefix("vapid t=").split(", k=")
        self.assertEqual(key, _VAPID_SETTINGS["WEB_PUSH_VAPID_PUBLIC_KEY"])
        claims = jwt.decode(
            token,
            _VAPID_KEY.public_key(),
            algorithms=["ES256"],
            audience="https://fcm.googleapis.com",
            options={"verify_exp": False},
        )
        self.assertEqual(claims["sub"], "mailto:push@example.com")
        self.assertEqual(claims["exp"], 1_700_000_000 + 12 * 60 * 60)

    @parameterized.expand(
        [
            ("https://fcm.googleapis.com/fcm/send/abc", "fcm"),
            ("https://updates.push.services.mozilla.com/wpush/v2/abc", "mozilla"),
            ("https://web.push.apple.com/QGuQyavXutnMH", "apple"),
            ("https://wns2-par02p.notify.windows.com/w/?token=abc", "wns"),
            ("http://fcm.googleapis.com/fcm/send/abc", None),
            ("https://fcm.googleapis.com.example.com/abc", None),
            ("https://evilfcm.googleapis.com.attacker.example/abc", None),
            ("https://user:pass@fcm.googleapis.com/abc", None),
            ("https://fcm.googleapis.com:8443/abc", None),
            ("https://169.254.169.254/latest/meta-data", None),
            ("not a url", None),
        ]
    )
    def test_only_known_push_services_are_accepted(self, endpoint, expected):
        self.assertEqual(push_service_for_endpoint(endpoint), expected)


@override_settings(**_VAPID_SETTINGS)
class TestSendWebPush(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(email="push@example.com", first_name="Push", password="password")
        self.other_user = User.objects.create_user(email="other@example.com", first_name="Other", password="password")

    def _subscribe(self, user: User, endpoint: str) -> WebPushSubscription:
        p256dh, auth = _browser_keys()
        return WebPushSubscription.objects.create(user=user, endpoint=endpoint, p256dh=p256dh, auth=auth)

    def test_sends_to_every_subscription_and_deletes_gone_ones(self):
        chrome = self._subscribe(self.user, "https://fcm.googleapis.com/fcm/send/chrome")
        firefox = self._subscribe(self.user, "https://updates.push.services.mozilla.com/wpush/v2/firefox")
        safari = self._subscribe(self.user, "https://web.push.apple.com/safari")
        self._subscribe(self.other_user, "https://fcm.googleapis.com/fcm/send/someone-else")

        with responses.RequestsMock() as push_services:
            push_services.post(chrome.endpoint, status=201)
            push_services.post(firefox.endpoint, status=410)
            push_services.post(safari.endpoint, status=404)
            result = send_web_push(
                self.user.id,
                WebPushMessage(title="Title", body="Body", url="/project/1/ai?chat=c", tag="c"),
                source="test",
                topic="c",
            )
            sent = {call.request.url: call.request for call in push_services.calls}

        self.assertEqual((result.accepted, result.removed, result.failed), (1, 2, 0))
        self.assertEqual(set(sent), {chrome.endpoint, firefox.endpoint, safari.endpoint})
        request = sent[chrome.endpoint]
        self.assertEqual(request.headers["Content-Encoding"], "aes128gcm")
        self.assertEqual(request.headers["Topic"], "c")
        self.assertTrue(request.headers["Authorization"].startswith("vapid t="))
        self.assertNotIn(b"Title", request.body)
        self.assertEqual(
            sorted(WebPushSubscription.objects.values_list("endpoint", flat=True)),
            ["https://fcm.googleapis.com/fcm/send/chrome", "https://fcm.googleapis.com/fcm/send/someone-else"],
        )
        chrome.refresh_from_db()
        self.assertIsNotNone(chrome.last_success_at)

    @override_settings(WEB_PUSH_VAPID_PRIVATE_KEY="")
    def test_sends_nothing_without_a_vapid_key(self):
        self._subscribe(self.user, "https://fcm.googleapis.com/fcm/send/chrome")

        with responses.RequestsMock():
            result = send_web_push(self.user.id, WebPushMessage(title="T", body="B", url="/"), source="test")

        self.assertEqual(result.accepted, 0)


@override_settings(**_VAPID_SETTINGS)
class TestWebPushSubscriptionAPI(TestCase):
    def setUp(self):
        self.organization = Organization.objects.create(name="Org")
        self.user = User.objects.create_and_join(self.organization, "push@example.com", "password")
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def _register(self, endpoint: str):
        p256dh, auth = _browser_keys()
        return self.client.post(
            "/api/web_push_subscriptions/",
            {"endpoint": endpoint, "keys": {"p256dh": p256dh, "auth": auth}},
            format="json",
        )

    def test_registering_a_browser_stores_it_for_the_current_user(self):
        response = self._register("https://fcm.googleapis.com/fcm/send/chrome")

        self.assertEqual(response.status_code, 201, response.json())
        subscription = WebPushSubscription.objects.get()
        self.assertEqual(subscription.user_id, self.user.id)
        self.assertEqual(str(subscription.id), response.json()["id"])

    def test_a_browser_registered_by_someone_else_moves_to_the_current_user(self):
        previous = User.objects.create_and_join(self.organization, "previous@example.com", "password")
        WebPushSubscription.objects.create(
            user=previous, endpoint="https://fcm.googleapis.com/fcm/send/shared", p256dh="old", auth="old"
        )

        self._register("https://fcm.googleapis.com/fcm/send/shared")

        subscription = WebPushSubscription.objects.get()
        self.assertEqual(subscription.user_id, self.user.id)
        self.assertNotEqual(subscription.p256dh, "old")

    def test_an_endpoint_outside_the_push_services_is_refused(self):
        response = self._register("https://attacker.example/collect")

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["attr"], "endpoint")
        self.assertFalse(WebPushSubscription.objects.exists())

    def test_unsubscribing_removes_only_this_browser_of_the_current_user(self):
        other_user = User.objects.create_and_join(self.organization, "other@example.com", "password")
        this_browser = "https://fcm.googleapis.com/fcm/send/this"
        my_other_browser = "https://updates.push.services.mozilla.com/wpush/v2/mine"
        someone_elses_browser = "https://fcm.googleapis.com/fcm/send/theirs"
        WebPushSubscription.objects.create(user=self.user, endpoint=this_browser, p256dh="k", auth="a")
        WebPushSubscription.objects.create(user=self.user, endpoint=my_other_browser, p256dh="k", auth="a")
        WebPushSubscription.objects.create(user=other_user, endpoint=someone_elses_browser, p256dh="k", auth="a")

        status_codes = [
            self.client.post(
                "/api/web_push_subscriptions/unsubscribe/", {"endpoint": endpoint}, format="json"
            ).status_code
            for endpoint in (this_browser, this_browser, someone_elses_browser)
        ]

        self.assertEqual(status_codes, [204, 204, 204])
        self.assertEqual(
            set(WebPushSubscription.objects.values_list("user_id", "endpoint")),
            {(self.user.id, my_other_browser), (other_user.id, someone_elses_browser)},
        )

    def test_config_returns_the_public_key_browsers_subscribe_with(self):
        response = self.client.get("/api/web_push_subscriptions/config/")

        self.assertEqual(response.json(), {"vapid_public_key": _VAPID_SETTINGS["WEB_PUSH_VAPID_PUBLIC_KEY"]})


class TestWebPushServiceWorker(TestCase):
    def test_worker_is_served_from_the_root_without_a_session(self):
        response = APIClient().get("/notifications-sw.js")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Content-Type"], "application/javascript; charset=utf-8")
        self.assertIn(b"showNotification", response.content)
