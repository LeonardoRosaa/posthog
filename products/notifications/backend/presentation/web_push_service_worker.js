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
