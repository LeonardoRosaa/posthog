from datetime import timedelta

from django.utils import timezone

import structlog
from celery import shared_task

from posthog.scoping_audit import skip_team_scope_audit

from products.notifications.backend.models import NotificationEvent
from products.notifications.backend.web_push import WebPushMessage, send_web_push

logger = structlog.get_logger(__name__)


@shared_task(ignore_result=True)
@skip_team_scope_audit
def cleanup_old_notifications() -> None:
    cutoff = timezone.now() - timedelta(days=90)
    batch_size = 10000
    total_deleted = 0
    while True:
        ids = list(NotificationEvent.objects.filter(created_at__lt=cutoff).values_list("id", flat=True)[:batch_size])
        if not ids:
            break
        deleted, _ = NotificationEvent.objects.filter(id__in=ids).delete()
        total_deleted += deleted
    if total_deleted:
        logger.info("notifications.cleanup", deleted=total_deleted)


@shared_task(ignore_result=True)
@skip_team_scope_audit
def send_web_push_task(
    user_id: int,
    title: str,
    body: str,
    url: str,
    source: str,
    tag: str | None = None,
    data: dict[str, str] | None = None,
    topic: str | None = None,
) -> None:
    """Web Push subscriptions belong to a user, not to a team, so this runs outside the team-scoping audit."""
    try:
        send_web_push(
            user_id,
            WebPushMessage(title=title, body=body, url=url, tag=tag, data=data or {}),
            source=source,
            topic=topic,
        )
    except Exception:
        logger.warning("notifications.web_push_failed", user_id=user_id, source=source, exc_info=True)
