// What a window tells the hub about its chat: beside another program it is seen and not read, so its chat alerts.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const owner = () => f.hub.options.config.ownerUserId
const readers = (chat: string) => f.hub.events.reading(owner(), chat).size
// The test browser gives every page the focus: what the system would say is put in its place.
const system = (p: Page, focused: boolean) => p.evaluate((on) => {
  document.hasFocus = () => on
  window.dispatchEvent(new Event(on ? 'focus' : 'blur'))
}, focused)

test.skipIf(!ready)('on a computer a chat is being read while its window has the focus', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await expect.poll(() => readers(f.demo.website.id)).toBe(1)
    await system(p, false)
    await expect.poll(() => readers(f.demo.website.id)).toBe(0)
    await system(p, true)
    await expect.poll(() => readers(f.demo.website.id)).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('on a phone a chat on the screen is being read, whatever the page says of its focus', async () => {
  const p = await f.page('phone', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await expect.poll(() => readers(f.demo.website.id)).toBe(1)
    await system(p, false)
    await p.waitForTimeout(500)
    expect(readers(f.demo.website.id)).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

// The app around the page, standing in: it hears the screen lock (screen.rs) and passes on what the page says it shows.
const shell = (locked: boolean) => {
  const w = window as any, Socket = WebSocket, inner = w.__TAURI_INTERNALS__.invoke
  let hub: WebSocket | undefined, last = ''
  Object.assign(w, { locked, systemFocus: true, said: [], WebSocket: class extends Socket {
    constructor(url: string) { super(url); if (String(url).endsWith('/client/events')) { hub = this; this.addEventListener('open', () => last && this.send(last)) } }
  } })
  Document.prototype.hasFocus = () => w.systemFocus
  w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
    if (cmd === 'screen_locked') return w.locked
    if (cmd !== 'set_focus') return inner(cmd, args)
    w.said.push(JSON.parse(JSON.stringify(args.focus)))
    last = JSON.stringify({ op: 'focus', d: args.focus })
    if (hub?.readyState === 1) hub.send(last)
    return null
  }
}
async function app({ locked = false, features = ['screen-lock'] } = {}) {
  const p = await f.page('desktop', { theme: 'dark' }, { windows: true })
  await p.context().addInitScript(shell, locked)
  await p.context().route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.110', platform: 'windows', paired: true, signedOut: false, origin: f.origin, device: 'computer', pendingLink: null, features } }))
  await f.go(p, `#/c/${f.demo.website.id}`)
  return p
}
const screen = (p: Page, locked: boolean, focused?: boolean) => p.evaluate(([locked, focused]) => {
  const w = window as any
  w.locked = locked
  w.systemFocus = focused ?? w.systemFocus
  window.dispatchEvent(new Event('vocorum-screen'))
}, [locked, focused] as const)
const said = (p: Page) => p.evaluate(() => (window as any).said.at(-1) as Record<string, unknown>)
const readTo = async () => (await f.hub.store.readState(f.owner))[f.demo.website.id]

test.skipIf(!ready)('behind a locked screen the open chat is not read, and it is again once the screen is open', async () => {
  const p = await app()
  try {
    await expect.poll(() => readers(f.demo.website.id)).toBe(1)
    expect(await said(p)).toMatchObject({ visible: true, front: true })
    expect(await said(p)).not.toHaveProperty('away')
    const before = await f.demo.website.send('Read as it comes')
    await expect.poll(readTo).toBe(before.id)

    // The window keeps the focus: only the app knows.
    await screen(p, true)
    await expect.poll(() => readers(f.demo.website.id)).toBe(0)
    expect(await said(p)).toMatchObject({ channel_id: f.demo.website.id, visible: true, front: false, away: 'locked' })
    const missed = await f.demo.website.send('Behind the lock')
    await p.locator(`#m-${missed.id}`).waitFor()
    await p.waitForTimeout(1500)
    expect(await readTo()).toBe(before.id)

    await screen(p, false)
    await expect.poll(() => readers(f.demo.website.id)).toBe(1)
    expect(await said(p)).not.toHaveProperty('away')
    await expect.poll(readTo).toBe(missed.id)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('an app that starts while the screen is locked reads nothing, and a window behind another stays unread after the lock', async () => {
  const waits = await f.demo.website.send('Before the app started')
  const before = await readTo()
  const p = await app({ locked: true })
  try {
    await p.locator(`#m-${waits.id}`).waitFor()
    await expect.poll(async () => (await said(p))?.['away']).toBe('locked')
    await p.waitForTimeout(1500)
    expect(await readTo()).toBe(before)
    expect(readers(f.demo.website.id)).toBe(0)
    await screen(p, false, false)
    await expect.poll(async () => 'away' in (await said(p))).toBe(false)
    expect(await said(p)).toMatchObject({ front: false })
    expect(await readTo()).toBe(before)
    await p.evaluate(() => { (window as any).systemFocus = true; window.dispatchEvent(new Event('focus')) })
    await expect.poll(readTo).toBe(waits.id)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a window left idle behind the lock is in use again once the screen is open', async () => {
  const p = await f.page('desktop', { theme: 'dark' }, { windows: true })
  await p.clock.install()
  await p.context().addInitScript(shell, false)
  await p.context().route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.110', platform: 'windows', paired: true, signedOut: false, origin: f.origin, device: 'computer', pendingLink: null, features: ['screen-lock'] } }))
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await expect.poll(() => readers(f.demo.website.id)).toBe(1)
    await screen(p, true)
    await p.clock.fastForward(6 * 60_000)
    await expect.poll(async () => { await p.clock.runFor(200); return (await said(p))?.['visible'] }).toBe(false)
    await screen(p, false)
    await expect.poll(async () => { await p.clock.runFor(200); return readers(f.demo.website.id) }).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('an older app says nothing of the lock, and its page goes on by the focus alone', async () => {
  const p = await app({ locked: true, features: [] })
  try {
    await expect.poll(() => readers(f.demo.website.id)).toBe(1)
    await screen(p, true)
    await p.waitForTimeout(500)
    expect(readers(f.demo.website.id)).toBe(1)
    expect(await said(p)).not.toHaveProperty('away')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('he writes in the window, so the screen is open, though nobody said that it opened', async () => {
  const p = await app()
  try {
    await screen(p, true)
    await expect.poll(() => readers(f.demo.website.id)).toBe(0)
    await p.keyboard.press('Shift')
    await expect.poll(() => readers(f.demo.website.id)).toBe(1)
    expect(await said(p)).not.toHaveProperty('away')
    // The next lock counts again.
    await screen(p, true)
    await expect.poll(() => readers(f.demo.website.id)).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
