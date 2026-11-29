from uuid import UUID

from django.db.models import Q
from django.utils import timezone

from products.posthog_ai.backend.models.assistant import Conversation


def detach_conversations_for_task_handoff(task_id: UUID, new_owner_id: int | None) -> int:
    """Detach conversations that must remain private to a previous task owner."""
    conversations = Conversation.objects.filter(Q(task_id=task_id) | Q(sandbox_task_id=task_id))
    if new_owner_id is not None:
        conversations = conversations.exclude(user_id=new_owner_id)
    return conversations.update(task=None, sandbox_task_id=None, sandbox_run_id=None)


def sandbox_conversation_id_for_task(task_id: UUID, user_id: int) -> UUID | None:
    """The sandbox chat that `user_id` started and that `task_id` backs, or None when there is none."""
    return (
        Conversation.objects.filter(
            task_id=task_id,
            user_id=user_id,
            agent_runtime=Conversation.AgentRuntime.SANDBOX,
            deleted=False,
        )
        .values_list("id", flat=True)
        .first()
    )


def soft_delete_conversations_for_task(task_id: UUID) -> int:
    """A task and its conversation are one chat; deleting the task deletes the chat too."""
    return Conversation.objects.filter(task_id=task_id, deleted=False).update(deleted=True, deleted_at=timezone.now())
