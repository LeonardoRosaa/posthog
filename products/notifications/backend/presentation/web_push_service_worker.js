// Shows PostHog Web Push notifications, even when no PostHog tab is open.
// Django serves this file from the site root (see service_worker.py), so its scope covers the whole app.
// The message is the JSON that WebPushMessage.to_payload() builds on the backend.

self.addEventListener('install', () => {
    self.skipWaiting()
})

self.addEventListener('activate', (event) => {
    event.waitUntil(self.clients.claim())
})

self.addEventListener('push', (event) => {
    let message = null
    try {
        message = event.data ? event.data.json() : null
    } catch {
        message = null
    }
    // Browsers require every push to show a notification, so an unreadable one still shows a generic one.
    const title = message && typeof message.title === 'string' ? message.title : 'PostHog'
    const options = {
        body: message && typeof message.body === 'string' ? message.body : '',
        icon: '/static/icons/apple-touch-icon.png',
        data: { url: message && message.url, ...(message && message.data) },
    }
    if (message && typeof message.tag === 'string' && message.tag) {
        // A newer notification with the same tag replaces the older one, and still alerts the user.
        options.tag = message.tag
        options.renotify = true
    }
    event.waitUntil(self.registration.showNotification(title, options))
})

async function openNotificationTarget(path) {
    const target = new URL(path, self.location.origin).href
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const sameOrigin = windows.filter((client) => new URL(client.url).origin === self.location.origin)
    // Reuse an open PostHog tab, the focused one first, rather than piling up new tabs.
    const existing = sameOrigin.find((client) => client.focused) || sameOrigin[0]
    if (existing) {
        // Focus first: browsers only allow it while the click is still being handled.
        const focused = await existing.focus().catch(() => existing)
        // navigate() only works on a tab this worker controls, so fall back to a new tab when it refuses.
        if (await (focused || existing).navigate(target).catch(() => null)) {
            return
        }
    }
    await self.clients.openWindow(target)
}

self.addEventListener('notificationclick', (event) => {
    event.notification.close()
    const path = event.notification.data && event.notification.data.url
    // Only same-site paths, so a crafted payload can't send the user to another site.
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) {
        return
    }
    event.waitUntil(openNotificationTarget(path))
})
