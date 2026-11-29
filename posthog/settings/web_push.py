import os

# VAPID (RFC 8292) key pair that signs Web Push requests. This key has one purpose and never falls
# back to SECRET_KEY: when the private key is unset, Web Push is off and nothing is sent.
# Both values are base64url without padding: the private key is the raw 32-byte P-256 scalar, and
# the public key is the 65-byte uncompressed point the browser subscribes with. Each environment
# gets its own pair. Replacing a pair invalidates every stored subscription, and browsers re-subscribe
# the next time the settings page sees a different public key.
WEB_PUSH_VAPID_PRIVATE_KEY = os.getenv("WEB_PUSH_VAPID_PRIVATE_KEY", "")
WEB_PUSH_VAPID_PUBLIC_KEY = os.getenv("WEB_PUSH_VAPID_PUBLIC_KEY", "")
# The contact push services reach when something goes wrong, sent as the JWT `sub` claim.
WEB_PUSH_VAPID_SUBJECT = os.getenv("WEB_PUSH_VAPID_SUBJECT", "mailto:hey@posthog.com")
