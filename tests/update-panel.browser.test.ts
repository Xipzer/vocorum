// An app update as it is seen, from Check for Updates to the restart: nothing flashes, leaps or comes twice. The app's side
// is a stand-in.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const NOTES = Array.from({ length: 20 }, (_, i) => `- Change ${i + 1}: a list that moved under your hand stays where it was, and what you press answers at once.`).join('\n')
// Every move of a card's height, from and to, and every fold in it. A busy computer draws WebKit's page too seldom to count
// its frames on the way.
const MOVES = `window.moves = []; window.folds = 0; const animate = Element.prototype.animate; Element.prototype.animate = function (frames, clock) {
  if (this.matches('.modal') && frames[0].height) window.moves.push([parseFloat(frames[0].height), parseFloat(frames[1].height), clock.duration])
  return animate.call(this, frames, clock)
}; addEventListener('transitionrun', (e) => { if (e.propertyName === 'grid-template-rows' && e.target.closest('.modal')) window.folds++ })`
const moves = (p: Page): Promise<number[][]> => p.evaluate(() => (window as any).moves.splice(0))
const folds = (p: Page): Promise<number> => p.evaluate(() => (window as any).folds)
type Told = { answer: (update: object | null) => void; fail: (why: string) => void; ask: boolean }
async function app(p: Page) {
  await p.context().route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.20', platform: 'windows', paired: true, signedOut: false, origin: f.origin, device: 'desktop', pendingLink: null, update: null, features: [] } }))
  await p.addInitScript(MOVES)
  await p.addInitScript(() => {
    const native = (window as any).__TAURI_INTERNALS__, invoke = native.invoke, told: Partial<Told> = { ask: false }
    Object.assign(window, { told })
    native.invoke = (cmd: string, ...rest: unknown[]) => {
      if (cmd === 'take_update_check') return Promise.resolve(told.ask)
      if (cmd === 'check_app_update') return new Promise((go) => { told.answer = go })
      if (cmd === 'install_app_update') return new Promise((_, no) => { told.fail = no })
      return invoke(cmd, ...rest)
    }
  })
}
/** From now on, on every frame: the card's height, and by how much its body has more than it shows. */
const film = (p: Page) => p.evaluate(() => {
  const seen: { height: number; over: number; hidden: boolean }[] = []
  Object.assign(window, { seen })
  const step = () => {
    const card = document.querySelector<HTMLElement>('.update-check'), body = card?.querySelector<HTMLElement>('.modal-body')
    if (card && body) seen.push({ height: card.offsetHeight, over: body.scrollHeight - body.clientHeight, hidden: getComputedStyle(body).overflowY === 'hidden' })
    requestAnimationFrame(step)
  }
  step()
})
type Seen = { height: number; over: number; hidden: boolean }[]
const seen = (p: Page): Promise<Seen> => p.evaluate(() => (window as any).seen.splice(0))
/** Nothing in the card moves any more. */
const stands = (p: Page) => expect.poll(() => p.evaluate(async () => {
  const card = document.querySelector<HTMLElement>('.update-check')!, was = card.offsetHeight
  await new Promise((r) => setTimeout(r, 500))
  return card.offsetHeight - was
})).toBe(0)

test.skipIf(!behaviour)('the update panel has no scroll bar while it checks, grows to its notes as it installs, and keeps them when that fails', async () => {
  const p = await f.page('desktop', {}, { windows: true })
  try {
    await app(p)
    await f.go(p, `#/c/${f.demo.website.id}`)
    await film(p)
    await p.evaluate(() => { (window as any).told.ask = true; window.dispatchEvent(new Event('vocorum-update-check')) })
    const card = p.getByRole('dialog', { name: 'Vocorum updates' })
    await card.getByText('Checking for updates').waitFor()
    await stands(p)
    const opens = await seen(p)
    // Two turns of the ring.
    await p.waitForTimeout(1900)
    const waits = await seen(p)
    expect(waits.length).toBeGreaterThan(20)
    expect([...opens, ...waits].filter((s) => s.over > 0)).toEqual([])
    expect(new Set(waits.map((s) => s.height)).size).toBe(1)

    // What it finds goes in at once.
    await p.evaluate((notes) => (window as any).told.answer({ version: '0.2.24', notes }), NOTES)
    await card.getByText('Installing on this computer.').waitFor()
    await card.getByText('Show all 20 changes').waitFor()
    await stands(p)
    const grew = await seen(p), first = waits[0]!.height, whole = grew.at(-1)!.height
    expect(whole).toBeGreaterThan(first + 150)
    expect(grew.filter((s) => s.over > 0)).toEqual([])
    // The card goes along with what unfolds in it, and only ever up.
    expect(await folds(p)).toBeGreaterThan(0)
    expect(await moves(p)).toEqual([])
    expect(grew.filter((s, i) => i > 0 && s.height < grew[i - 1]!.height - 1)).toEqual([])
    if (engine === 'chromium') expect(grew.filter((s) => s.height > first + 10 && s.height < whole - 10).length, JSON.stringify(grew.map((s) => s.height))).toBeGreaterThan(2)

    await p.evaluate(() => (window as any).told.fail('The update didn\'t install.'))
    await card.getByText('The update didn\'t install.').waitFor()
    await expect.poll(() => card.getByRole('button', { name: 'Update now' }).isEnabled()).toBe(true)
    await stands(p)
    // Only the bar goes.
    const fell = await seen(p)
    expect(fell.length).toBeGreaterThan(2)
    expect(whole - fell.at(-1)!.height).toBeLessThan(30)
    expect(fell.filter((s) => s.over > 0)).toEqual([])
    expect(await card.getByRole('listitem').count()).toBe(3)
    await card.getByRole('button', { name: 'Close' }).last().click()
    await card.waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a dialog that comes to little more shows no bar on the way, and a field in it grows with his words at once', async () => {
  const p = await f.page('desktop', {}, { windows: true })
  try {
    await app(p)
    await f.go(p, `#/c/${f.demo.website.id}`)
    await film(p)
    await p.evaluate(() => { (window as any).told.ask = true; window.dispatchEvent(new Event('vocorum-update-check')) })
    const card = p.getByRole('dialog', { name: 'Vocorum updates' })
    await card.getByText('Checking for updates').waitFor()
    await p.evaluate(() => (window as any).told.answer(null))
    await card.getByText('Vocorum is up to date').waitFor()
    await stands(p)
    await seen(p)
    await moves(p)
    // A line that no fold brings along.
    await card.evaluate((el) => { el.querySelector('.modal-body')!.append(Object.assign(document.createElement('p'), { textContent: 'Links open in your browser again.' })) })
    await expect.poll(() => card.evaluate((el) => el.getAnimations().length)).toBe(0)
    const all = await seen(p)
    expect(await moves(p)).toEqual([[all[0]!.height, all.at(-1)!.height, 300]])
    expect(all.filter((s) => s.over > 0 && !s.hidden), JSON.stringify(all)).toEqual([])
    // As he types, nothing glides after him.
    expect(await card.evaluate(async (el) => {
      const field = document.createElement('textarea')
      el.querySelector('.modal-body')!.append(field)
      await new Promise((r) => setTimeout(r, 500))
      field.addEventListener('input', () => { const line = document.createElement('p'); line.textContent = 'one more line'; field.after(line) })
      field.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((r) => setTimeout(r))
      return el.getAnimations().length
    })).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a row of Devices on the Updates page comes out from under its line and goes back; pressed on the way it turns round', async () => {
  const p = await f.page('desktop')
  try {
    const app = { version: '0.2.20', build: '1', platform: 'windows', at: Date.now(), ui: null }
    await p.route('**/client/devices', (r) => r.fulfill({ json: { devices: ['Laptop', 'Phone'].map((name) => ({ id: name, name, created_at: 0, last_seen_at: 0, current: false, online: true, push: true, kind: 'app', app })) } }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.user-panel-me').click()
    await p.locator('.profile-dock button').or(p.getByRole('button', { name: 'User settings' })).first().click()
    await p.getByRole('button', { name: 'Updates', exact: true }).first().click()
    const row = p.locator('.update-devices details').first()
    await row.waitFor()
    await p.waitForTimeout(500)
    if (!(await p.evaluate(() => CSS.supports('selector(::details-content)')))) return
    const way = (presses: number[]) => row.evaluate(async (el: HTMLElement, presses) => {
      let moves = 0
      el.addEventListener('transitionrun', () => { moves++ })
      const line = el.querySelector('summary')!, t0 = performance.now(), all: number[] = [el.offsetHeight]
      for (const at of presses) setTimeout(() => line.click(), at)
      while (performance.now() - t0 < presses.at(-1)! + 700) { await new Promise(requestAnimationFrame); all.push(el.offsetHeight) }
      return { all, moves }
    }, presses)
    for (const _ of ['opens', 'closes']) {
      const { all, moves } = await way([0]), a = all[0]!, b = all.at(-1)!
      expect(Math.abs(b - a)).toBeGreaterThan(60)
      expect(moves).toBeGreaterThan(0)
      if (engine === 'chromium') expect(all.filter((h) => Math.abs(h - a) > 5 && Math.abs(h - b) > 5).length, JSON.stringify(all)).toBeGreaterThan(2)
    }
    const { all: back } = await way([0, 90])
    expect(back.at(-1)).toBe(back[0])
    if (engine === 'chromium') expect(Math.max(...back.slice(1).map((h, i) => Math.abs(h - back[i]!))), JSON.stringify(back)).toBeLessThan(60)
  } finally { await p.context().close() }
}, 60_000)
