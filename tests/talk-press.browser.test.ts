// A press on Talk shows at once. On an iPhone the system starts a call's sound on the page's own thread, and the app
// started it in the press's own task: the frame with the call waited for it, about three times as long as after other
// presses. In the app the sound now starts once that frame is drawn. A browser starts it inside the tap still: an
// iPhone's browser plays nothing else.
// Here the sound's start holds the page as it does there; what comes first is told by order, not by the clock.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { generateSnowflake } from 'discord-digital-twin/src'
import { MODES, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.hub.store.addBot('talk')
  await f.hub.store.setBotUser('talk', 'Talk', generateSnowflake)
  await f.hub.reload()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

declare global { interface Window { came: string[] } }

const HOLDS_MS = 200
async function soundAsOnAPhone(p: Page) {
  await p.addInitScript((holds: number) => {
    const came: string[] = (window.came = [])
    const node = () => ({ connect() {}, disconnect() {}, gain: { value: 1 } })
    Object.assign(window, { AudioContext: class {
      state = 'running'
      currentTime = 0
      constructor() {
        came.push('sound')
        const until = performance.now() + holds
        while (performance.now() < until) { /* the system starting the sound */ }
      }
      createGain = node
      createMediaStreamDestination = () => ({ ...node(), stream: null })
      resume = async () => {}
      close = async () => { came.push('closed') }
    } })
    HTMLMediaElement.prototype.play = async () => {}
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: () => { came.push('microphone'); return Promise.reject(new Error('no microphone')) }, enumerateDevices: async () => [], addEventListener() {}, removeEventListener() {} } })
    // The tap, its end once every listener has run, and the first frame that was drawn with the call on it.
    addEventListener('click', (e) => {
      if (!(e.target instanceof Element) || !e.target.closest('.talk-button:not(.on)')) return
      came.push('tap')
      const frame = () => (document.querySelector('.call-bubble') ? new Promise((r) => setTimeout(r, 0)).then(() => came.push('drawn')) : requestAnimationFrame(frame))
      requestAnimationFrame(frame)
    }, true)
    addEventListener('click', () => {
      if (came.at(-1) === undefined) return
      // A slow phone's own work for the press: the frame comes long after the call was asked for.
      const until = performance.now() + 120
      while (performance.now() < until) { /* the page busy */ }
      came.push('tap over')
    })
  }, HOLDS_MS)
}

for (const [mode, how] of MODES) test.skipIf(!ready)(`${mode}: ${how.ios ? 'the call shows before its sound starts, and one stopped before that opens nothing' : 'the sound starts inside the tap'}`, async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { ...how, touch: true })
  await soundAsOnAPhone(p)
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const talk = p.locator('.talk-button')
    // The agent gets ready as he writes to it: asked at the first key, and not at each.
    let writes = 0
    await p.route('**/client/channels/*/soon', (r) => { writes++; return r.fulfill({ json: {} }) })
    const box = p.locator('.composer textarea').first()
    await box.pressSequentially('Hello')
    await expect.poll(() => writes).toBe(1)
    await box.fill('')
    // Talk gets ready from the finger on, not from the microphone; the press that ends it sends nothing.
    let soon = 0
    await p.route('**/client/threads/*/talk-soon', (r) => { soon++; return r.fulfill({ json: {} }) })
    await talk.click()
    await expect.poll(() => soon).toBe(1)
    await expect.poll(() => p.evaluate(() => window.came)).toContain('microphone')
    await expect.poll(() => p.evaluate(() => window.came)).toContain('drawn')
    expect(await p.evaluate(() => window.came)).toEqual(how.ios ? ['tap', 'tap over', 'drawn', 'sound', 'microphone'] : ['tap', 'sound', 'microphone', 'tap over', 'drawn'])
    await expect.poll(() => talk.getAttribute('aria-pressed')).toBe('true')
    if (!how.ios) return
    await talk.click()
    await expect.poll(() => p.locator('.call-bubble').count()).toBe(0)
    expect([soon, writes]).toEqual([1, 1])
    // On and off again before a frame: the call is over, and nothing of it is opened after.
    await p.evaluate(async () => {
      window.came.length = 0
      const button = document.querySelector<HTMLElement>('.talk-button')!
      button.click()
      await Promise.resolve()
      button.click()
      await new Promise((r) => setTimeout(r, 400))
    })
    expect(await p.evaluate(() => window.came.filter((c) => /sound|microphone/.test(c)))).toEqual([])
    expect(await talk.getAttribute('aria-pressed')).toBe('false')
  } finally { await p.context().close() }
}, 60_000)
