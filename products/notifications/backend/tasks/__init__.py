# Re-export tasks for Celery autodiscover
from products.notifications.backend.tasks.tasks import cleanup_old_notifications, send_web_push_task

__all__ = ["cleanup_old_notifications", "send_web_push_task"]
