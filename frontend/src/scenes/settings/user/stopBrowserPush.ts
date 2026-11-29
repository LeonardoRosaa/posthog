import { webPushSubscriptionsUnsubscribeCreate } from 'products/notifications/frontend/generated/api'

import { existingPushSubscription } from './browserPush'

/** Stops this browser getting the signed-in user's Web Push notifications, for example on logout. */
export async function stopBrowserPush(signal?: AbortSignal): Promise<void> {
    const subscription = await existingPushSubscription()
    if (!subscription) {
        return
    }
    try {
        await webPushSubscriptionsUnsubscribeCreate({ endpoint: subscription.endpoint }, { signal })
    } finally {
        // Even if the server call failed, the push service now answers 410 for this endpoint,
        // so the next send deletes the server's row.
        await subscription.unsubscribe()
    }
}
