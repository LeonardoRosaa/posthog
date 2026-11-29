// The browser side of Web Push: the service worker, notification permission and the push subscription.
// Kept apart from the logic so tests can stand in for the browser.

// Django serves the worker from the site root, so its scope covers every page.
const SERVICE_WORKER_URL = '/notifications-sw.js'

export type BrowserNotificationPermission = NotificationPermission | 'unsupported'

export interface BrowserPushSubscription {
    endpoint: string
    p256dh: string
    auth: string
}

export function browserPushSupported(): boolean {
    return (
        typeof window !== 'undefined' &&
        'serviceWorker' in navigator &&
        'PushManager' in window &&
        'Notification' in window
    )
}

export function currentPermission(): BrowserNotificationPermission {
    return browserPushSupported() ? Notification.permission : 'unsupported'
}

export async function requestPermission(): Promise<BrowserNotificationPermission> {
    return browserPushSupported() ? await Notification.requestPermission() : 'unsupported'
}

/** The subscription this browser already holds. Never registers the worker or asks for permission. */
export async function existingPushSubscription(): Promise<PushSubscription | null> {
    if (!browserPushSupported()) {
        return null
    }
    const registration = await navigator.serviceWorker.getRegistration('/')
    return (await registration?.pushManager.getSubscription()) ?? null
}

export async function hasPushSubscription(): Promise<boolean> {
    return !!(await existingPushSubscription())
}

/** Registers the worker and subscribes this browser with the server's key, replacing a subscription made with an older key. */
export async function subscribeThisBrowser(vapidPublicKey: string): Promise<BrowserPushSubscription> {
    await navigator.serviceWorker.register(SERVICE_WORKER_URL, { scope: '/' })
    const registration = await navigator.serviceWorker.ready
    const applicationServerKey = base64UrlToBytes(vapidPublicKey)

    let subscription = await registration.pushManager.getSubscription()
    if (subscription && !sameKey(subscription.options.applicationServerKey, applicationServerKey)) {
        await subscription.unsubscribe()
        subscription = null
    }
    subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })

    const { endpoint, keys } = subscription.toJSON()
    if (!endpoint || !keys?.p256dh || !keys?.auth) {
        throw new Error('The browser returned an incomplete push subscription')
    }
    return { endpoint, p256dh: keys.p256dh, auth: keys.auth }
}

export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
    const base64 = (value + '='.repeat((4 - (value.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')
    const binary = atob(base64)
    const bytes = new Uint8Array(new ArrayBuffer(binary.length))
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i)
    }
    return bytes
}

function sameKey(current: ArrayBuffer | null, expected: Uint8Array): boolean {
    if (!current) {
        return false
    }
    const currentBytes = new Uint8Array(current)
    return currentBytes.length === expected.length && currentBytes.every((byte, i) => byte === expected[i])
}
