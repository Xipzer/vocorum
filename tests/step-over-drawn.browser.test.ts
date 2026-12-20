// An entry that history only passes through is never drawn. When an address from outside (a link, the
// shell opening a place) comes while a closed layer's step back is on its way, the step lands on the
// entry it set off from and goes forward again onto the address (layers.ts): the page of that entry,
// the chat he left, showed for a frame in between (WebKit, reduced motion, at phone width).
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })
type Held = { __held: Array<() => void>; __free: boolean; __landed: number; __frames: string[]; __sample: boolean }
const holdBack = (p: Page) => p.addInitScript(() => {
  const w = window as unknown as Held, back = history.back.bind(history)
  w.__held = []; w.__free = false; w.__landed = 0; w.__frames = []; w.__sample = false
  history.back = () => { if (w.__free) back(); else w.__held.push(back) }
  addEventListener('popstate', () => { w.__landed++; if (w.__sample) w.__frames.push(`${Math.round(performance.now())} POP ${location.hash.slice(-6)}`) }, true)
  const frame = () => {
    if (w.__sample) {
      const titles = [...document.querySelectorAll<HTMLElement>('.chat-header .chat-title')].filter(el => el.getBoundingClientRect().width > 0).map(el => (el.textContent ?? '').trim().slice(0, 14))
      w.__frames.push(`${Math.round(performance.now())} ${location.hash.slice(-6)} [${titles.join(',')}] chats=${document.querySelectorAll('section.chat').length}`)
    }
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
})
for (const motion of ['reduce', 'no-preference'] as const) test.skipIf(!behaviour)(`a phone, motion ${motion}: the chat left is not drawn while the step lands and goes on to the address`, async () => {
  const p = await f.page({ width: 390, height: 844 }, {}, { touch: true, ios: true })
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    await p.emulateMedia({ reducedMotion: motion })
    await holdBack(p)
    const behind = `#/c/${f.demo.website.id}`, other = `#/c/${f.demo.kimaki.id}`
    await f.go(p, other)
    await p.evaluate(h => { location.hash = h }, behind)
    await p.locator('.chat-header .chat-title').filter({ visible: true }).first().waitFor()
    await p.waitForFunction(h => location.hash === h, behind)
    await p.keyboard.press('Control+i')
    const inbox = p.locator('.inbox-panel')
    await inbox.waitFor()
    await inbox.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished.catch(() => {}))))
    await expect.poll(() => p.evaluate(() => (history.state?.layers ?? []).length)).toBe(1)
    await inbox.locator('.panel-back').tap()
    await inbox.waitFor({ state: 'detached' })
    await expect.poll(() => p.evaluate(() => (window as unknown as Held).__held.length)).toBe(1)
    await p.evaluate(h => { (window as unknown as Held).__sample = true; location.hash = h }, other)
    await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    await p.evaluate(() => { const w = window as unknown as Held; w.__frames.push('--- let go'); w.__free = true; w.__landed = 0; for (const back of w.__held.splice(0)) back() })
    await expect.poll(() => p.evaluate(h => (window as unknown as Held).__landed > 0 && location.hash === h, other)).toBe(true)
    await p.waitForTimeout(700)
    const frames = await p.evaluate(() => (window as unknown as Held).__frames)
    const after = frames.slice(frames.indexOf('--- let go') + 1).filter(line => !line.includes(' POP '))
    expect(after.length).toBeGreaterThan(0)
    // Every frame drawn after the step was let go shows the address's chat, and only it.
    const behindTitle = 'website', otherTitle = 'kimaki'
    expect(after.filter(line => line.includes(`[${behindTitle}`) || line.includes(`,${behindTitle}`))).toEqual([])
    expect(after.at(-1)).toContain(`[${otherTitle}]`)
  } finally { await p.context().close() }
}, 60_000)
