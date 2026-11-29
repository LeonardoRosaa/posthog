import { useActions, useValues } from 'kea'

import { LemonButton } from '@posthog/lemon-ui'
import { Button } from '@posthog/quill'

import { useFeatureFlag } from 'lib/hooks/useFeatureFlag'

import { browserNotificationsLogic } from './browserNotificationsLogic'
import { BrowserNotificationPermission } from './browserPush'

const BUTTON_LABEL = 'Enable on this browser'

function statusText(permission: BrowserNotificationPermission, subscribed: boolean): string {
    if (permission === 'unsupported') {
        return "This browser doesn't support notifications."
    }
    if (permission === 'denied') {
        return 'This browser blocks notifications from PostHog. Allow them in the site settings of your browser.'
    }
    if (permission === 'granted' && subscribed) {
        return 'Notifications are on for this browser, even when PostHog is closed.'
    }
    return 'Get a notification from your browser, even when PostHog is closed. Your browser asks for permission first.'
}

export function BrowserNotificationsButton(): JSX.Element {
    const { permission, subscribed, enabling } = useValues(browserNotificationsLogic)
    const { enableOnThisBrowser } = useActions(browserNotificationsLogic)
    const todayRailNav = useFeatureFlag('TODAY_RAIL_NAV')

    const enabled = permission === 'granted' && subscribed
    const disabledReason =
        permission === 'unsupported' || permission === 'denied'
            ? statusText(permission, subscribed)
            : enabled
              ? 'Already enabled on this browser'
              : undefined

    return (
        <div className="flex flex-col gap-1 max-w-200">
            <div>
                {todayRailNav ? (
                    <Button
                        variant="outline"
                        onClick={enableOnThisBrowser}
                        loading={enabling}
                        disabledReason={disabledReason}
                        data-attr="browser-notifications-enable"
                    >
                        {BUTTON_LABEL}
                    </Button>
                ) : (
                    <LemonButton
                        type="secondary"
                        size="small"
                        onClick={enableOnThisBrowser}
                        loading={enabling}
                        disabledReason={disabledReason}
                        data-attr="browser-notifications-enable"
                    >
                        {BUTTON_LABEL}
                    </LemonButton>
                )}
            </div>
            <p className="text-secondary text-xs mb-0">{statusText(permission, subscribed)}</p>
        </div>
    )
}
