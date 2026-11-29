from posthog.api.routing import RouterRegistry

from products.notifications.backend.presentation.views import NotificationsViewSet
from products.notifications.backend.presentation.web_push import WebPushSubscriptionViewSet


def register_routes(routers: RouterRegistry) -> None:
    routers.projects.register(r"notifications", NotificationsViewSet, "project_notifications", ["team_id"])
    routers.root.register(r"web_push_subscriptions", WebPushSubscriptionViewSet, "web_push_subscriptions")
