// The frames a page really paints, in either engine. A picture can be in the page, whole and in its place, and be painted
// as nothing for as long as the browser decodes it: neither the DOM nor a screenshot, which waits for that, tells of it.
// Chromium's screencast comes over CDP, WebKit's over the protocol its Playwright speaks.
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import { expect, vi } from 'vitest'
import { engine } from './fold-kit.ts'

/** `at`: when it was painted, in ms. */
export type Painted = { png: Buffer; at: number }
type Area = { x: number; y: number; width: number; height: number }
type Session = { on(event: string, heard: (e: never) => void): void; off(event: string, heard: (e: never) => void): void; send(method: string, params?: object): Promise<{ generation: number }> }

/** Every frame from now until `stop`, in the order in which they were painted. A frame shorter than the recorder's own pace is
 *  missed: `paced` makes each last. */
export async function paintedFrames(p: Page): Promise<{ all: Painted[]; stop: () => Promise<void> }> {
  const { width, height } = p.viewportSize()!, all: Painted[] = []
  // Each is encoded by itself, and on a busy computer some come after a later one.
  const add = (frame: Painted) => { all.splice(all.findLastIndex(({ at }) => at <= frame.at) + 1, 0, frame) }
  if (engine === 'webkit') {
    const session = (p as unknown as { _connection: { toImpl(p: Page): { delegate: { _pageProxySession: Session } } } })._connection.toImpl(p).delegate._pageProxySession
    let generation = 0
    const heard = (e: { data: string; timestamp?: number }) => {
      add({ png: Buffer.from(e.data, 'base64'), at: e.timestamp ? e.timestamp * 1000 : Date.now() })
      void session.send('Screencast.screencastFrameAck', { generation }).catch(() => {})
    }
    session.on('Screencast.screencastFrame', heard)
    ;({ generation } = await session.send('Screencast.startScreencast', { quality: 95, width, height, toolbarHeight: 0 }))
    return { all, stop: async () => { await session.send('Screencast.stopScreencast').catch(() => {}); session.off('Screencast.screencastFrame', heard) } }
  }
  const cdp = await p.context().newCDPSession(p)
  cdp.on('Page.screencastFrame', (e) => {
    add({ png: Buffer.from(e.data, 'base64'), at: e.metadata.timestamp! * 1000 })
    void cdp.send('Page.screencastFrameAck', { sessionId: e.sessionId }).catch(() => {})
  })
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1, maxWidth: width, maxHeight: height })
  return { all, stop: async () => { await cdp.send('Page.stopScreencast'); await cdp.detach() } }
}

/** Makes every frame of the page last `ms` and be another one than the last, so none is too short to be seen. */
export const paced = (p: Page, ms = 40) => p.evaluate(`(() => {
  const dot = document.body.appendChild(document.createElement('i'))
  dot.style.cssText = 'position:fixed;z-index:2147483647;left:0;bottom:0;width:2px;height:2px'
  let n = 0
  const tick = () => { dot.style.background = n++ % 2 ? '#fff' : '#000'; for (const t = performance.now(); performance.now() - t < ${ms};); requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
})()`)

/** `n` more frames of a recording. */
export function more(film: { all: Painted[] }, n: number) {
  const from = film.all.length
  return vi.waitFor(() => { if (film.all.length < from + n) throw new Error('too few frames') }, { timeout: 15_000 })
}

/** Which pictures of one colour each are in sight in an area of the page in that frame, and from where to where across it in
 *  px, however dim: a picture's edge is half dark. */
export async function inSight<T extends string>(p: Page, { png }: Painted, area: Area, colours: Record<T, readonly number[]>) {
  const scale = (await sharp(png).metadata()).width! / p.viewportSize()!.width, wide = Math.round(area.width)
  const [left, top, width, height] = [area.x, area.y, area.width, area.height].map((v) => Math.round(v * scale)) as [number, number, number, number]
  const px = await sharp(png).extract({ left, top, width, height }).resize({ width: wide, height: 9, fit: 'fill', kernel: 'nearest' }).removeAlpha().raw().toBuffer()
  const pure = (c: readonly number[]) => c.map((v) => v / Math.max(...c)), names = (Object.keys(colours) as T[]).map((name) => ({ name, of: pure(colours[name]) }))
  const seen = new Map<T, [from: number, to: number]>()
  for (let i = 0; i < px.length; i += 3) {
    const c = [...px.subarray(i, i + 3)], x = (i / 3) % wide
    // Words are grey, and the ground is dark.
    if (Math.max(...c) < 60 || Math.min(...c) > 0.7 * Math.max(...c)) continue
    const is = pure(c), far = (of: number[]) => Math.hypot(...of.map((v, n) => v - is[n]!)), { name } = names.reduce((a, b) => (far(a.of) <= far(b.of) ? a : b)), at = seen.get(name)
    seen.set(name, at ? [Math.min(at[0], x), Math.max(at[1], x)] : [x, x])
  }
  return new Map([...seen].sort(([, a], [, b]) => a[0] - b[0]))
}

/** The page is busy for a tenth of a second and more once the first frame of a move is out: what a message that comes gives it to
 *  do. What the browser moves by itself goes on, and what the page draws stands until then. */
const BUSY = `(() => {
  const { animate } = Element.prototype
  let on = false
  Element.prototype.animate = function (...how) {
    if (!on) {
      on = true
      requestAnimationFrame(() => setTimeout(() => {
        for (const t = performance.now(); performance.now() - t < 120;);
        setTimeout(() => { on = false }, 600)
      }))
    }
    return animate.apply(this, how)
  }
})()`

/** The rows of px of an area that hold something red in that frame, and those that hold something green. `columns`: columns of px. */
async function redAndGreen(p: Page, { png }: Painted, area: Area, columns = false) {
  const scale = (await sharp(png).metadata()).width! / p.viewportSize()!.width
  const [left, top, width, height] = [area.x, area.y, area.width, area.height].map((v) => Math.round(v * scale)) as [number, number, number, number]
  const px = await sharp(png).extract({ left, top, width, height }).removeAlpha().raw().toBuffer(), red = new Set<number>(), green = new Set<number>()
  for (let i = 0; i < px.length; i += 3) {
    const [r, g, b] = [px[i]!, px[i + 1]!, px[i + 2]!], at = columns ? (i / 3) % width : Math.floor(i / 3 / width)
    if (r > 90 && r > 1.7 * Math.max(g, b)) red.add(at)
    else if (g > 90 && g > 1.7 * Math.max(r, b)) green.add(at)
  }
  return { red, green }
}

/** Every frame painted from just before `change` until `ms` after it in which something red is to be seen in an area. */
async function redFrames(p: Page, area: Area, change: () => Promise<unknown>, ms: number) {
  const film = await paintedFrames(p)
  await p.waitForTimeout(150)
  await change()
  await p.waitForTimeout(ms)
  await film.stop()
  return (await Promise.all(film.all.map((frame) => redAndGreen(p, frame, area)))).filter(({ red }) => red.size)
}
/** The topmost row of what is red in an area, frame by frame, as it is painted until `ms` after `change`. */
export const wayOf = async (p: Page, area: Area, change: () => Promise<unknown>, ms = 600) => (await redFrames(p, area, change, ms)).map(({ red }) => Math.min(...red))
/** What is red goes its way in an area, as it is painted until `ms` after `change`: at how many places (its topmost row), and in how
 *  many frames something green was below it. `beside`: at how many places something green was; `apart`: by how many px more or less the
 *  two were apart in a frame than they mostly are. `told`: the two, frame by frame. */
export async function seenGoing(p: Page, area: Area, change: () => Promise<unknown>, ms = 600) {
  const seen = await redFrames(p, area, change, ms), top = (rows: Set<number>) => Math.min(...rows), both = seen.filter(({ green }) => green.size), apart = both.map(({ red, green }) => top(green) - top(red)).sort((a, b) => a - b), mostly = apart[apart.length >> 1]!
  return {
    places: new Set(seen.map(({ red }) => top(red))).size, open: seen.filter(({ red, green }) => Math.max(...green) > Math.max(...red)).length,
    beside: new Set(both.map(({ green }) => top(green))).size, apart: Math.max(...apart.map((by) => Math.abs(by - mostly))),
    told: seen.map(({ red, green }) => `${top(red)}${green.size ? `/${top(green)}` : ''}`).join(' '),
  }
}

/** The same while the page has no time for it: busy from the first frame of the move (of what `moves` selects) until after its end,
 *  `ms` later. What the browser moves by itself is painted at place after place meanwhile; what the page has to draw stands, and
 *  is then at its end. */
export async function whileBusy(p: Page, area: Area, moves: string, change: () => Promise<unknown>, ms = 1300) {
  await p.evaluate(`(() => {
    const before = new Set(document.getAnimations())
    window.wasBusy = false
    const look = () => requestAnimationFrame(document.getAnimations().some((a) => !before.has(a) && a.effect.target?.matches(${JSON.stringify(moves)})) ? () => setTimeout(() => { for (const t = performance.now(); performance.now() - t < ${ms};); window.wasBusy = true }) : look)
    look()
  })()`)
  return seenGoing(p, area, async () => { await change(); await expect.poll(() => p.evaluate('window.wasBusy'), { timeout: 15_000 }).toBe(true) }, 500)
}

/** What the page moves by script takes so many times longer, so that a loaded computer paints enough of it. */
export const longer = (p: Page, times = 4) => p.evaluate(`(() => {
  const { animate } = Element.prototype
  Element.prototype.animate = function (frames, how) { return animate.call(this, frames, { ...how, duration: how.duration * ${times} }) }
})()`)

/** On a busy page `change`, there (`on`) and back in turn, never has what is red painted over what is green. Both are filmed twice,
 *  and again until each was painted on its way: of a move a loaded computer can paint the end alone. It ends as it began.
 *  `before`: before each film. `columns`: they stand side by side. `there`: back, it is gone at once. */
export async function neverOver(p: Page, area: Area, change: (on: boolean) => Promise<unknown>, { before, columns = false, there = false }: { before?: () => Promise<unknown>; columns?: boolean; there?: boolean } = {}) {
  const unseen = new Map((there ? ['there'] : ['there', 'back']).map((way) => [way, '']))
  await p.evaluate(BUSY)
  for (let i = 0; i < 4 || i % 2 || (unseen.size && i < 20); i++) {
    const way = i % 2 ? 'back' : 'there'
    await before?.()
    const film = await paintedFrames(p)
    await p.waitForTimeout(150)
    await change(way === 'there')
    await p.waitForTimeout(1000)
    await film.stop()
    const seen = (await Promise.all(film.all.map((frame) => redAndGreen(p, frame, area, columns)))).map(({ red, green }) => ({ red: red.size, both: [...red].filter((at) => green.has(at)).length }))
    const told = seen.map(({ red, both }) => `${red}${both ? ` (${both} over the other)` : ''}`).join(' ')
    expect(Math.max(0, ...seen.map(({ both }) => both)), `${way}, its size in each frame: ${told}`).toBe(0)
    if (new Set(seen.map(({ red }) => red)).size > 2) unseen.delete(way)
    else if (unseen.has(way)) unseen.set(way, told)
  }
  expect([...unseen], 'not once painted on its way').toEqual([])
}
