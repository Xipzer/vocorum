// The frames a page really paints, in either engine. A picture can be in the page, whole and in its place, and be painted
// as nothing for as long as the browser decodes it: neither the DOM nor a screenshot, which waits for that, tells of it.
// Chromium's screencast comes over CDP, WebKit's over the protocol its Playwright speaks.
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import { engine } from './fold-kit.ts'

/** `at`: when it was painted, in ms. */
export type Painted = { png: Buffer; at: number }
type Session = { on(event: string, heard: (e: never) => void): void; off(event: string, heard: (e: never) => void): void; send(method: string, params?: object): Promise<{ generation: number }> }

/** Every frame from now until `stop`, `all` as they come. A frame shorter than the recorder's own pace is missed: `paced` makes each last. */
export async function paintedFrames(p: Page): Promise<{ all: Painted[]; stop: () => Promise<void> }> {
  const { width, height } = p.viewportSize()!, all: Painted[] = []
  if (engine === 'webkit') {
    const session = (p as unknown as { _connection: { toImpl(p: Page): { delegate: { _pageProxySession: Session } } } })._connection.toImpl(p).delegate._pageProxySession
    let generation = 0
    const heard = (e: { data: string; timestamp?: number }) => {
      all.push({ png: Buffer.from(e.data, 'base64'), at: e.timestamp ? e.timestamp * 1000 : Date.now() })
      void session.send('Screencast.screencastFrameAck', { generation }).catch(() => {})
    }
    session.on('Screencast.screencastFrame', heard)
    ;({ generation } = await session.send('Screencast.startScreencast', { quality: 95, width, height, toolbarHeight: 0 }))
    return { all, stop: async () => { await session.send('Screencast.stopScreencast').catch(() => {}); session.off('Screencast.screencastFrame', heard) } }
  }
  const cdp = await p.context().newCDPSession(p)
  cdp.on('Page.screencastFrame', (e) => {
    all.push({ png: Buffer.from(e.data, 'base64'), at: e.metadata.timestamp! * 1000 })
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

/** The colour of a frame around each of these places (CSS px of the page), as [r, g, b]. */
export async function colours(frame: Painted, places: Array<{ x: number; y: number }>, width: number) {
  const { data, info } = await sharp(frame.png).removeAlpha().raw().toBuffer({ resolveWithObject: true }), scale = info.width / width
  return places.map(({ x, y }) => {
    const sum = [0, 0, 0], cx = Math.round(x * scale), cy = Math.round(y * scale)
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const c of [0, 1, 2]) sum[c]! += data[((cy + dy) * info.width + cx + dx) * info.channels + c]!
    return sum.map((v) => v / 9)
  })
}
