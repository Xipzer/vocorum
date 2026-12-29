// Everything that waits has one ring. In a button it comes in from the left edge and shoves the words out at the right;
// in the middle it becomes the tick, or the red cross, and the words come back the opposite way. The button
// keeps its width, and what is over at once shows no ring at all. Where it failed the button flashes red.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const still = async (p: Page, name: string) => { const to = process.env['WAIT_SHOTS']; if (to) await p.screenshot({ path: path.join(to, `${name}.png`) }) }
/** Every mark a button had, in order, from now on. */
const watch = (button: Locator) => button.evaluate((el) => {
  const seen: string[] = []
  Object.assign(window, { marks: seen })
  const note = () => { const m = el.querySelector('.waits')?.getAttribute('data-mark') ?? ''; if (seen.at(-1) !== m) seen.push(m) }
  note(); new MutationObserver(note).observe(el, { subtree: true, childList: true, attributes: true })
})
const marks = (p: Page) => p.evaluate(() => (window as unknown as { marks: string[] }).marks)
const box = (b: Locator) => b.evaluate((el) => { const r = el.getBoundingClientRect(); return [r.left, r.width, r.height] })
/** The ring stands in the middle of the button, cut off at its edge, and nothing of the words is left in it. */
const inside = (b: Locator) => b.evaluate((el) => {
  const r = el.getBoundingClientRect(), m = el.querySelector('.waits-ring')!.getBoundingClientRect(), w = el.querySelector('.waits-words')!
  const s = getComputedStyle(w)
  return { middle: Math.hypot(m.left + m.width / 2 - r.left - r.width / 2, m.top + m.height / 2 - r.top - r.height / 2) <= 1, gone: s.opacity === '0', cut: getComputedStyle(el).overflowX }
})
const there = { middle: true, gone: true, cut: 'clip' }
/** Where the ring and the words are, at every moment of the page's clock, until the words are back and still. */
const follow = (b: Locator) => b.evaluate(async (el) => {
  const seen: { t: number; ring: number | null; words: number; right: number }[] = [], edge = el.getBoundingClientRect()
  for (let still = 0; still < 20;) {
    await new Promise(requestAnimationFrame)
    const ring = el.querySelector('.waits-ring')?.getBoundingClientRect(), words = el.querySelector('.waits-words')!.getBoundingClientRect()
    seen.push({ t: Number(document.timeline.currentTime), ring: ring ? ring.left - edge.left : null, words: words.left - edge.left, right: edge.width })
    still = seen.length > 60 && !ring ? still + 1 : 0
  }
  return seen
})

for (const [size, theme] of [['desktop', 'dark'], ['phone', 'light']] as const)
  test.skipIf(!behaviour)(`Create Channel waits with the ring in place of its words and ends with the cross when refused, on a ${size}`, async () => {
    const p = await f.page(size, { theme }, { touch: size === 'phone' })
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      let hold = 700
      await p.route('**/client/guilds/*/channels', async (r) => {
        if (r.request().method() !== 'POST') return r.continue()
        await new Promise((go) => setTimeout(go, hold))
        await r.fulfill({ status: 400, json: { message: 'That name is taken.' } })
      })
      await f.go(p, `#/c/${f.demo.website.id}`)
      if (size === 'phone') {
        await p.locator('.chat-header .menu').tap()
        await p.locator('.sidebar.open').waitFor()
        await p.locator('.channel-list .category-name').first().evaluate((el) => { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 20, clientY: r.y + r.height / 2 })) })
        await p.locator('.sheet-layer').getByRole('menuitem', { name: 'Create Channel' }).tap()
      } else {
        await p.locator('.channel-list .category-name').first().hover()
        await p.locator('.category-add').first().click()
      }
      const dialog = p.locator('.modal.create-channel')
      await dialog.waitFor()
      await dialog.locator('input:not([type=radio]):not([type=checkbox])').first().fill('ring')
      await p.waitForTimeout(500)
      const go = dialog.locator('button[type=submit]')
      await go.scrollIntoViewIfNeeded()
      const before = await box(go)
      await watch(go)
      await go.click()
      await go.locator('.send-mark.pending').waitFor()
      expect(await go.innerText()).toMatch(/^Create Channel/)
      await expect.poll(() => inside(go)).toEqual(there)
      expect(await box(go)).toEqual(before)
      expect(await go.evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
      await still(p, `wait-ring-${size}`)
      await go.locator('.send-mark.failed').waitFor()
      // It shakes, and is where it was again.
      await expect.poll(() => box(go)).toEqual(before)
      await still(p, `wait-cross-${size}`)
      await expect.poll(() => marks(p), { timeout: 4000 }).toEqual(['', 'waiting', 'failed', ''])
      // The words are back, in their place, with nothing left of the way.
      await go.locator('.waits-ring').waitFor({ state: 'detached' })
      expect(await box(go)).toEqual(before)
      expect(await go.evaluate((el) => [el.getAnimations({ subtree: true }).length, getComputedStyle(el).overflowX])).toEqual([0, 'visible'])
      // Refused at once: no ring, the words stay and the button flashes.
      hold = 0
      await watch(go)
      await go.click()
      await expect.poll(() => marks(p), { timeout: 4000 }).toEqual(['', 'refused', ''])
      expect(await go.locator('.waits-ring').count()).toBe(0)
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('Check now ends with the green tick, and with Reduce motion nothing moves', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await p.route('**/client/setup/health*', async (r) => { await new Promise((go) => setTimeout(go, 600)); await r.continue() })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Settings', exact: true }).click()
    await p.getByRole('button', { name: 'User settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Setup and health$/ }).click()
    const go = p.getByRole('button', { name: /^Check now/ })
    await go.waitFor()
    await expect.poll(() => go.isEnabled()).toBe(true)
    await expect.poll(() => go.locator('.send-mark').count(), { timeout: 4000 }).toBe(0)
    const before = await box(go)
    await go.click()
    await go.locator('.send-mark').waitFor()
    // The one fades as the other comes.
    await expect.poll(() => inside(go)).toEqual(there)
    expect(await go.evaluate((el) => [...el.querySelectorAll('.waits-ring, .waits-words')].map((x) => getComputedStyle(x).transform))).toEqual(['none', 'none'])
    await still(p, 'wait-small')
    await go.locator('.send-mark.confirmed').waitFor()
    expect(await box(go)).toEqual(before)
    const [tick, ok] = await go.locator('.send-mark').evaluate((el) => { const d = document.createElement('i'); d.style.color = 'var(--ok-text)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return [getComputedStyle(el).color, c] })
    expect(tick).toBe(ok)
    await still(p, 'wait-small-done')
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!behaviour)(`one shove: the ring takes the words along, and turned round on the way it goes back from where it is, on a ${size}`, async () => {
    const asked = await f.demo.kimaki.send({ content: `Go on, ${size}?`, components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Glide in', custom_id: `s:${size}` }, { type: 2, style: 2, label: 'At once', custom_id: `t:${size}` }] }] } as never)
    const p = await f.page(size, {}, { motion: true, touch: size === 'phone' })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const go = p.locator(`#m-${asked.id} .action-row .button`).first(), other = p.locator(`#m-${asked.id} .action-row .button`).nth(1)
      await go.waitFor()
      // Ten times slower than it is, so the cross's time is over while it is still coming in.
      await p.addStyleTag({ content: ':root { --draw: 2000ms !important; }' })
      await p.route('**/client/interactions', async (r) => { await new Promise((go) => setTimeout(go, 250)); await r.fulfill({ status: 409, json: { message: 'The bot is not connected.' } }) })
      const way = follow(go), beside = other.evaluate((el) => el.querySelector('[data-shoved], .waits-ring') !== null)
      // Answered as soon as most agents do: no ring at all, nothing half shoved.
      await go.click()
      expect((await way).every((x) => x.ring === null && Math.abs(x.words - 12) <= 4)).toBe(true)
      expect(await beside).toBe(false)
      await p.unroute('**/client/interactions')
      await p.route('**/client/interactions', async (r) => { await new Promise((go) => setTimeout(go, 700)); await r.fulfill({ status: 409, json: { message: 'The bot is not connected.' } }) })
      const before = await box(go), path = follow(go)
      await go.click()
      const seen = await path, on = seen.filter((x) => x.ring !== null) as { t: number; ring: number; words: number; right: number }[]
      expect(on.length).toBeGreaterThan(10)
      expect(await box(go)).toEqual(before)
      // From behind the left edge, to somewhere on the way, and out there again.
      const far = Math.max(...on.map((x) => x.ring)), turn = on.findIndex((x) => x.ring === far)
      expect(on[0]!.ring).toBeLessThan(-10)
      expect(on.at(-1)!.ring).toBeLessThan(-10)
      expect(far).toBeGreaterThan(0)
      expect(turn).toBeLessThan(on.length - 5)
      // No step anywhere, the turn least of all: never faster than the way itself, twice its length in its time.
      for (let i = 1; i < on.length; i++) {
        const most = (2.4 * on[0]!.right / 2000) * (on[i]!.t - on[i - 1]!.t) + 1
        expect(Math.abs(on[i]!.ring - on[i - 1]!.ring)).toBeLessThanOrEqual(most)
        expect(Math.abs(on[i]!.words - on[i - 1]!.words)).toBeLessThanOrEqual(most)
        // The ring never runs into the words.
        expect(on[i]!.words - on[i]!.ring - 16).toBeGreaterThan(3)
      }
      expect(seen.at(-1)!.words).toBe(seen[0]!.words)
    } finally { await p.context().close() }
  }, 60_000)

for (const [size, motion] of [['desktop', true], ['phone', true], ['phone', 'reduced']] as const)
  test.skipIf(!behaviour)(`a refusal flashes the pressed button red, and nothing beside it, on a ${size}${motion === true ? '' : ', with reduced motion'}`, async () => {
    const id = `${size}-${motion}`
    const asked = await f.demo.kimaki.send({ content: `Which one, ${id}?`, components: [{ type: 1, components: [['First', 1], ['Second', 2], ['Third', 3], ['Fourth', 4]].map(([label, style]) => ({ type: 2, style, label, custom_id: `${label}:${id}` })) }] } as never)
    const p = await f.page(size, {}, { motion, touch: size === 'phone' })
    try {
      await p.addInitScript(() => { const taps: unknown[] = []; Object.assign(window, { taps }); Object.defineProperty(navigator, 'vibrate', { configurable: true, value: (k: unknown) => taps.push(k) }) })
      let hold = 700
      await p.route('**/client/interactions', async (r) => { await new Promise((go) => setTimeout(go, hold)); await r.fulfill({ status: 409, json: { message: 'The bot is not connected.' } }) })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const all = p.locator(`#m-${asked.id} .action-row .button`)
      await all.first().waitFor()
      /** The red of `n`, how it stands and what its neighbours do, from now until it is gone. */
      const flash = (n: number) => all.evaluateAll(async (els, n) => {
        // The message can still be on its way, and WebKit goes on with that between two questions: asked until its row stood still for both.
        const inRow = (el: Element) => { for (;;) { const row = el.parentElement!.getBoundingClientRect(), r = el.getBoundingClientRect(), after = el.parentElement!.getBoundingClientRect(); if (row.left === after.left && row.top === after.top) return [r.left - row.left, r.top - row.top, r.width, r.height] } }
        const go = els[n]!, rest = els.filter((_, i) => i !== n), at = () => rest.map((el) => inRow(el).map((x) => Math.round(x * 10) / 10).join(' ')).join(' | ')
        const first = at(), seen = { red: 0, moved: false, beside: 0, cross: '', shake: 0, layer: '' }, from = performance.now()
        for (let gone = 0; gone < 15 && performance.now() - from < 6000;) {
          await new Promise(requestAnimationFrame)
          const red = go.querySelector<HTMLElement>('.waits-red'), cross = go.querySelector('.waits-ring > .send-mark.failed')
          const o = red ? Number(getComputedStyle(red).opacity) : 0
          if (o > seen.red) { seen.red = o; seen.layer = getComputedStyle(red!).backgroundColor }
          if (cross && o > 0.9) seen.cross = getComputedStyle(cross).color
          seen.shake = Math.max(seen.shake, Math.abs(parseFloat(getComputedStyle(go).translate) || 0))
          seen.moved ||= at() !== first
          seen.beside += rest.filter((el) => el.querySelector('.waits-ring, [data-bad]')).length
          gone = seen.red && !o ? gone + 1 : 0
        }
        return seen
      }, n)
      const danger = await p.evaluate(() => { const d = document.createElement('i'); d.style.background = 'var(--danger-fill)'; document.body.append(d); const c = getComputedStyle(d).backgroundColor; d.remove(); return c })
      for (const [n, quick] of [[1, false], [0, true], [3, false]] as const) {
        hold = quick ? 0 : 700
        const seen = flash(n)
        await all.nth(n).click()
        const got = await seen
        expect(got.red, `button ${n}`).toBeGreaterThan(0.9)
        expect({ moved: got.moved, beside: got.beside }).toEqual({ moved: false, beside: 0 })
        // One that is red already takes a deeper red.
        if (n === 3) expect(got.layer).not.toBe(danger)
        else expect(got.layer).toBe(danger)
        if (!quick) expect(got.cross).toBe('rgb(255, 255, 255)')
        expect(got.shake).toBeLessThanOrEqual(3)
        if (motion === true) expect(got.shake).toBeGreaterThan(0.5)
        else expect(got.shake).toBe(0)
      }
      expect(await p.evaluate(() => (window as unknown as { taps: unknown[] }).taps)).toEqual(Array(3).fill([16, 50, 16, 50, 16]))
      // Why it failed is said over the box.
      expect((await p.locator('.snackbar.bad:not([data-gone])').innerText()).trimEnd()).toMatch(/The bot is not connected$/)
    } finally { await p.context().close() }
  }, 60_000)

// "Saving…" in place of "Save" makes the button another width and takes the word he pressed; a line says what is under
// way with the ring, not with dots.
test('nothing that waits says so with dots of its own', () => {
  const root = path.resolve(import.meta.dirname, '../web/src')
  // The tooltip of the server's name; Discord's own line for a bot that answers later.
  const kept = ['Checking server access…']
  const own = fs.readdirSync(root).filter((n) => n.endsWith('.tsx')).flatMap((n) =>
    [...fs.readFileSync(path.join(root, n), 'utf8').matchAll(/['"`>]([A-Z][a-z]+ing\b[^'"`<>\n]*…)['"`<]/g)].map((m) => m[1]!).filter((w) => !kept.includes(w)).map((w) => `${n}: ${w}`))
  expect(own).toEqual([])
})
