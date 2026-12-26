// Tips (web/src/tips.tsx, src/tips.ts): a line that teaches a gesture shows at most three times and never once he did it,
// on any of his devices; off is off everywhere. It stands whole on the line over the box, and nothing moves for it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { atRest, behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { rewriteState, tips } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })

const LINE = '.tip-line:not([data-gone])'
// Real touches: Chromium only.
const fingers = behaviour && engine === 'chromium'

async function open(device: 'phone' | 'iPad', theme = 'dark') {
  const p = await f.page(device === 'phone' ? 'phone' : { width: 820, height: 1180 }, { theme }, { touch: true, ios: true })
  const id = f.demo.thread.id, session = { id, title: 'Harbour', state: 'busy', sendChoice: true, runStartedAt: Date.now() - 65_000, server_time_ms: Date.now() }
  await rewriteState(p, (state) => ({ ...state, features: [...(state['features'] as string[]), 'delivery', 'message-nonce'] }))
  await p.route('**/client/overview', (r) => r.fulfill({ json: { sessions: [session], machines: [], server_time_ms: Date.now() } }))
  await f.go(p, `#/c/${id}`)
  f.hub.events.send('SESSION_STATE', session as never)
  await p.locator('.status-line').getByText(/is working/).first().waitFor()
  const cdp = engine === 'chromium' ? await p.context().newCDPSession(p) : null
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: { x: number; y: number }) => cdp!.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] })
  const middle = async (sel: string) => { const b = (await p.locator(sel).first().boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
  const field = p.locator('.composer textarea').first()
  return { p, touch, middle, field,
    // Playwright's WebKit cancels the pointer of a tap here, which an iPhone does not: there the events are the test's own.
    tap: async () => {
      if (engine === 'chromium') return p.locator('.composer .mic').tap()
      const at = await middle('.composer .mic')
      await p.locator('.composer .mic').evaluate((mic, { x, y }) => {
        mic.setPointerCapture = () => {}
        for (const type of ['pointerdown', 'pointerup']) mic.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y }))
      }, at)
    },
    hold: async () => { await touch('touchStart', await middle('.composer .send')); await p.locator('.hold-ways').waitFor() } }
}
const counts = () => f.hub.store.tips(f.owner)
const boxes = (p: Page, ...sels: string[]) => p.evaluate((sels) => sels.map((s) => { const r = document.querySelector(s)!.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round) }), sels)

for (const device of ['phone', 'iPad'] as const) for (const theme of ['dark', 'light']) test.skipIf(!behaviour)(`${device}, ${theme}: a tap on the microphone shows how, whole on the line over the box, three times on all his devices and no more`, async () => {
  await f.hub.store.setTips(f.owner, true)
  const s = await open(device, theme), line = s.p.locator(LINE)
  try {
    const parts = ['.messages', '.composer', '.composer .mic']
    const before = await boxes(s.p, ...parts)
    for (let n = 1; n <= 3; n++) {
      await s.tap()
      await line.waitFor()
      expect(await line.textContent()).toBe('Hold to record, release to send')
      await atRest(s.p, LINE)
      // Seen whole: what is drawn at both its ends is the line itself, and what stood there is not seen through it.
      const seen = await s.p.evaluate((sel) => {
        const el = document.querySelector<HTMLElement>(sel)!, words = document.createRange()
        words.selectNodeContents(el)
        const r = words.getBoundingClientRect()
        el.style.pointerEvents = 'auto'
        const on = [r.left + 1, r.right - 1].map((x) => document.elementFromPoint(x, r.top + r.height / 2) === el)
        el.style.pointerEvents = ''
        return { on, inside: r.left >= 0 && r.right <= innerWidth, under: getComputedStyle(document.querySelector('.status-line > *')!).opacity }
      }, LINE)
      expect(seen).toEqual({ on: [true, true], inside: true, under: '0' })
      expect(await boxes(s.p, ...parts)).toEqual(before)
      await expect.poll(counts).toEqual({ record: n })
      await s.p.locator('.tip-line').waitFor({ state: 'detached' })
      expect(await s.p.evaluate(() => getComputedStyle(document.querySelector('.status-line > *')!).opacity)).toBe('1')
    }
    await s.tap()
    await s.p.waitForTimeout(400)
    expect(await line.count()).toBe(0)
    // Another device of his does not begin again.
    const other = await open(device === 'phone' ? 'iPad' : 'phone', theme)
    try {
      await other.tap()
      await other.p.waitForTimeout(400)
      expect(await other.p.locator(LINE).count()).toBe(0)
    } finally { await other.p.context().close() }
  } finally { await s.p.context().close() }
}, 60_000)

test.skipIf(!fingers)('the hold on Send: its tips are gone for good once he sent so, and the ways stand where they stood with them', async () => {
  await f.hub.store.setTips(f.owner, true)
  const s = await open('phone')
  try {
    await s.field.fill('Then delete the old JSON loader')
    await s.p.locator(LINE).getByText('Hold Send for more ways').waitFor()
    await s.hold()
    const slide = s.p.locator('.hold-ways').locator(LINE)
    await slide.waitFor()
    await s.p.locator('.tip-line.over-box').waitFor({ state: 'detached' })
    expect(await counts()).toEqual({ 'send-ways': 3, 'send-slide': 1 })
    await atRest(s.p, '.hold-way')
    const ways = () => s.p.locator('.hold-way').evaluateAll((all) => all.map((w) => { const r = w.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round) }))
    const stood = await ways()
    // One sentence all the way: it does not change under his thumb.
    const words = await slide.textContent()
    const queue = (await s.p.locator('.hold-way[data-way=queue]').boundingBox())!
    await s.touch('touchMove', { x: queue.x + queue.width - 30, y: queue.y + queue.height / 2 })
    await s.p.locator('.hold-way[data-way=queue][data-over]').waitFor()
    expect(await slide.textContent()).toBe(words)
    await s.touch('touchEnd')
    await expect.poll(counts).toEqual({ 'send-ways': 3, 'send-slide': 3 })
    await s.p.locator('.hold-ways').waitFor({ state: 'detached' })

    await s.field.fill('Then delete the old JSON loader')
    await s.p.waitForTimeout(1000)
    expect(await s.p.locator('.tip-line').count()).toBe(0)
    await s.hold()
    await atRest(s.p, '.hold-way')
    expect(await s.p.locator('.tip-line').count()).toBe(0)
    expect(await ways()).toEqual(stood)
    await s.touch('touchMove', { x: 20, y: 200 })
    await s.touch('touchEnd')
  } finally { await s.p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer: under no pins the tip is read three times, and its room is closed after; the switcher\'s goes once he used a sign', async () => {
  await f.hub.store.setTips(f.owner, true)
  const p = await f.page('desktop'), tip = p.locator('.pins-protip'), words = 'Protip: Users with the Pin Messages permission can pin a message from its context menu.'
  const pins = async () => {
    await p.getByRole('button', { name: 'Pinned Messages', exact: true }).click()
    await p.getByText('No pinned messages').waitFor()
    // A screen reader has it each time.
    expect((await p.locator('.side-panel').getByText('Users with the Pin Messages permission').innerText()).replace(/\s+/g, ' ')).toBe(words)
    // The panel grows to its rows in one glide.
    await p.locator('.side-panel').evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    const { there, height } = { there: await tip.count(), height: (await p.locator('.side-panel').boundingBox())!.height }
    await p.keyboard.press('Escape')
    await p.locator('.side-panel').waitFor({ state: 'detached' })
    return { there, height }
  }
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const seen = [await pins(), await pins(), await pins(), await pins()]
    expect(seen.map((s) => s.there)).toEqual([1, 1, 1, 0])
    expect(seen[0]!.height - seen[3]!.height).toBeGreaterThan(40)

    const foot = p.locator('.switcher-tip')
    await p.keyboard.press('Control+k')
    await foot.waitFor()
    const height = async () => (await p.locator('.switcher').boundingBox())!.height
    // Used as it says: it stands until the switcher is closed, nothing moves under his hand.
    await p.getByRole('combobox').fill('@k')
    await expect.poll(counts).toMatchObject({ find: 3 })
    expect(await foot.isVisible()).toBe(true)
    await p.keyboard.press('Escape')
    await foot.waitFor({ state: 'detached' })
    await p.keyboard.press('Control+k')
    await p.getByRole('combobox').waitFor()
    expect([await foot.count(), await height() > 0]).toEqual([0, true])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!fingers)('off is off at once on a device that is open; on again shows each anew', async () => {
  await f.hub.store.setTips(f.owner, true)
  const s = await open('phone')
  try {
    await tips(s.p, false)
    expect(await counts()).toEqual({ off: 1 })
    await s.tap()
    await s.field.fill('Then delete the old JSON loader')
    await s.p.waitForTimeout(1000)
    await s.hold()
    await s.p.waitForTimeout(300)
    expect(await s.p.locator('.tip-line').count()).toBe(0)
    // A screen reader still hears what the tap did.
    await s.touch('touchMove', { x: 20, y: 200 })
    await s.touch('touchEnd')
    await s.field.fill('')
    await s.tap()
    await expect.poll(() => s.p.locator('.rec-live').textContent()).toBe('Nothing recorded. Hold the button to record.')
    await tips(s.p)
    await s.tap()
    await s.p.locator(LINE).getByText('Hold to record, release to send').waitFor()
  } finally { await s.p.context().close() }
}, 60_000)

for (const device of ['phone', 'iPad'] as const) test.skipIf(!behaviour)(`${device}: with a file above the box the tip stands on the working line's place, not over the file`, async () => {
  await f.hub.store.setTips(f.owner, true)
  const s = await open(device), line = s.p.locator(LINE)
  const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  try {
    await s.p.locator('.composer > input[type=file]').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: picture })
    await line.getByText('Hold Send for more ways').waitFor()
    await atRest(s.p, LINE)
    const [tip, file, work] = await boxes(s.p, LINE, '.upload-thumb', '.status-line > *')
    expect(tip![3]).toBeLessThanOrEqual(file![1]!)
    expect(Math.abs(tip![1]! + tip![3]! - work![1]! - work![3]!) / 2, 'on the working line').toBeLessThanOrEqual(3)
  } finally { await s.p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('Settings, Accessibility: one switch, and it goes back where the hub did not hear it', async () => {
  await f.hub.store.setTips(f.owner, true)
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Settings', exact: true }).click()
    await p.getByRole('button', { name: 'User settings' }).click()
    await p.getByRole('button', { name: 'Accessibility', exact: true }).click()
    const tipsOn = p.getByRole('switch', { name: 'Tips' })
    await tipsOn.click()
    await expect.poll(counts).toEqual({ off: 1 })
    expect(await tipsOn.getAttribute('aria-checked')).toBe('false')
    await p.route('**/client/tips', (r) => r.fulfill({ status: 500, json: { error: 'disk' } }))
    await tipsOn.click()
    await p.getByText('The setting was not changed.').waitFor()
    expect(await tipsOn.getAttribute('aria-checked')).toBe('false')
    expect(await counts()).toEqual({ off: 1 })
  } finally { await p.context().close() }
}, 60_000)
