from datetime import timedelta
from uuid import UUID

from django.utils import timezone

from products.tasks.backend.models import TASK_PRESENCE_TTL_SECONDS, Task, TaskPresence


def beacon_web_presence(task: Task, user_id: int, client_id: UUID) -> None:
    # nosemgrep: idor-lookup-without-team — team scope is enforced by TaskScopedManager
    # and via the `task` FK, which the caller fetched through the visibility gate.
    TaskPresence.objects.update_or_create(
        task=task,
        user_id=user_id,
        web_client_id=client_id,
        defaults={
            "team": task.team,
            "expires_at": timezone.now() + timedelta(seconds=TASK_PRESENCE_TTL_SECONDS),
        },
    )


def leave_web_presence(task: Task, user_id: int, client_id: UUID) -> None:
    TaskPresence.objects.filter(task=task, user_id=user_id, web_client_id=client_id).delete()
