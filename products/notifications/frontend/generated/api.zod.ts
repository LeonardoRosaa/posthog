/**
 * Auto-generated Zod validation schemas from the Django backend OpenAPI schema.
 * To modify these schemas, update the Django serializers or views, then run:
 *   hogli build:openapi
 * Questions or issues? #team-devex on Slack
 *
 * PostHog API - generated
 * OpenAPI spec version: 1.0.0
 */
import * as zod from 'zod'

export const notificationsArchiveBulkCreateBodyNotificationIdsMax = 500

export const NotificationsArchiveBulkCreateBody = /* @__PURE__ */ zod.object({
    notification_ids: zod
        .array(zod.uuid())
        .max(notificationsArchiveBulkCreateBodyNotificationIdsMax)
        .describe(
            'UUIDs of notification events to mark in bulk (max 500). Events the user is not a recipient of are silently skipped.'
        ),
})

export const notificationsMarkReadBulkCreateBodyNotificationIdsMax = 500

export const NotificationsMarkReadBulkCreateBody = /* @__PURE__ */ zod.object({
    notification_ids: zod
        .array(zod.uuid())
        .max(notificationsMarkReadBulkCreateBodyNotificationIdsMax)
        .describe(
            'UUIDs of notification events to mark in bulk (max 500). Events the user is not a recipient of are silently skipped.'
        ),
})

export const notificationsMarkUnreadBulkCreateBodyNotificationIdsMax = 500

export const NotificationsMarkUnreadBulkCreateBody = /* @__PURE__ */ zod.object({
    notification_ids: zod
        .array(zod.uuid())
        .max(notificationsMarkUnreadBulkCreateBodyNotificationIdsMax)
        .describe(
            'UUIDs of notification events to mark in bulk (max 500). Events the user is not a recipient of are silently skipped.'
        ),
})

/**
 * The browsers where the signed-in user receives Web Push notifications. A subscription
 * belongs to the user, not to a project.
 * @summary Register this browser for Web Push notifications
 */
export const webPushSubscriptionsCreateBodyEndpointMax = 1024

export const webPushSubscriptionsCreateBodyKeysOneP256dhMax = 128

export const webPushSubscriptionsCreateBodyKeysOneAuthMax = 64

export const WebPushSubscriptionsCreateBody = /* @__PURE__ */ zod.object({
    endpoint: zod
        .url()
        .max(webPushSubscriptionsCreateBodyEndpointMax)
        .describe('The push service URL from PushSubscription.toJSON(). Only the browser push services are accepted.'),
    keys: zod
        .object({
            p256dh: zod
                .string()
                .max(webPushSubscriptionsCreateBodyKeysOneP256dhMax)
                .describe("The browser's P-256 public key, base64url encoded, from PushSubscription.toJSON()."),
            auth: zod
                .string()
                .max(webPushSubscriptionsCreateBodyKeysOneAuthMax)
                .describe("The browser's authentication secret, base64url encoded, from PushSubscription.toJSON()."),
        })
        .describe('The keys from PushSubscription.toJSON().'),
})

/**
 * Removes the signed-in user's subscription for this browser, for example when they log out. Succeeds when there is nothing to remove, so it is safe to call more than once.
 * @summary Stop Web Push notifications on this browser
 */
export const webPushSubscriptionsUnsubscribeCreateBodyEndpointMax = 1024

export const WebPushSubscriptionsUnsubscribeCreateBody = /* @__PURE__ */ zod.object({
    endpoint: zod
        .string()
        .max(webPushSubscriptionsUnsubscribeCreateBodyEndpointMax)
        .describe(
            "The push service URL of the browser to remove, from PushSubscription.endpoint. Only the signed-in user's own subscription with this endpoint is removed."
        ),
})
