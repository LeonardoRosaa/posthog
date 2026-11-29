import { readFileSync } from 'fs'
import { join } from 'path'

const WORKER_SOURCE = readFileSync(join(__dirname, 'web_push_service_worker.js'), 'utf8')
const ORIGIN = 'https://us.posthog.com'
const CHAT_PATH = '/project/2/ai?chat=abc&notification_kind=finished'

interface FakeWindow {
    url: string
    focused: boolean
    focus: jest.Mock
    navigate: jest.Mock
}

function fakeWindow(url: string, { focused = false, controlled = true } = {}): FakeWindow {
    const window: FakeWindow = {
        url,
        focused,
        focus: jest.fn(() => Promise.resolve(window)),
        navigate: jest.fn((target: string) =>
            controlled ? Promise.resolve({ ...window, url: target }) : Promise.reject(new TypeError('not controlled'))
        ),
    }
    return window
}

async function clickNotification(windows: FakeWindow[], url: unknown = CHAT_PATH): Promise<{ openWindow: jest.Mock }> {
    const listeners: Record<string, (event: any) => void> = {}
    const openWindow = jest.fn(() => Promise.resolve(null))
    const fakeSelf = {
        location: { origin: ORIGIN },
        addEventListener: (type: string, listener: (event: any) => void) => {
            listeners[type] = listener
        },
        clients: { matchAll: jest.fn(() => Promise.resolve(windows)), openWindow, claim: jest.fn() },
        registration: { showNotification: jest.fn() },
        skipWaiting: jest.fn(),
    }
    new Function('self', WORKER_SOURCE)(fakeSelf)

    let pending: Promise<unknown> = Promise.resolve()
    listeners.notificationclick({
        notification: { close: jest.fn(), data: { url } },
        waitUntil: (promise: Promise<unknown>) => {
            pending = promise
        },
    })
    await pending
    return { openWindow }
}

describe('web push service worker notificationclick', () => {
    it('focuses the focused PostHog tab and navigates it to the chat', async () => {
        const other = fakeWindow(`${ORIGIN}/project/2/insights`)
        const focused = fakeWindow(`${ORIGIN}/project/9/dashboard`, { focused: true })

        const { openWindow } = await clickNotification([other, focused])

        expect(focused.focus).toHaveBeenCalled()
        expect(focused.navigate).toHaveBeenCalledWith(`${ORIGIN}${CHAT_PATH}`)
        expect(other.navigate).not.toHaveBeenCalled()
        expect(openWindow).not.toHaveBeenCalled()
    })

    it.each([
        ['no window is open', []],
        ['only other sites are open', [fakeWindow('https://example.com/page')]],
        ['the PostHog tab is not controlled by the worker', [fakeWindow(`${ORIGIN}/home`, { controlled: false })]],
    ])('opens a new tab on the chat when %s', async (_, windows) => {
        const { openWindow } = await clickNotification(windows as FakeWindow[])

        expect(openWindow).toHaveBeenCalledWith(`${ORIGIN}${CHAT_PATH}`)
    })

    it.each([['https://evil.example.com/phish'], ['//evil.example.com/phish'], [null]])(
        'opens nothing for the untrusted url %s',
        async (url) => {
            const tab = fakeWindow(`${ORIGIN}/home`)

            const { openWindow } = await clickNotification([tab], url)

            expect(openWindow).not.toHaveBeenCalled()
            expect(tab.navigate).not.toHaveBeenCalled()
        }
    )
})
