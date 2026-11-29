import { waitFor } from '@testing-library/react'
import { expectLogic } from 'kea-test-utils'

import { FEATURE_FLAGS } from 'lib/constants'
import { featureFlagLogic } from 'lib/logic/featureFlagLogic'

import { useMocks } from '~/mocks/jest'
import { initKeaTests } from '~/test/init'

import { PRESENCE_BEACON_INTERVAL_MS, chatPresenceLogic } from './chatPresenceLogic'

describe('chatPresenceLogic', () => {
    let logic: ReturnType<typeof chatPresenceLogic.build>
    let beacons: { taskId: string; clientId: string }[]
    let sendBeacon: jest.Mock
    let visibilityState: DocumentVisibilityState
    let hasFocus: boolean

    function setFlag(enabled: boolean): void {
        featureFlagLogic.actions.setFeatureFlags([FEATURE_FLAGS.POSTHOG_AI_WEB_NOTIFICATIONS], {
            [FEATURE_FLAGS.POSTHOG_AI_WEB_NOTIFICATIONS]: enabled,
        })
    }

    function hideTab(): void {
        visibilityState = 'hidden'
        document.dispatchEvent(new Event('visibilitychange'))
    }

    function leftTaskIds(): string[] {
        return sendBeacon.mock.calls.map(([url]: [string]) => url.split('/tasks/')[1].split('/')[0])
    }

    beforeEach(() => {
        beacons = []
        visibilityState = 'visible'
        hasFocus = true
        jest.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibilityState)
        jest.spyOn(document, 'hasFocus').mockImplementation(() => hasFocus)
        sendBeacon = jest.fn().mockReturnValue(true)
        Object.defineProperty(window.navigator, 'sendBeacon', { value: sendBeacon, configurable: true })
        useMocks({
            post: {
                '/api/projects/:team/tasks/:taskId/web_presence/': async ({ params, request }) => {
                    const body = (await request.json()) as { client_id: string }
                    beacons.push({ taskId: params.taskId as string, clientId: body.client_id })
                    return [204]
                },
            },
        })
        initKeaTests()
        setFlag(true)
        logic = chatPresenceLogic()
        logic.mount()
    })

    afterEach(() => {
        if (logic.isMounted()) {
            logic.unmount()
        }
        jest.useRealTimers()
        jest.restoreAllMocks()
    })

    it('beacons while the chat is on screen and refreshes on the interval', async () => {
        jest.useFakeTimers()
        logic.actions.watchTask('task-1', 'panel')
        jest.advanceTimersByTime(PRESENCE_BEACON_INTERVAL_MS)
        jest.useRealTimers()

        await waitFor(() => expect(beacons.map((b) => b.taskId)).toEqual(['task-1', 'task-1']))
        expect(new Set(beacons.map((b) => b.clientId)).size).toBe(1)
        expect(sendBeacon).not.toHaveBeenCalled()
    })

    it.each([
        ['hiding the tab', (): void => hideTab()],
        [
            'blurring the window',
            (): void => {
                hasFocus = false
                window.dispatchEvent(new Event('blur'))
            },
        ],
        ['closing the chat', (): void => logic.actions.unwatchTask('panel')],
        ['turning the flag off', (): void => setFlag(false)],
    ])('%s clears presence with sendBeacon and stops refreshing', async (_, stopWatching) => {
        logic.actions.watchTask('task-1', 'panel')
        await expectLogic(logic).toFinishAllListeners()

        jest.useFakeTimers()
        stopWatching()
        jest.advanceTimersByTime(PRESENCE_BEACON_INTERVAL_MS * 2)
        jest.useRealTimers()
        await expectLogic(logic).toFinishAllListeners()

        expect(leftTaskIds()).toEqual(['task-1'])
        const body = sendBeacon.mock.calls[0][1] as FormData
        expect(body.get('client_id')).toEqual(beacons[0].clientId)
        expect(body.has('csrfmiddlewaretoken')).toBe(true)
        expect(beacons).toHaveLength(1)
    })

    it.each([
        ['in a background tab', (): void => void (visibilityState = 'hidden')],
        ['in an unfocused window', (): void => void (hasFocus = false)],
    ])('creates no presence for a chat open %s', async (_, makeUnwatched) => {
        logic.unmount()
        makeUnwatched()
        logic = chatPresenceLogic()
        logic.mount()

        logic.actions.watchTask('task-1', 'panel')
        await expectLogic(logic).toFinishAllListeners()

        expect(beacons).toEqual([])
    })

    it('creates no presence while the flag is off', async () => {
        setFlag(false)
        logic.actions.watchTask('task-1', 'panel')
        await expectLogic(logic).toFinishAllListeners()

        expect(beacons).toEqual([])
    })

    it('keeps presence while another surface still shows the same chat', async () => {
        logic.actions.watchTask('task-1', 'panel')
        logic.actions.watchTask('task-1', 'page')
        logic.actions.unwatchTask('panel')
        await expectLogic(logic).toFinishAllListeners()

        expect(beacons.map((b) => b.taskId)).toEqual(['task-1'])
        expect(sendBeacon).not.toHaveBeenCalled()
    })
})
