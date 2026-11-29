import { MOCK_DEFAULT_USER } from 'lib/api.mock'

import { expectLogic } from 'kea-test-utils'
import posthog from 'posthog-js'

import { userLogic } from 'scenes/userLogic'

import { useMocks } from '~/mocks/jest'
import { initKeaTests } from '~/test/init'

import { posthogAINotificationsLogic } from './posthogAINotificationsLogic'

describe('posthogAINotificationsLogic', () => {
    let logic: ReturnType<typeof posthogAINotificationsLogic.build>
    let patches: Record<string, any>[]

    beforeEach(() => {
        patches = []
        useMocks({
            patch: {
                '/api/users/@me/': async ({ request }) => {
                    const body = (await request.json()) as Record<string, any>
                    patches.push(body)
                    return [200, { ...MOCK_DEFAULT_USER, ...body }]
                },
            },
        })
        initKeaTests()
        userLogic.mount()
        logic = posthogAINotificationsLogic()
        logic.mount()
    })

    it.each([
        ['missing', undefined, true],
        ['stored off', false, false],
        ['stored on', true, true],
    ])('reads the switch as on unless it is stored off (%s)', (_name, stored, expected) => {
        userLogic.actions.loadUserSuccess({
            ...MOCK_DEFAULT_USER,
            notification_settings: {
                ...MOCK_DEFAULT_USER.notification_settings,
                posthog_ai_web_notifications_enabled: stored,
            },
        })

        expect(logic.values.enabled).toBe(expected)
    })

    it('saves the switch, keeps other settings, and captures the toggle', async () => {
        const capture = jest.spyOn(posthog, 'capture').mockReturnValue(undefined as any)
        userLogic.actions.loadUserSuccess({
            ...MOCK_DEFAULT_USER,
            notification_settings: { ...MOCK_DEFAULT_USER.notification_settings, discussions_mentioned: false },
        })

        await expectLogic(logic, () => logic.actions.setEnabled(false)).toFinishAllListeners()
        await expectLogic(userLogic).toDispatchActions(['updateUserSuccess'])

        expect(patches).toHaveLength(1)
        expect(patches[0].notification_settings).toMatchObject({
            discussions_mentioned: false,
            posthog_ai_web_notifications_enabled: false,
        })
        expect(logic.values.enabled).toBe(false)
        expect(capture).toHaveBeenCalledWith('posthog ai notifications toggled', { enabled: false })
        capture.mockRestore()
    })
})
