"""Web Push: a notification channel to every browser where a user enabled notifications.

Any notification type can send through it. A message is encrypted for each browser (RFC 8291),
signed with the PostHog VAPID key (RFC 8292) and posted to the browser's push service (RFC 8030),
which delivers it to the service worker even when no PostHog tab is open.

Sending makes one HTTP call per subscription, so callers run it from a Celery task, never inline.
"""

from __future__ import annotations

import os
import hmac
import time
import base64
import hashlib
from dataclasses import dataclass
from urllib.parse import urlparse

from django.conf import settings
from django.db import transaction
from django.utils import timezone

import jwt
import requests
import structlog
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from prometheus_client import Counter

from posthog.egress.web_push import push_service_for_endpoint, web_push_request

from products.notifications.backend.facade.contracts import WebPushMessage, WebPushSubscriptionData
from products.notifications.backend.models import WebPushSubscription

logger = structlog.get_logger(__name__)

WEB_PUSH_DELIVERY_OUTCOMES_TOTAL = Counter(
    "posthog_web_push_delivery_outcomes_total",
    "Web Push deliveries per subscription, by outcome. Accepted means the push service took the message.",
    labelnames=["source", "outcome"],
)

# One record holds the whole payload, which WebPushMessage keeps under this size.
_RECORD_SIZE = 4096
_VAPID_TOKEN_LIFETIME_SECONDS = 12 * 60 * 60
_REQUEST_TIMEOUT_SECONDS = 10
_GONE_STATUSES = (404, 410)


@dataclass(frozen=True)
class WebPushResult:
    accepted: int = 0
    removed: int = 0
    failed: int = 0


def web_push_configured() -> bool:
    return bool(settings.WEB_PUSH_VAPID_PRIVATE_KEY and settings.WEB_PUSH_VAPID_PUBLIC_KEY)


def vapid_public_key() -> str | None:
    """The key browsers subscribe with, or None when Web Push is not configured here."""
    return settings.WEB_PUSH_VAPID_PUBLIC_KEY if web_push_configured() else None


def register_web_push_subscription(
    user_id: int, *, endpoint: str, p256dh: str, auth: str, user_agent: str
) -> WebPushSubscriptionData:
    """Store this browser for ``user_id``. The caller has checked the endpoint is a push service."""
    with transaction.atomic():
        # An endpoint identifies one browser profile. If someone else used to be signed in on it, it
        # now belongs to this user, so the previous user's notifications stop reaching this browser.
        subscription, _ = WebPushSubscription.objects.update_or_create(
            endpoint=endpoint,
            defaults={"user_id": user_id, "p256dh": p256dh, "auth": auth, "user_agent": user_agent[:512]},
        )
    return WebPushSubscriptionData(id=subscription.id, created_at=subscription.created_at)


def remove_web_push_subscription(user_id: int, *, endpoint: str) -> None:
    """Forget this browser for ``user_id``. A browser that belongs to someone else is left alone."""
    WebPushSubscription.objects.filter(user_id=user_id, endpoint=endpoint).delete()


def has_web_push_subscriptions(user_id: int) -> bool:
    return web_push_configured() and WebPushSubscription.objects.filter(user_id=user_id).exists()


def enqueue_web_push(user_id: int, message: WebPushMessage, *, source: str, topic: str | None = None) -> None:
    """Send ``message`` from a Celery worker. Call it after the caller's transaction commits."""
    from products.notifications.backend.tasks.tasks import send_web_push_task

    message.to_payload()  # Fail here, in the caller, on a payload no push service would accept.
    send_web_push_task.delay(
        user_id,
        title=message.title,
        body=message.body,
        url=message.url,
        source=source,
        tag=message.tag,
        data=message.data,
        topic=topic,
    )


def send_web_push(user_id: int, message: WebPushMessage, *, source: str, topic: str | None = None) -> WebPushResult:
    """Push ``message`` to every browser subscribed for ``user_id``.

    A subscription the push service reports as gone (404 or 410) is deleted. ``topic`` lets the
    push service drop an older undelivered message with the same topic.
    """
    if not web_push_configured():
        WEB_PUSH_DELIVERY_OUTCOMES_TOTAL.labels(source=source, outcome="not_configured").inc()
        return WebPushResult()

    payload = message.to_payload()
    accepted = removed = failed = 0
    for subscription in WebPushSubscription.objects.filter(user_id=user_id):
        outcome = _send_one(subscription, payload, source=source, topic=topic)
        WEB_PUSH_DELIVERY_OUTCOMES_TOTAL.labels(source=source, outcome=outcome).inc()
        if outcome == "accepted":
            accepted += 1
        elif outcome == "gone":
            removed += 1
        else:
            failed += 1
    return WebPushResult(accepted=accepted, removed=removed, failed=failed)


def _send_one(subscription: WebPushSubscription, payload: bytes, *, source: str, topic: str | None) -> str:
    if push_service_for_endpoint(subscription.endpoint) is None:
        # Registration refuses these, so a row like this predates a change to the allowed hosts.
        subscription.delete()
        return "gone"
    try:
        body = encrypt_payload(payload, ua_public_b64=subscription.p256dh, auth_secret_b64=subscription.auth)
    except ValueError:
        subscription.delete()
        return "invalid_keys"

    headers = {
        "TTL": str(24 * 60 * 60),
        "Urgency": "normal",
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "Authorization": vapid_authorization(subscription.endpoint),
    }
    if topic:
        headers["Topic"] = topic
    try:
        response = web_push_request(
            subscription.endpoint, source=source, headers=headers, body=body, timeout=_REQUEST_TIMEOUT_SECONDS
        )
    except requests.RequestException:
        logger.warning("web_push.request_failed", subscription_id=str(subscription.id), exc_info=True)
        return "request_failed"

    if response.status_code in _GONE_STATUSES:
        subscription.delete()
        return "gone"
    if not 200 <= response.status_code < 300:
        logger.warning("web_push.rejected", subscription_id=str(subscription.id), status_code=response.status_code)
        return "rejected"
    WebPushSubscription.objects.filter(id=subscription.id).update(last_success_at=timezone.now())
    return "accepted"


def vapid_authorization(endpoint: str, *, now: float | None = None) -> str:
    """The RFC 8292 ``Authorization`` header for one push service origin."""
    parsed = urlparse(endpoint)
    issued_at = int(now if now is not None else time.time())
    token = jwt.encode(
        {
            "aud": f"{parsed.scheme}://{parsed.netloc}",
            "exp": issued_at + _VAPID_TOKEN_LIFETIME_SECONDS,
            "sub": settings.WEB_PUSH_VAPID_SUBJECT,
        },
        _vapid_private_key(),
        algorithm="ES256",
    )
    return f"vapid t={token}, k={settings.WEB_PUSH_VAPID_PUBLIC_KEY}"


def _vapid_private_key() -> ec.EllipticCurvePrivateKey:
    scalar = int.from_bytes(_b64url_decode(settings.WEB_PUSH_VAPID_PRIVATE_KEY), "big")
    return ec.derive_private_key(scalar, ec.SECP256R1())


def encrypt_payload(
    plaintext: bytes,
    *,
    ua_public_b64: str,
    auth_secret_b64: str,
    salt: bytes | None = None,
    as_private_key: ec.EllipticCurvePrivateKey | None = None,
) -> bytes:
    """Encrypt ``plaintext`` for one browser with ``aes128gcm``, as RFC 8291 section 3 defines.

    ``salt`` and ``as_private_key`` exist for the RFC test vector. Leave them unset otherwise: both
    must be fresh for every message.
    """
    ua_public = _b64url_decode(ua_public_b64)
    auth_secret = _b64url_decode(auth_secret_b64)
    if len(ua_public) != 65 or ua_public[0] != 0x04 or len(auth_secret) != 16:
        raise ValueError("Invalid Web Push subscription keys")
    try:
        ua_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_public)
    except ValueError as error:
        raise ValueError("Invalid Web Push subscription keys") from error

    as_key = as_private_key or ec.generate_private_key(ec.SECP256R1())
    as_public = as_key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    salt = salt if salt is not None else os.urandom(16)

    ecdh_secret = as_key.exchange(ec.ECDH(), ua_key)
    prk_key = _hmac(auth_secret, ecdh_secret)
    ikm = _hmac(prk_key, b"WebPush: info\x00" + ua_public + as_public + b"\x01")
    prk = _hmac(salt, ikm)
    cek = _hmac(prk, b"Content-Encoding: aes128gcm\x00\x01")[:16]
    nonce = _hmac(prk, b"Content-Encoding: nonce\x00\x01")[:12]

    # A single record, so it ends with the last-record delimiter 0x02 and no padding.
    ciphertext = AESGCM(cek).encrypt(nonce, plaintext + b"\x02", None)
    header = salt + _RECORD_SIZE.to_bytes(4, "big") + bytes([len(as_public)]) + as_public
    return header + ciphertext


def _hmac(key: bytes, message: bytes) -> bytes:
    return hmac.new(key, message, hashlib.sha256).digest()


def _b64url_decode(value: str) -> bytes:
    try:
        return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    except (ValueError, TypeError) as error:
        raise ValueError("Invalid base64url value") from error
