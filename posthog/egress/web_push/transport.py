"""Recorded transport for Web Push (RFC 8030) deliveries to browser push services.

A browser hands out the push endpoint, so the URL is user input. Only endpoints on the known push
services are accepted, which keeps PostHog from posting to any other host. The URL also embeds a
per-subscription token, so it never becomes a metric label: the counter records the push service
and the constant endpoint label ``/push``.
"""

from urllib.parse import urlparse

import requests

from posthog.egress.transport.transport import RecordedEgressClient
from posthog.egress.web_push.observability import web_push_egress

# Host suffix of each push service a browser can subscribe with, mapped to its metric scope.
_PUSH_SERVICE_HOST_SUFFIXES: dict[str, str] = {
    "fcm.googleapis.com": "fcm",
    "push.services.mozilla.com": "mozilla",
    "web.push.apple.com": "apple",
    "notify.windows.com": "wns",
}


def push_service_for_endpoint(endpoint: str) -> str | None:
    """The push service an endpoint belongs to, or None when PostHog must not send to it."""
    try:
        parsed = urlparse(endpoint)
    except ValueError:
        return None
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or parsed.port not in (None, 443) or parsed.username or parsed.password:
        return None
    for suffix, service in _PUSH_SERVICE_HOST_SUFFIXES.items():
        if host == suffix or host.endswith(f".{suffix}"):
            return service
    return None


class WebPushClient(RecordedEgressClient):
    observability = web_push_egress
    egress_domain = "web_push"


_web_push_client = WebPushClient()


def web_push_request(
    endpoint: str,
    *,
    source: str,
    headers: dict[str, str],
    body: bytes,
    timeout: float | tuple[float, float] | None = None,
) -> requests.Response:
    push_service = push_service_for_endpoint(endpoint)
    if push_service is None:
        raise ValueError("Not a known Web Push service endpoint")
    return _web_push_client.request(
        "POST",
        endpoint,
        source=source,
        headers=headers,
        scope=push_service,
        endpoint="/push",
        timeout=timeout,
        data=body,
        # A push service answers directly; following a redirect would send the payload elsewhere.
        allow_redirects=False,
    )
