import { useActions, useValues } from 'kea'

import { LemonSwitch } from '@posthog/lemon-ui'

import { useFeatureFlag } from 'lib/hooks/useFeatureFlag'
import { QuillSettingSwitch } from 'scenes/settings/components/QuillSettingSwitch'
import { userLogic } from 'scenes/userLogic'

import { posthogAINotificationsLogic } from './posthogAINotificationsLogic'

const LABEL = 'PostHog AI chats'
const DESCRIPTION = 'Get notified when PostHog AI finishes, hits an error, or needs your input in a chat you started.'

export function PostHogAINotificationsSwitch(): JSX.Element {
    const { userLoading } = useValues(userLogic)
    const { enabled } = useValues(posthogAINotificationsLogic)
    const { setEnabled } = useActions(posthogAINotificationsLogic)
    const todayRailNav = useFeatureFlag('TODAY_RAIL_NAV')
    const disabledReason = userLoading ? 'Loading...' : undefined

    if (todayRailNav) {
        return (
            <QuillSettingSwitch
                dataAttr="posthog-ai-notifications-switch"
                label={LABEL}
                help={DESCRIPTION}
                checked={enabled}
                onCheckedChange={setEnabled}
                disabledReason={disabledReason}
            />
        )
    }

    return (
        <div className="flex flex-col gap-1 max-w-200">
            <LemonSwitch
                bordered
                data-attr="posthog-ai-notifications-switch"
                label={LABEL}
                checked={enabled}
                onChange={setEnabled}
                disabledReason={disabledReason}
            />
            <p className="text-secondary text-xs mb-0">{DESCRIPTION}</p>
        </div>
    )
}
