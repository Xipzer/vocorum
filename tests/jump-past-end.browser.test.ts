// Jump to present in a long agent thread ends with the newest message at the bottom, never past it
// (Xipz's iPhone, 12 Dec 20:50, item 126). He had read far back through the Vocorum coordinator
// thread (1,181 rows loaded), came back to the app and tapped the down arrow: the whole chat went
// blank, only the agent's working line and the message box showing, until he dragged the list.
// Back at the newest, the list lets its old pages go (store.ts trimMessages, 1,181 rows to 200 in
// one render): the list became far shorter than where its view stood. WebKit fits the view to a
// shorter list only when no touch on it counts as under way (RenderLayerScrollableArea::
// updateScrollInfoAfterLayout); otherwise the view stays where it was, past the end, with nothing
// drawn there, and scrollTop reads past the end too. The list held itself at the end only when it
// was short of it (follow.ts keep), so it left the view there.
//
// Chromium always fits the view, so these tests stand in for WebKit as his phone runs it: the
// list's scrollTop is kept where it was when the list gets shorter under it, until the page places
// the view itself or the reader moves it, as WebKit does while it counts a touch as under way.
// Phone as the app (fold-kit's ios page), in Chromium.

import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, ready, shots, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let th: ThreadChannel
const sent: Array<{ id: string; delete: () => Promise<unknown> }> = []

// An agent's thread: its reports, and between them the tool lines it folds into "N steps".
const say = (i: number) => (i % 3 === 1 ? `-# ┣ shell npm test ${i}\n-# ◼︎ edit web/src/part-${i}.ts` : `Report ${i}: what the agent did.\nThe second line of report ${i}.`)
const text = (i: number) => i % 3 !== 1

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  th = await f.demo.kimaki.threads.create({ name: 'Vocorum coordinator' })
  for (let i = 0; i < 520; i++) sent.push(await th.send(say(i)))
}, 240_000)
afterAll(async () => { if (f) await f.stop() })

const history = (p: Page) => p.locator('.chat .chat-history')

// WebKit's view of a list that got shorter under it, standing in (see above).
const asWebKit = (p: Page) => history(p).evaluate((el) => {
  const native = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
  let at = native.get!.call(el) as number
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get() {
      const now = native.get!.call(el) as number
      if (at > el.scrollHeight - el.clientHeight + 0.5 && now >= el.scrollHeight - el.clientHeight - 0.5) return at
      return (at = now)
    },
    set(v: number) {
      native.set!.call(el, v)
      at = native.get!.call(el) as number
    },
  })
})

// Every frame for `ms`: how far the view stands from the list's end (below 0: past it, blank).
const film = (p: Page, ms: number) => history(p).evaluate((el, ms) => {
  const w = window as unknown as { filmed: Promise<Array<{ t: number; fromEnd: number; rows: number }>> }
  w.filmed = new Promise((done) => {
    const frames: Array<{ t: number; fromEnd: number; rows: number }> = []
    const start = performance.now()
    const tick = () => {
      frames.push({ t: Math.round(performance.now() - start), fromEnd: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop), rows: el.querySelectorAll('[id^="m-"]').length })
      if (performance.now() - start < ms) requestAnimationFrame(tick)
      else done(frames)
    }
    requestAnimationFrame(tick)
  })
}, ms)
const filmed = (p: Page) => p.evaluate(() => (window as unknown as { filmed: Promise<Array<{ t: number; fromEnd: number; rows: number }>> }).filmed)
const fromEnd = (p: Page) => history(p).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
// Where the last thing drawn in the list ends against the list's bottom, as the view stands
// (through the list's own scrollTop): the same at the newest wherever the list is.
const endGap = (p: Page) => history(p).evaluate((el) => {
  const last = el.firstElementChild!.lastElementChild!
  return Math.round(el.scrollTop + el.clientHeight - (last.getBoundingClientRect().bottom - el.getBoundingClientRect().top + el.scrollTop))
})

// The thread opened on his phone, read back to its start (every page loaded), then down by hand to
// a screen in its newest stretch: the arrow is up and the list holds far more than it keeps there.
// Its event socket can be held closed, as the app's is while it is in the background.
async function readBack() {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  // The app's socket to the hub, standing in (fold-kit): in the background it is closed and what
  // the hub sends meanwhile never comes; back at the front it is open again, with a new hello.
  let asleep = false, hello = '', hellos = 0, toPage = (_: string) => {}
  await p.routeWebSocket('**/client/events', (client) => {
    const server = client.connectToServer()
    toPage = (raw) => client.send(raw)
    server.onMessage((raw) => {
      if ((JSON.parse(String(raw)) as { t: string }).t === 'HELLO') { hello = String(raw); hellos++ }
      if (!asleep) client.send(raw)
    })
  })
  await f.go(p, `#/c/${th.id}`)
  await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
  await expect.poll(() => hellos).toBeGreaterThan(0)
  // Where the newest message ends against the list's bottom when the chat opens at it.
  const atRest = await endGap(p)
  const box = (await history(p).boundingBox())!
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  for (let i = 0; i < 100; i++) {
    if (await p.locator('.chat-history .channel-start').count() && await history(p).evaluate((el) => el.scrollTop < 2)) break
    await p.mouse.wheel(0, -4000)
    await p.waitForTimeout(150)
  }
  expect(await history(p).locator('[id^="m-"]').count()).toBeGreaterThan(300)
  const reading = sent.findLast((_, i) => i < 460 && text(i))!
  await p.locator(`#m-${reading.id}`).evaluate((row) => row.scrollIntoView({ block: 'start' }))
  await p.mouse.wheel(0, -200)
  await p.locator('.present-button').waitFor()
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  // In the background: the socket goes. Back at the front: it comes again, and the page asks the
  // hub for the newest messages, which take a moment across the internet.
  const away = () => {
    asleep = true
    toPage(JSON.stringify({ t: 'CLOSED' }))
  }
  const wake = async () => {
    await p.route((u) => u.pathname === `/client/channels/${th.id}/messages`, async (r) => { await new Promise((ok) => setTimeout(ok, 1200)); await r.fallback() })
    asleep = false
    const { s: _, ...again } = JSON.parse(hello) as { s?: number }
    toPage(JSON.stringify(again))
  }
  return { p, atRest, away, wake }
}

test.skipIf(!behaviour)('phone as the app: Jump to present after reading far back lands with the newest message at the bottom, in no frame past it', async () => {
  const { p, atRest, away, wake } = await readBack()
  try {
    await asWebKit(p)
    // He leaves the app while the agent works on, and comes back to it.
    away()
    for (let i = 520; i < 526; i++) sent.push(await th.send(say(i)))
    await wake()
    await film(p, 5500)
    await p.locator('.present-button').tap()
    // The newest messages are in; the agent posts its next line.
    await p.locator(`#m-${sent.at(-1)!.id}`).waitFor({ state: 'attached' })
    await p.waitForTimeout(2500)
    for (let i = 526; i < 528; i++) sent.push(await th.send(say(i)))
    await p.locator(`#m-${sent.at(-1)!.id}`).waitFor({ state: 'attached' })
    const frames = await filmed(p)
    // The old pages went: the list is far shorter than it was.
    expect(frames.at(-1)!.rows).toBeLessThan(frames[0]!.rows / 2)
    // No frame shows the list past its end (a blank screen).
    expect(frames.filter((fr) => fr.fromEnd < -1).map((fr) => `${fr.t} ms: ${-fr.fromEnd} px past the end`)).toEqual([])
    expect(await fromEnd(p)).toBeGreaterThanOrEqual(-1)
    expect(await fromEnd(p)).toBeLessThanOrEqual(2)
    expect(Math.abs(await endGap(p) - atRest)).toBeLessThanOrEqual(2)
    expect(await p.locator('.present-button').count()).toBe(0)
    await p.screenshot({ path: path.join(shots, '126-jump-past-end-after.png') })
  } finally { await p.context().close() }
}, 240_000)

test.skipIf(!behaviour)('a jump during a scroll never shows an empty pane as old pages are discarded', async () => {
  const { p } = await readBack()
  try {
    // Still outside the retained tail, but farther down than its whole height.
    await p.locator(`#m-${sent[282]!.id}`).evaluate(row => row.scrollIntoView({ block: 'start' }))
    await p.locator('.present-button').waitFor()
    await asWebKit(p)
    const before = await history(p).locator('[id^="m-"]').count()
    await film(p, 450)
    await history(p).evaluate(el => {
      el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 12 }))
      el.scrollTop += 12
      el.dispatchEvent(new Event('scroll'))
      document.querySelector<HTMLButtonElement>('.present-button')!.click()
    })
    const frames = await filmed(p)
    expect(frames.at(-1)!.rows).toBeLessThan(before / 2)
    expect(frames.filter(fr => fr.fromEnd < -1)).toEqual([])
    expect(Math.abs(await fromEnd(p))).toBeLessThanOrEqual(2)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone as the app: at the newest after the jump, the list getting shorter under it brings the view back to its end by itself', async () => {
  const { p, atRest } = await readBack()
  try {
    await p.locator('.present-button').tap()
    await p.waitForFunction(() => { const el = document.querySelector('.chat .chat-history')!; return Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) <= 2 && !document.querySelector('.present-button') }, null, { polling: 'raf' })
    await p.waitForTimeout(800)
    await asWebKit(p)
    // The newest message goes (an agent's line taken back): what is drawn at the end is shorter.
    const last = sent.pop()!
    await film(p, 1500)
    await last.delete()
    await p.locator(`#m-${last.id}`).waitFor({ state: 'detached' })
    const frames = await filmed(p)
    expect(frames.filter((fr) => fr.fromEnd < -1).map((fr) => `${fr.t} ms: ${-fr.fromEnd} px past the end`)).toEqual([])
    expect(await fromEnd(p)).toBeGreaterThanOrEqual(-1)
    expect(await fromEnd(p)).toBeLessThanOrEqual(2)
    expect(Math.abs(await endGap(p) - atRest)).toBeLessThanOrEqual(2)
  } finally { await p.context().close() }
}, 240_000)
