// The hub is away and he goes on writing on his phone: with the keyboard up the note that says so is still in sight,
// clear of the box, and what he sends says on itself that it waits. As the app, whose keyboard lies over the page, and
// as a browser, whose window it makes shorter. Both engines (FOLD_ENGINE=webkit).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const KEYBOARD = 336
const keyboard = (p: Page, app: boolean) => app
  // What the app says before its keyboard moves (app-keyboard-room.browser.test.ts).
  ? p.evaluate((k) => {
    const r = document.documentElement
    r.dataset['kbAt'] = String(Date.now())
    r.style.setProperty('--kb-duration', '60ms')
    r.style.setProperty('--kb-height', `${k}px`)
    r.style.setProperty('--kb-cover', `${k}px`)
    r.dataset['kb'] = 'open'
    window.dispatchEvent(new Event('vocorum:viewport'))
  }, KEYBOARD)
  : p.setViewportSize({ width: 390, height: 844 - KEYBOARD })

/** The hub gone for a page that opens meanwhile: the page itself still comes, as the app's does from the device. */
async function gone(p: Page, app: boolean) {
  let away = false, resume = () => {}
  const back = new Promise<void>((r) => (resume = r))
  await p.routeWebSocket('**/client/events', async (c) => {
    // In the app the shell holds the socket: it says CLOSED, and joins again by itself.
    if (away && app) (c.send(JSON.stringify({ t: 'CLOSED' })), await back)
    else if (away) return void c.close()
    c.connectToServer()
  })
  return {
    away: async () => { away = true; await p.route('**/client/**', (r) => r.abort()) },
    back: async () => { away = false; resume(); await p.unroute('**/client/**'); await p.evaluate(() => window.dispatchEvent(new Event('online'))) },
  }
}

for (const app of [true, false]) for (const kept of [false, true]) test.skipIf(!behaviour)(`${app ? 'the app' : 'a browser'}, ${kept ? 'opened on what the device kept' : 'the hub lost while it is open'}: the note stays in sight over the keyboard, and what he sends says it waits`, async () => {
  const p = await f.page('phone', {}, { touch: true, ios: app })
  const hub = kept ? await gone(p, app) : await hubGap(f, p, app, { refuse: true })
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const chat = p.getByText('The reducer skipped turns with')
    await chat.waitFor()
    if (kept) await p.waitForTimeout(8000) // kept 5 s after the start
    await hub.away()
    if (kept) await p.reload()
    await chat.waitFor()
    const note = p.locator('.offline-notice')
    await p.locator('.footer textarea').tap()
    await keyboard(p, app)
    await note.waitFor({ timeout: 10_000 })
    const words = `Typed with no hub ${app} ${kept}`
    await p.locator('.footer textarea').fill(words)
    await p.locator('.composer .send').tap()
    const row = p.locator('.messages .message', { hasText: words })
    await row.getByText('Waiting to send').waitFor({ timeout: 5000 })
    await p.waitForTimeout(400)
    if (process.env['AWAY_SHOTS']) await p.screenshot({ path: `${process.env['AWAY_SHOTS']}/${app ? 'app' : 'browser'}-${kept ? 'kept' : 'lost'}.png` })
    const at = await p.evaluate((k) => {
      const box = (el: Element) => el.getBoundingClientRect()
      const pill = document.querySelector<HTMLElement>('.offline-notice')!, r = box(pill), foot = box(document.querySelector('.footer')!)
      // The calm one lets a press through to the chat.
      pill.style.pointerEvents = 'auto'
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      const said = [...document.querySelectorAll('.send-waiting')].at(-1)!
      return { shown: pill.contains(top), under: r.top - box(document.querySelector('.chat-header')!).bottom, clear: foot.top - r.bottom, foot: innerHeight - k - foot.bottom, said: foot.top - box(said).bottom }
    }, app ? KEYBOARD : 0)
    expect(at.shown).toBe(true)
    expect(at.under).toBeGreaterThanOrEqual(0)
    expect(at.clear).toBeGreaterThan(0)
    // The box stands on the keyboard, and the words on the message are above the box.
    expect(at.foot).toBeGreaterThanOrEqual(-1)
    expect(at.said).toBeGreaterThanOrEqual(-1)
    // Back: it goes by itself, once, and says no longer that it waits.
    await hub.back()
    await expect.poll(() => row.locator('.send-waiting').count(), { timeout: 20_000 }).toBe(0)
    await note.waitFor({ state: 'detached' })
    await expect.poll(() => p.locator('.messages .message.you:not(.sending):not(.waiting)', { hasText: words }).count(), { timeout: 20_000 }).toBe(1)
  } finally { await p.context().close() }
}, 90_000)
