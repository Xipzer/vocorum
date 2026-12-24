// The arrow to the latest, pressed while the list is still moving from his own fling (Xipz, 19 Dec 21:47, on
// his iPhone in a very long thread: "I pressed it multiple times here and it did random things each time":
// an empty chat, then a window that is not the latest, a different one each press). On an iPhone a tap on
// the arrow does not end a fling (the arrow is not on the list), and the list's deceleration goes on writing
// its own scroll offset over whatever the page writes. The press cut the list to its newest messages and
// drew its end for one frame; the old offset came back the next, which in the shorter list is another
// place, and the reader was taken to have moved up himself, so nothing brought him to the end again.
// Every press must end at the last message and stay there, with no frame of another place once the end
// has been drawn. And the same for every other way the app puts the view somewhere by itself while the list
// still coasts: a jump to a message (a link, a search hit, a reply, a notification), the New messages bar,
// the End key. The keyboard coming up places nothing while he coasts, by design. The browsers here have no
// momentum of their own: the coast is modelled (fling-kit.ts), to its slow last half second, in which a
// press is still one while the list moves. Synthetic chats on a test hub.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appKeyboard, behaviour, startFold, type Fold } from './fold-kit.ts'
import { coasted, fling as coast, slowing } from './fling-kit.ts'

let f: Fold
let n = 0
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const line = (label: string) => `${label}\nThe second line of ${label}.\nAnd a third line, so a row is taller.`
const history = (p: Page) => p.locator('.app > .chat .chat-history')
const fromEnd = (p: Page) => history(p).evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))

// Every animation frame from now on: is anything drawn, is the last loaded message in view, how far from the end.
const film = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { __film: Array<{ t: number; blank: boolean; atLast: boolean; fromEnd: number; arrow: boolean; rows: number }>; __filming: boolean }
  w.__film = []
  w.__filming = true
  const t0 = performance.now()
  const step = () => {
    if (!w.__filming) return
    const el = document.querySelector<HTMLElement>('.app > .chat .chat-history')
    if (el) {
      const view = el.getBoundingClientRect()
      const all = [...el.querySelectorAll<HTMLElement>('[id^="m-"]')]
      const seen = all.filter((r) => { const b = r.getBoundingClientRect(); return b.bottom > view.top + 1 && b.top < view.bottom - 1 })
      w.__film.push({ t: Math.round(performance.now() - t0), blank: seen.length === 0, atLast: seen.at(-1) === all.at(-1), fromEnd: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop), rows: all.length,
        arrow: Boolean(document.querySelector('.app > .chat .present-button')?.getClientRects().length) })
    }
    requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
})
const cut = (p: Page) => p.evaluate(() => { const w = window as unknown as { __film: Array<{ t: number; blank: boolean; atLast: boolean; fromEnd: number; arrow: boolean; rows: number }>; __filming: boolean }; w.__filming = false; return w.__film })

const fling = (p: Page, far?: number) => coast(history(p), far)

test.skipIf(!behaviour)('a phone, as the app: the arrow pressed while the list still moves from his fling ends at the last message, every press, and stays there', async () => {
  const th = await f.demo.kimaki.threads.create({ name: `Coasting ${++n}` })
  const sent = []
  for (let i = 0; i < 60; i++) sent.push(await th.send(line(`Message ${i}`)))
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${th.id}`)
    await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
    await p.waitForTimeout(500)
    // He reads a little way up, and the thread goes on under him: far more than the list keeps at its end.
    await history(p).evaluate((el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 900; el.dispatchEvent(new Event('scroll')) })
    await p.waitForTimeout(300)
    for (let i = 60; i < 500; i++) sent.push(await th.send(line(`Message ${i}`)))
    await p.locator(`#m-${sent.at(-1)!.id}`).waitFor({ state: 'attached', timeout: 20_000 })
    for (let press = 1; press <= 3; press++) {
      // He reads just above where the newest 200 begin (the press cuts the list there), or a little into them.
      const reading = sent.at(press === 3 ? -150 : -200 - 4 * press)!.id
      // Down in the rows he has not seen, which are drawn only as he comes there (held-rows.ts).
      await history(p).evaluate((el) => { el.scrollTop = (el.scrollHeight - el.clientHeight) / 2; el.dispatchEvent(new Event('scroll')) })
      await p.locator(`#m-${reading}`).waitFor({ state: 'attached' })
      await history(p).evaluate((el, id) => { const row = document.getElementById(`m-${id}`)!; el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - 40; el.dispatchEvent(new Event('scroll')) }, reading)
      const arrow = p.locator('.app > .chat .present-button')
      await arrow.waitFor({ timeout: 5000 })
      await p.waitForTimeout(300)
      await film(p)
      await fling(p)
      await p.waitForTimeout(120)
      await arrow.tap()
      await p.waitForTimeout(2200)
      const frames = await cut(p)
      const first = frames.findIndex((s) => s.atLast)
      const seen = { blank: frames.filter((s) => s.blank).length, reached: first >= 0, left: first < 0 ? -1 : frames.slice(first).filter((s) => !s.atLast).length, arrowAfter: first < 0 ? -1 : frames.slice(first).filter((s) => s.arrow).length, atRest: await fromEnd(p) }
      if (first >= 0) console.log(`JC arrow, cut path, press ${press}: frames ${JSON.stringify(frames.slice(Math.max(0, first - 4), first + 6).map((s) => [s.t, s.fromEnd, s.rows, s.blank ? 'blank' : s.atLast ? 'end' : 'other']))}`)
      // No frame with nothing drawn; the end is reached, and once drawn it is never left again, nor the arrow shown again.
      expect(seen, `press ${press}: ${JSON.stringify(frames.filter((_, i) => i % 6 === 0).map((s) => [s.t, s.fromEnd, s.rows]))}`).toEqual({ blank: 0, reached: true, left: 0, arrowAfter: 0, atRest: expect.any(Number) })
      expect(seen.atRest).toBeLessThanOrEqual(3)
      // What arrives next keeps him at the end: the list is still his to follow.
      for (let i = 0; i < 30; i++) sent.push(await th.send(line(`Later ${press}-${i}`)))
      await p.locator(`#m-${sent.at(-1)!.id}`).waitFor({ state: 'attached', timeout: 10_000 })
      await expect.poll(() => fromEnd(p)).toBeLessThanOrEqual(3)
      // The list's own scrolling is on again.
      expect(await history(p).evaluate((el) => getComputedStyle(el).overflowY)).not.toBe('hidden')
    }
  } finally { await p.context().close() }
}, 300_000)

// His film: a long thread opened fresh, so only its newest page is loaded (a short list, older history above it
// not loaded). He is a screen or two above the end and flings toward OLDER messages; the arrow is pressed while
// the list still moves. Nothing is cut here: the press glides to the end (580 ms). The fling's own motion went
// on under the glide and after it, so the view was back on the fling's way, at the top of the loaded list.
test.skipIf(!behaviour)('a phone, as the app: his film: the newest page alone, a fling toward older messages, the arrow pressed while it moves: the end, every press, and it stays', async () => {
  const th = await f.demo.kimaki.threads.create({ name: `Coasting ${++n}` })
  const sent = []
  for (let i = 0; i < 160; i++) sent.push(await th.send(line(`Message ${i}`)))
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${th.id}`)
    await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
    await p.waitForTimeout(600)
    for (let press = 1; press <= 4; press++) {
      // Two screens above the end, at rest, the arrow there.
      await history(p).evaluate((el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 1500; el.dispatchEvent(new Event('scroll')) })
      const arrow = p.locator('.app > .chat .present-button')
      await arrow.waitFor({ timeout: 5000 })
      await p.waitForTimeout(400)
      const rows = await history(p).locator('[id^="m-"]').count()
      await film(p)
      await fling(p, -1200)
      // The last press in the slow end of the coast.
      await (press === 4 ? slowing(history(p)) : p.waitForTimeout(120))
      await arrow.tap()
      await p.waitForTimeout(2600)
      const frames = await cut(p)
      const first = frames.findIndex((s) => s.atLast)
      const seen = { blank: frames.filter((s) => s.blank).length, reached: first >= 0, left: first < 0 ? -1 : frames.slice(first).filter((s) => !s.atLast).length, arrowAfter: first < 0 ? -1 : frames.slice(first).filter((s) => s.arrow).length }
      console.log(`JC arrow, glide path, press ${press} (${rows} rows loaded): every 6th frame ${JSON.stringify(frames.filter((_, i) => i % 6 === 0).map((s) => [s.t, s.fromEnd, s.rows, s.blank ? 'blank' : s.atLast ? 'end' : 'other']))}`)
      expect(seen, `press ${press}`).toEqual({ blank: 0, reached: true, left: 0, arrowAfter: 0 })
      expect(await fromEnd(p)).toBeLessThanOrEqual(3)
      expect(await history(p).evaluate((el) => getComputedStyle(el).overflowY)).not.toBe('hidden')
    }
    // A fling he makes himself with no press after it is his: it runs its course and he stays where it took him.
    await history(p).evaluate((el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 1500; el.dispatchEvent(new Event('scroll')) })
    await p.waitForTimeout(400)
    const before = await fromEnd(p)
    await fling(p, -600)
    await coasted(history(p))
    expect(await fromEnd(p)).toBeGreaterThan(before + 500)
  } finally { await p.context().close() }
}, 300_000)

// His record of 23 Dec, 21:48 (R006): a fling toward the newest messages of a thread where an agent worked, 3.1 s
// long, and three presses of the arrow while it ran: 3421, 2025 and 3372 px short a second later; the fourth, after
// it, arrived. The page had stood still for more than the moment that parts one scroll of a fling from the next
// (steps coming in), so the fling was taken to be over, and nothing ended it as he pressed. The iPhone runs a fling
// without the page: one that has gone quiet has not stopped.
for (const [name, far, stalls, grows] of [['toward the newest', 3000, 1, false], ['toward older messages', -2600, 1, false], ['toward the newest, twice', 3000, 2, false], ['toward the newest, as the list grows under it', 3000, 1, true], ['toward older messages, as the list grows under it', -2600, 1, true]] as const) {
  test.skipIf(!behaviour)(`a phone, as the app: the page stands still on the way of a fling ${name}, and the arrow pressed after that still ends at the last message`, { timeout: 120_000 }, async () => {
    const th = await f.demo.kimaki.threads.create({ name: `Coasting ${++n}` })
    const sent = []
    for (let i = 0; i < 160; i++) sent.push(await th.send(line(`Message ${i}`)))
    const p = await f.page('phone', {}, { touch: true, ios: true })
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await f.go(p, `#/c/${th.id}`)
      await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
      await p.waitForTimeout(600)
      await history(p).evaluate((el) => { el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 3600); el.dispatchEvent(new Event('scroll')) })
      const arrow = p.locator('.app > .chat .present-button')
      await arrow.waitFor({ timeout: 5000 })
      await p.waitForTimeout(400)
      await coast(history(p), far, 4000)
      for (let i = 0; i < stalls; i++) {
        await p.waitForTimeout(150)
        await p.evaluate(() => { const until = performance.now() + 450; while (performance.now() < until); })
      }
      await p.waitForTimeout(100)
      await film(p)
      // Steps that come in before the press, during it and on the way down.
      const steps = (async () => { for (let i = 0; grows && i < 8; i++) { sent.push(await th.send(line(`Growing ${i}`))); await new Promise((r) => setTimeout(r, 80)) } })()
      if (grows) await p.waitForTimeout(120)
      expect(await p.evaluate(() => (window as unknown as { __coast: { moving: boolean } }).__coast.moving)).toBe(true)
      await arrow.tap()
      // As his phone measured it, a second after the press.
      await p.waitForTimeout(1000)
      await steps
      expect(await fromEnd(p), 'a second after the press').toBeLessThanOrEqual(3)
      // An agent at work: its steps go on coming in.
      for (let i = 0; i < 4; i++) sent.push(await th.send(line(`Step ${i}`)))
      await p.locator(`#m-${sent.at(-1)!.id}`).waitFor({ state: 'attached', timeout: 10_000 })
      await p.waitForTimeout(3500)
      const frames = await cut(p)
      expect(await fromEnd(p), JSON.stringify(frames.filter((_, i) => i % 8 === 0).map((s) => [s.t, s.fromEnd, s.rows]))).toBeLessThanOrEqual(3)
      expect(await arrow.count()).toBe(0)
      // From now on it is his: his own finger takes him up, and he stays there.
      await coast(history(p), -500)
      await coasted(history(p))
      expect(await fromEnd(p)).toBeGreaterThan(300)
    } finally { await p.context().close() }
  })
}

// He catches a list that still glides, holds it, throws it on and presses the arrow (Devices, 23 Dec, in the iPhone
// Simulator: 7,500 to 20,000 px short). WebKit there tells the page nothing of that finger, so nothing said there was
// a fling to end. And the same as the page stands still from the throw to the press: not one scroll of it was told.
for (const [name, far, quiet] of [['toward the newest', 3000, false], ['toward older messages', -2600, false], ['toward older messages, the page standing still since', -2600, true]] as const) {
  test.skipIf(!behaviour)(`an iPhone: a fling ${name} of which the page is told no touch, and the arrow pressed as it runs ends at the last message`, { timeout: 120_000 }, async () => {
    const th = await f.demo.kimaki.threads.create({ name: `Coasting ${++n}` })
    const sent = []
    for (let i = 0; i < 160; i++) sent.push(await th.send(line(`Message ${i}`)))
    const p = await f.page('phone', {}, { touch: true, ios: true })
    try {
      await p.addInitScript(() => { const own = CSS.supports.bind(CSS) as (...a: string[]) => boolean; CSS.supports = ((...a: string[]) => a[0] === '-webkit-touch-callout' || own(...a)) as typeof CSS.supports })
      await p.reload()
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await f.go(p, `#/c/${th.id}`)
      await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
      await p.waitForTimeout(600)
      await history(p).evaluate((el) => { el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 3600); el.dispatchEvent(new Event('scroll')) })
      const arrow = p.locator('.app > .chat .present-button')
      await arrow.waitFor({ timeout: 5000 })
      await p.waitForTimeout(1500)
      await coast(history(p), far, 4000, false)
      if (quiet) await p.evaluate(() => { const until = performance.now() + 450; while (performance.now() < until); document.querySelector<HTMLElement>('.app > .chat .present-button')!.click() })
      else {
        await p.waitForTimeout(300)
        await arrow.tap()
      }
      await p.waitForTimeout(1000)
      expect(await fromEnd(p), 'a second after the press').toBeLessThanOrEqual(3)
      await p.waitForTimeout(3500)
      expect(await fromEnd(p), 'once the fling would be over').toBeLessThanOrEqual(3)
      // A later throw no touch tells of is his too: he goes where it takes him.
      await coast(history(p), -500, 900, false)
      await coasted(history(p))
      expect(await fromEnd(p)).toBeGreaterThan(300)
    } finally { await p.context().close() }
  })
}

// A long thread on a phone as the app, he a little way up while far more arrives than the list keeps at its end.
async function reading() {
  const th = await f.demo.kimaki.threads.create({ name: `Coasting ${++n}` })
  const sent = []
  for (let i = 0; i < 60; i++) sent.push(await th.send(line(`Message ${i}`)))
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${th.id}`)
  await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
  await p.waitForTimeout(500)
  await history(p).evaluate((el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 900; el.dispatchEvent(new Event('scroll')) })
  await p.waitForTimeout(300)
  for (let i = 60; i < 500; i++) sent.push(await th.send(line(`Message ${i}`)))
  await p.locator(`#m-${sent.at(-1)!.id}`).waitFor({ state: 'attached', timeout: 20_000 })
  return { p, th, sent }
}
const putAt = (p: Page, id: string) => history(p).evaluate((el, id) => { const row = document.getElementById(`m-${id}`)!; el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - 40; el.dispatchEvent(new Event('scroll')) }, id)
// Every frame from now on: is `selector` wholly or partly in view, and where the view is.
const watch = (p: Page, selector: string) => p.evaluate((selector) => {
  const w = window as unknown as { __watch: Frame[]; __watching: boolean; __writes: Frame['writes']; __by?: string }
  w.__watch = []
  w.__watching = true
  w.__writes = []
  const t0 = performance.now()
  // Who moved the list between two frames: each write to its scrollTop (the test's fling says so, the app's
  // writes give where in the app they came from), so a frame that went back says who sent it.
  const list = document.querySelector<HTMLElement>('.app > .chat .chat-history')
  const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
  const from = () => w.__by ?? (new Error().stack ?? '').split('\n').slice(3, 5).map((l) => l.trim().replace(/^at /, '').replace(/\(?https?:\/\/[^/]+\//, '').replace(/\)$/, '')).join(' < ')
  if (list) {
    Object.defineProperty(list, 'scrollTop', { configurable: true, get() { return own.get!.call(this) }, set(v: number) { w.__writes.push({ by: from(), to: Math.round(v) }); own.set!.call(this, v) } })
    for (const name of ['scrollTo', 'scrollBy'] as const) {
      const real = list[name]
      list[name] = function (this: HTMLElement, ...a: unknown[]) { const by = `${name} ${from()}`; (real as (...a: unknown[]) => void).apply(this, a); w.__writes.push({ by, to: Math.round(own.get!.call(this) as number) }) } as never
    }
  }
  const step = () => {
    if (!w.__watching) return
    const el = document.querySelector<HTMLElement>('.app > .chat .chat-history')
    if (el) {
      const view = el.getBoundingClientRect(), box = el.querySelector(selector)?.getBoundingClientRect()
      const rows = [...el.querySelectorAll<HTMLElement>('[id^="m-"]')].some((r) => { const b = r.getBoundingClientRect(); return b.bottom > view.top + 1 && b.top < view.bottom - 1 })
      w.__watch.push({ t: Math.round(performance.now() - t0), seen: Boolean(box && box.bottom > view.top + 1 && box.top < view.bottom - 1), top: Math.round(el.scrollTop), blank: !rows, height: el.clientHeight, scroll: el.scrollHeight, writes: w.__writes.splice(0) })
    }
    requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}, selector)
type Frame = { t: number; seen: boolean; top: number; blank: boolean; height: number; scroll: number; writes: Array<{ by: string; to: number }> }
const watched = (p: Page) => p.evaluate(() => { const w = window as unknown as { __watch: Frame[]; __watching: boolean }; w.__watching = false; return w.__watch })
// Each frame that went back against the fling: when, where from and to, the list's height and length
// then, and every write to its place since the frame before (no write: the browser moved it itself).
const wentBack = (frames: Frame[]) => frames.flatMap((s, i) => {
  const was = frames[i - 1]
  if (!was || s.top >= was.top - 2) return []
  const writes = s.writes.map((w) => `${w.by} to ${w.to}`).join('; ') || 'none (the browser moved it)'
  return [`at ${s.t} ms ${was.top} to ${s.top}, height ${was.height} to ${s.height}, length ${was.scroll} to ${s.scroll}, writes: ${writes}`]
})
// What the frames say of a thing the app brought into view: no empty frame, it came, and once in view it stayed.
const stayed = (frames: Array<{ seen: boolean; blank: boolean }>) => {
  const first = frames.findIndex((s) => s.seen)
  return { blank: frames.filter((s) => s.blank).length, came: first >= 0, left: first < 0 ? -1 : frames.slice(first).filter((s) => !s.seen).length }
}

test.skipIf(!behaviour)('a phone, as the app: a jump to a message while the list still moves from his fling ends at that message and stays there', async () => {
  const { p, th, sent } = await reading()
  try {
    // A link to a message seventy above where he reads (as a search hit, a reply's original or a notification opens it).
    const target = sent.at(-170)!.id
    await putAt(p, sent.at(-100)!.id)
    await p.waitForTimeout(300)
    await watch(p, `#m-${target}`)
    await fling(p)
    await p.waitForTimeout(120)
    await p.evaluate(([id, m]) => { location.hash = `#/c/${id}/${m}` }, [th.id, target] as const)
    await p.waitForTimeout(2600)
    expect(stayed(await watched(p))).toEqual({ blank: 0, came: true, left: 0 })
    expect(await history(p).evaluate((el) => getComputedStyle(el).overflowY)).not.toBe('hidden')
  } finally { await p.context().close() }
}, 300_000)

test.skipIf(!behaviour)('a phone, as the app: the New messages bar pressed while the list still moves from his fling ends at the New line and stays there', async () => {
  const { p, sent } = await reading()
  try {
    await putAt(p, sent.at(-100)!.id)
    const bar = p.locator('.app > .chat .new-bar-jump')
    await bar.waitFor({ timeout: 5000 })
    await p.waitForTimeout(300)
    await watch(p, '.new-divider')
    await fling(p)
    await p.waitForTimeout(120)
    await bar.tap()
    await p.waitForTimeout(2600)
    expect(stayed(await watched(p))).toEqual({ blank: 0, came: true, left: 0 })
  } finally { await p.context().close() }
}, 300_000)

// (A list short enough not to be trimmed at its end: in a long one the old offset lies past the cut list's end,
// where a browser here clamps it to the end and iOS draws nothing.)
for (const slow of [false, true])
test.skipIf(!behaviour)(`a phone, as the app: the End key while the list still moves from his fling${slow ? ', in its slow end,' : ''} ends at the last message and stays there`, async () => {
  const th = await f.demo.kimaki.threads.create({ name: `Coasting ${++n}` })
  const sent = []
  for (let i = 0; i < 160; i++) sent.push(await th.send(line(`Message ${i}`)))
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${th.id}`)
    await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
    await p.waitForTimeout(600)
    await history(p).evaluate((el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 1500; el.dispatchEvent(new Event('scroll')) })
    await p.waitForTimeout(400)
    await history(p).evaluate((el) => { const view = el.getBoundingClientRect(); [...el.querySelectorAll<HTMLElement>('.message[tabindex]')].find((r) => r.getBoundingClientRect().top > view.top + 100)?.focus({ preventScroll: true }) })
    await watch(p, `#m-${sent.at(-1)!.id}`)
    await fling(p, -1200)
    await (slow ? slowing(history(p)) : p.waitForTimeout(120))
    await p.keyboard.press('End')
    await p.waitForTimeout(2600)
    expect(stayed(await watched(p))).toEqual({ blank: 0, came: true, left: 0 })
    expect(await fromEnd(p)).toBeLessThanOrEqual(3)
  } finally { await p.context().close() }
}, 300_000)

// The keyboard coming up while he coasts places nothing: the list is his until it rests (resized stands back
// while he reads), so there is nothing here for a fling to undo. The view only ever goes the fling's way.
test.skipIf(!behaviour)('a phone, as the app: the keyboard coming up while the list still moves from his fling moves nothing against it', async () => {
  const { p, sent } = await reading()
  try {
    await putAt(p, sent.at(-100)!.id)
    await p.waitForTimeout(300)
    await watch(p, `#m-${sent.at(-1)!.id}`)
    await fling(p)
    await p.waitForTimeout(120)
    await appKeyboard(p, 336)
    await p.waitForTimeout(2000)
    const frames = await watched(p)
    const back = wentBack(frames)
    expect({ blank: frames.filter((s) => s.blank).length, back: back.length }, back.join('\n')).toEqual({ blank: 0, back: 0 })
    await appKeyboard(p, 0)
  } finally { await p.context().close() }
}, 300_000)

// Only a placement he asked for (a tap, a key) ends his fling (reviewer, batch550 J1). The app also takes him to the
// end by itself when the hub confirms what he sent from this window or answers a click of his; done while he flings up
// to read, that took the list from under his own fling. He sends a file (its upload held), flings toward older
// messages, and the upload is let go mid-fling: his fling runs its course, and he is not taken to the end.
test.skipIf(!behaviour)('a phone, as the app: a file he sent confirmed while he flings up to read does not end his fling', async () => {
  const th = await f.demo.kimaki.threads.create({ name: `Coasting ${++n}` })
  for (let i = 0; i < 120; i++) await th.send(line(`Message ${i}`))
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    let release: () => void = () => {}
    const held = new Promise<void>((r) => (release = r))
    let posts = 0
    await p.route('**/client/**', async (r) => {
      if (r.request().method() === 'POST' && /messages|upload|attachments/.test(new URL(r.request().url()).pathname)) { posts++; await held }
      await r.continue()
    })
    await f.go(p, `#/c/${th.id}`)
    await p.locator('.message', { hasText: 'Message 119' }).waitFor()
    await p.waitForTimeout(500)
    await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') })
    await p.waitForTimeout(500)
    await p.locator('.composer').getByRole('button', { name: /^Send/ }).first().tap()
    await expect.poll(() => posts).toBeGreaterThan(0)
    await history(p).evaluate((el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 1500; el.dispatchEvent(new Event('scroll')) })
    await p.waitForTimeout(300)
    await fling(p, -1400)
    await p.waitForTimeout(150)
    release()
    await p.locator('.message', { hasText: 'notes.txt' }).first().waitFor({ state: 'attached' })
    await p.waitForTimeout(2000)
    expect(await fromEnd(p)).toBeGreaterThan(2500)
    // Back at the end by his own hand, he is followed again.
    await history(p).evaluate((el) => { el.scrollTop = el.scrollHeight })
    await p.waitForTimeout(400)
    const next = await th.send(line('After'))
    await p.locator(`#m-${next.id}`).waitFor()
    await p.waitForTimeout(300)
    expect(await fromEnd(p)).toBeLessThanOrEqual(3)
  } finally { await p.context().close() }
}, 300_000)

// With no fling to end, nothing is left over after the press: a move by assistive technology or find in page right
// after Jump to present is his, not the list leaving the end (reviewer, batch550 J2).
test.skipIf(!behaviour)('a phone, as the app: a move with no hand right after Jump to present, with no fling before it, is his', async () => {
  const th = await f.demo.kimaki.threads.create({ name: `Coasting ${++n}` })
  for (let i = 0; i < 120; i++) await th.send(line(`Message ${i}`))
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator('.message', { hasText: 'Message 119' }).waitFor()
    await p.waitForTimeout(500)
    await history(p).evaluate((el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 1500; el.dispatchEvent(new Event('scroll')) })
    const arrow = p.locator('.app > .chat .present-button')
    await arrow.waitFor({ timeout: 5000 })
    await p.waitForTimeout(400)
    await arrow.tap()
    await expect.poll(() => fromEnd(p)).toBeLessThanOrEqual(3)
    // As VoiceOver's three-finger scroll does: the offset moved, no touch, wheel or key.
    await history(p).evaluate((el) => { el.scrollTop -= 800 })
    await p.waitForTimeout(1500)
    expect(await fromEnd(p)).toBeGreaterThan(700)
  } finally { await p.context().close() }
}, 300_000)
