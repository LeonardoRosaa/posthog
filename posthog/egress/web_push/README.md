# Web Push egress

Deliveries of Web Push messages (RFC 8030) to the push service of each browser that a user enabled for notifications.
The notifications product sends them through `web_push_request`, from a Celery task.

## Identity

The push service: `fcm` (Chrome and other Chromium browsers), `mozilla` (Firefox), `apple` (Safari) or `wns` (Edge).
`push_service_for_endpoint` derives it from the endpoint host, so the label has at most four values.
The endpoint URL itself carries a per-subscription token, so it never becomes a label, and every request records the constant endpoint label `/push`.

An endpoint on any other host is refused, both when a browser registers it and again before each send.
The endpoint is user input, so this list is what stops PostHog from posting to an arbitrary host.

## Budget

None: calls are recorded, never gated (`RecordedEgressClient`).
No push service publishes a request limit that a shared budget could model.
Each user has only a few subscriptions, and the PostHog AI caller has a per-chat cooldown, so the volume follows user activity.
Add a gate only if a push service publishes a limit, or the 429 rate in the counter shows one.

## Lanes and callers

No lanes, because nothing is gated.
The caller is `send_web_push` in `products/notifications/backend/web_push.py`, run by the `send_web_push_task` Celery task.
Today only PostHog AI chat notifications (`products/tasks/backend/push_dispatcher.py`) enqueue it.

## Rate-limit headers

None documented, so the domain declares no gauges.
The counter is `web_push_api_requests_total`, labeled `push_service, method, endpoint, status_code, source`.
A `404` or `410` means the subscription is gone, and the caller deletes it.
A `429` or a `5xx` is retried by no one: the notification is best effort, and the next one tries again.

## Auth

VAPID (RFC 8292): an ES256 JWT signed with the key in `WEB_PUSH_VAPID_PRIVATE_KEY`, sent with the matching public key in `Authorization: vapid t=..., k=...`.
The payload is encrypted for the browser's keys with `aes128gcm` (RFC 8291), so the push service cannot read it.

## Sources

- [RFC 8030, Generic Event Delivery Using HTTP Push](https://www.rfc-editor.org/rfc/rfc8030): the `POST` to the subscription endpoint, the `TTL`, `Urgency` and `Topic` headers, and `201 Created` on success. It defines no rate-limit headers.
- [RFC 8291, Message Encryption for Web Push](https://www.rfc-editor.org/rfc/rfc8291): the `aes128gcm` payload encryption and its test vector.
- [RFC 8292, VAPID](https://www.rfc-editor.org/rfc/rfc8292): the JWT claims and the `vapid` authorization scheme.
- [Mozilla autopush HTTP API](https://autopush.readthedocs.io/en/latest/http.html): Firefox endpoints are on `updates.push.services.mozilla.com`, and `404` and `410` mean the subscription is gone.
- [Apple, Sending web push notifications in web apps and browsers](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers): Safari endpoints are on `web.push.apple.com`.
- Unverified: the `fcm.googleapis.com` and `*.notify.windows.com` hosts come from the endpoints Chromium and Edge hand out, not from a vendor page. None of the four services documents a request limit for Web Push.
