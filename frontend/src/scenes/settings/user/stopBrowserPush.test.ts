import { useMocks } from '~/mocks/jest'
import { initKeaTests } from '~/test/init'

import * as browserPush from './browserPush'
import { stopBrowserPush } from './stopBrowserPush'

jest.mock('./browserPush')

const mockedBrowser = jest.mocked(browserPush)

describe('stopBrowserPush', () => {
    const endpoint = 'https://fcm.googleapis.com/fcm/send/this-browser'
    let removed: Record<string, any>[]
    let removalStatus: number
    let unsubscribe: jest.Mock

    beforeEach(() => {
        removed = []
        removalStatus = 204
        unsubscribe = jest.fn().mockResolvedValue(true)
        mockedBrowser.existingPushSubscription.mockResolvedValue({ endpoint, unsubscribe } as any)
        useMocks({
            post: {
                '/api/web_push_subscriptions/unsubscribe/': async ({ request }) => {
                    removed.push((await request.json()) as Record<string, any>)
                    return [removalStatus, removalStatus === 204 ? null : { detail: 'error' }]
                },
            },
        })
        initKeaTests()
    })

    it('removes this browser on the server and unsubscribes it', async () => {
        await stopBrowserPush()

        expect(removed).toEqual([{ endpoint }])
        expect(unsubscribe).toHaveBeenCalledTimes(1)
    })

    it('still unsubscribes the browser when the server call fails', async () => {
        removalStatus = 500

        await expect(stopBrowserPush()).rejects.toBeTruthy()

        expect(removed).toEqual([{ endpoint }])
        expect(unsubscribe).toHaveBeenCalledTimes(1)
    })

    it('does nothing when this browser has no subscription', async () => {
        mockedBrowser.existingPushSubscription.mockResolvedValue(null)

        await stopBrowserPush()

        expect(removed).toEqual([])
    })
})
