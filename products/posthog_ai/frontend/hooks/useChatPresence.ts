import { useActions } from 'kea'
import { useId, useEffect } from 'react'

import { chatPresenceLogic } from '../logics/chatPresenceLogic'

export function useChatPresence(taskId: string | null | undefined): void {
    const { watchTask, unwatchTask } = useActions(chatPresenceLogic)
    const providerId = useId()

    useEffect(() => {
        if (!taskId) {
            return
        }
        watchTask(taskId, providerId)
        return () => unwatchTask(providerId)
    }, [taskId, providerId, watchTask, unwatchTask])
}
