const { chromium } = require('/Users/leonardo/www/oss/posthog/node_modules/playwright')

const STORY =
    'http://localhost:6006/iframe.html?id=scratch-persons-modal-recording-navigation--everyone-loaded&viewMode=story'
const OUT = process.argv[2]

async function state(page) {
    return page.evaluate(() => {
        const wrapper = document.querySelector('.SessionRecordingPlayerWrapper')
        if (wrapper && !window.__wrappers.includes(wrapper)) {
            window.__wrappers.push(wrapper)
        }
        const header = [...document.querySelectorAll('span')].find((s) => /^Recording \d+ of \d+/.test(s.textContent))
        return {
            active: window.__sessionPlayerModalLogic.values.activeSessionRecording?.id ?? null,
            position: window.__sessionPlayerModalLogic.values.recordingList?.position ?? null,
            wrapperIndex: wrapper ? window.__wrappers.indexOf(wrapper) : -1,
            browserFullscreenOnPlayer: !!wrapper && document.fullscreenElement === wrapper,
            browserFullscreenElement: document.fullscreenElement?.className ?? null,
            modalFullscreenClass: !!document.querySelector('.LemonModal--fullscreen'),
            headerVisible: !!header && header.offsetParent !== null,
        }
    })
}

;(async () => {
    const browser = await chromium.launch({ headless: true })
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
    await page.addInitScript(() => {
        window.__wrappers = []
        window.__fsEvents = []
        document.addEventListener('fullscreenchange', () =>
            window.__fsEvents.push({ type: 'change', el: document.fullscreenElement?.className ?? null })
        )
        document.addEventListener('fullscreenerror', () => window.__fsEvents.push({ type: 'error' }))
    })
    await page.goto(STORY)
    const cyRow = page.locator('div.border.rounded', { hasText: 'cy@example.com' })
    await cyRow.getByRole('button', { name: /View recording/ }).click({ timeout: 60000 })
    await page.waitForFunction(() => window.__sessionPlayerModalLogic.values.activeSessionRecording?.id === 'rec-cy')
    await page.waitForSelector('.SessionRecordingPlayerWrapper')
    const results = { opened: await state(page) }

    await page.keyboard.press('f')
    await page.waitForTimeout(800)
    results.afterF = await state(page)
    await page.screenshot({ path: `${OUT}/a-fullscreen-before-advance.png` })
    await page.evaluate(() => {
        window.__frames = []
        const tick = () => {
            const header = [...document.querySelectorAll('span')].find((s) => /^Recording \d+ of \d+/.test(s.textContent))
            window.__frames.push({
                active: window.__sessionPlayerModalLogic.values.activeSessionRecording?.id,
                fsClass: !!document.querySelector('.LemonModal--fullscreen'),
                header: !!header && header.offsetParent !== null,
                browserFs: !!document.fullscreenElement,
            })
            if (!window.__stopFrames) requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
    })

    await page.waitForFunction(
        () => window.__sessionPlayerModalLogic.values.activeSessionRecording?.id === 'rec-dee',
        null,
        { timeout: 30000 }
    )
    results.atAdvance = await state(page)
    await page.waitForTimeout(1500)
    results.afterAutoAdvance = await state(page)
    results.framesAroundAdvance = await page.evaluate(() => {
        window.__stopFrames = true
        const f = window.__frames
        const first = f.findIndex((x) => x.active === 'rec-dee')
        return {
            totalFrames: f.length,
            framesOnNextRecording: f.length - first,
            framesWithoutFullscreenLayout: f.filter((x) => !x.fsClass).length,
            framesWithHeaderVisible: f.filter((x) => x.header).length,
            framesWithBrowserNotFullscreen: f.filter((x) => !x.browserFs).length,
            aroundSwitch: f.slice(Math.max(0, first - 2), first + 3),
        }
    })
    await page.screenshot({ path: `${OUT}/b-fullscreen-after-auto-advance.png` })

    await page.keyboard.press('f')
    await page.waitForTimeout(800)
    results.afterSecondF = await state(page)
    await page.screenshot({ path: `${OUT}/c-after-leaving-fullscreen.png` })

    results.fullscreenEvents = await page.evaluate(() => window.__fsEvents)
    results.distinctWrappers = await page.evaluate(() => window.__wrappers.length)
    console.log(JSON.stringify(results, null, 2))
    await browser.close()
})().catch((e) => {
    console.error(e)
    process.exit(1)
})
