import { expectLogic } from 'kea-test-utils'
import posthog from 'posthog-js'

import { useMocks } from '~/mocks/jest'
import { initKeaTests } from '~/test/init'

import { browserNotificationsLogic } from './browserNotificationsLogic'
import * as browserPush from './browserPush'

jest.mock('./browserPush')

const mockedBrowser = jest.mocked(browserPush)

describe('browserNotificationsLogic', () => {
    let registered: Record<string, any>[]
    let vapidPublicKey: string | null

    beforeEach(() => {
        registered = []
        vapidPublicKey = 'server-public-key'
        mockedBrowser.currentPermission.mockReturnValue('default')
        mockedBrowser.hasPushSubscription.mockResolvedValue(false)
        mockedBrowser.subscribeThisBrowser.mockResolvedValue({
            endpoint: 'https://fcm.googleapis.com/fcm/send/this-browser',
            p256dh: 'browser-key',
            auth: 'browser-auth',
        })
        useMocks({
            get: { '/api/web_push_subscriptions/config/': () => [200, { vapid_public_key: vapidPublicKey }] },
            post: {
                '/api/web_push_subscriptions/': async ({ request }) => {
                    registered.push((await request.json()) as Record<string, any>)
                    return [201, { id: 'subscription-id', created_at: '2026-11-29T00:00:00Z' }]
                },
            },
        })
        initKeaTests()
        jest.spyOn(posthog, 'capture')
    })

    afterEach(() => {
        jest.resetAllMocks()
    })

    it('asks for permission on click, subscribes with the server key and stores the subscription', async () => {
        mockedBrowser.requestPermission.mockResolvedValue('granted')
        const logic = browserNotificationsLogic()
        logic.mount()

        await expectLogic(logic, () => logic.actions.enableOnThisBrowser())
            .toFinishAllListeners()
            .toMatchValues({ permission: 'granted', subscribed: true, enabling: false })

        expect(mockedBrowser.subscribeThisBrowser).toHaveBeenCalledWith('server-public-key')
        expect(registered).toEqual([
            {
                endpoint: 'https://fcm.googleapis.com/fcm/send/this-browser',
                keys: { p256dh: 'browser-key', auth: 'browser-auth' },
            },
        ])
        expect(posthog.capture).toHaveBeenCalledWith('browser notifications enabled')
    })

    it.each([
        ['permission denied', 'denied' as const, 'server-public-key'],
        ['no key on this instance', 'granted' as const, null],
    ])('stores nothing when %s', async (_name, permission, key) => {
        vapidPublicKey = key
        mockedBrowser.requestPermission.mockResolvedValue(permission)
        const logic = browserNotificationsLogic()
        logic.mount()

        await expectLogic(logic, () => logic.actions.enableOnThisBrowser())
            .toFinishAllListeners()
            .toMatchValues({ permission, subscribed: false, enabling: false })

        expect(mockedBrowser.subscribeThisBrowser).not.toHaveBeenCalled()
        expect(registered).toEqual([])
    })

    it('never asks for permission just by opening settings', async () => {
        mockedBrowser.currentPermission.mockReturnValue('granted')
        mockedBrowser.hasPushSubscription.mockResolvedValue(true)
        const logic = browserNotificationsLogic()

        await expectLogic(logic, () => {
            logic.mount()
        })
            .toDispatchActions(['setSubscribed'])
            .toMatchValues({ permission: 'granted', subscribed: true })

        expect(mockedBrowser.requestPermission).not.toHaveBeenCalled()
    })
})
