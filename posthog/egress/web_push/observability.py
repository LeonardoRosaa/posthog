"""Web Push (RFC 8030) outbound request telemetry.

The push services document no rate-limit headers, so this domain declares no gauges.
"""

from prometheus_client import Counter

from posthog.egress.observability.observability import EgressMetrics, EgressObservability

web_push_egress = EgressObservability(
    EgressMetrics(
        request_counter=Counter(
            "web_push_api_requests",
            "Outbound Web Push deliveries to browser push services.",
            labelnames=["push_service", "method", "endpoint", "status_code", "source"],
        ),
    )
)
