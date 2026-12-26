// The frames a page really paints, in either engine. A picture can be in the page, whole and in its place, and be painted
// as nothing for as long as the browser decodes it: neither the DOM nor a screenshot, which waits for that, tells of it.
// Chromium's screencast comes over CDP, WebKit's over the protocol its Playwright speaks.
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import { vi } from 'vitest'
import { engine } from './fold-kit.ts'

/** `at`: when it was painted, in ms. */
export type Painted = { png: Buffer; at: number }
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
export async function inSight<T extends string>(p: Page, { png }: Painted, area: { x: number; y: number; width: number; height: number }, colours: Record<T, readonly number[]>) {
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
