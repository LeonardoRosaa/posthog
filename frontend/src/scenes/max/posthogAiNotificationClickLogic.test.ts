import { router } from 'kea-router'
import posthog from 'posthog-js'

import { urls } from 'scenes/urls'

import { initKeaTests } from '~/test/init'

import { posthogAiNotificationClickLogic } from './posthogAiNotificationClickLogic'

describe('posthogAiNotificationClickLogic', () => {
    let logic: ReturnType<typeof posthogAiNotificationClickLogic.build>
    let capture: jest.SpyInstance

    beforeEach(() => {
        initKeaTests()
        capture = jest.spyOn(posthog, 'capture').mockImplementation(() => undefined)
    })

    afterEach(() => {
        logic?.unmount()
        capture.mockRestore()
    })

    const clicks = (): unknown[][] =>
        capture.mock.calls.filter(([event]) => event === 'posthog ai notification clicked')

    it('counts the click once and removes the marker from the url', () => {
        router.actions.push(urls.ai('chat-1'), { notification_kind: 'needs_input' }, { panel: 'max' })

        logic = posthogAiNotificationClickLogic()
        logic.mount()

        expect(clicks()).toEqual([['posthog ai notification clicked', { kind: 'needs_input' }]])
        expect(router.values.searchParams).toEqual({ chat: 'chat-1' })
        expect(router.values.hashParams).toEqual({ panel: 'max' })

        router.actions.replace(router.values.location.pathname, router.values.searchParams, {})
        logic.unmount()
        logic.mount()
        expect(clicks()).toHaveLength(1)
    })

    it('counts nothing when the chat was not opened from a notification', () => {
        router.actions.push(urls.ai('chat-1'))

        logic = posthogAiNotificationClickLogic()
        logic.mount()

        expect(clicks()).toEqual([])
        expect(router.values.searchParams).toEqual({ chat: 'chat-1' })
    })
})
