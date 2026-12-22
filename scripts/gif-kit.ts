// Records a scripted journey through the app as a looping GIF. In the desktop app (scripts/app-window.ts)
// the window's own screenshots are the frames, taken back to back with their times; in a Playwright page
// Chromium's screencast keeps every frame it draws. Neither shows the pointer, so a pointer (or a finger on
// touch) is drawn into the page, and ffmpeg turns the frames into a GIF with one palette.
// Used by scripts/demo-gifs.ts.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { AppWindow, type AppLocator } from './app-window.ts'

/** What a journey drives: the desktop app's window, or a Playwright page. */
export type Surface = Page | AppWindow
type Target = Locator | AppLocator
const evaluate = <T>(page: Surface, expression: string) => (page instanceof AppWindow ? page.evaluate<T>(expression) : page.evaluate<T>(expression))

export type Clip = { x: number; y: number; width: number; height: number }
export type Film = {
  /** The GIF to write. */
  out: string
  /** The part of the window to keep, in CSS pixels (default: all of it). */
  clip?: Clip
  /** Width of the GIF in pixels (default: the clip's own). */
  width?: number
  /** Frames a second (default 12.5: a GIF counts time in hundredths, so each frame lasts exactly 80 ms). */
  fps?: number
  /** How long the last frame stays before the loop starts again, ms (default 1200). */
  rest?: number
}

// The pointer and the finger, drawn above the page and blind to it. They follow the page's own
// pointer and touch events, so whatever drives the page is what the GIF shows.
const OVERLAY = `(() => {
  if (window.__gifPointer) return
  window.__gifPointer = true
  const css = 'position:fixed;left:0;top:0;pointer-events:none;z-index:2147483647;will-change:transform;'
  const add = () => {
    const arrow = document.createElement('div')
    arrow.style.cssText = css + 'width:22px;height:22px;display:none'
    arrow.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 2 L3 17 L7.2 13.2 L10 19.5 L12.6 18.4 L9.9 12.2 L15.5 12.2 Z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>'
    const finger = document.createElement('div')
    finger.style.cssText = css + 'width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;background:rgb(255 255 255 / 0.35);border:2px solid rgb(255 255 255 / 0.8);display:none'
    document.documentElement.append(arrow, finger)
    const ring = (x, y) => {
      const r = document.createElement('div')
      r.style.cssText = css + 'width:36px;height:36px;margin:-18px 0 0 -18px;border-radius:50%;border:3px solid rgb(255 255 255 / 0.9);transform:translate(' + x + 'px,' + y + 'px) scale(0.3);opacity:1;transition:transform 380ms ease-out,opacity 380ms ease-out'
      document.documentElement.append(r)
      requestAnimationFrame(() => requestAnimationFrame(() => { r.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(1.3)'; r.style.opacity = '0' }))
      setTimeout(() => r.remove(), 450)
    }
    addEventListener('mousemove', (e) => { arrow.style.display = 'block'; arrow.style.transform = 'translate(' + (e.clientX - 3) + 'px,' + (e.clientY - 2) + 'px)' }, true)
    addEventListener('mousedown', (e) => ring(e.clientX, e.clientY), true)
    const touch = (e) => {
      const t = e.touches[0]
      if (!t) { finger.style.display = 'none'; return }
      arrow.style.display = 'none'
      finger.style.display = 'block'
      finger.style.transform = 'translate(' + t.clientX + 'px,' + t.clientY + 'px)'
    }
    // Over a framed page the events are that page's own: the journey says where the pointer is (framed, in glide).
    window.__gifAt = (x, y) => { arrow.style.display = 'block'; arrow.style.transform = 'translate(' + (x - 3) + 'px,' + (y - 2) + 'px)' }
    window.__gifRing = ring
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) addEventListener(type, touch, true)
  }
  if (document.documentElement) add(); else addEventListener('DOMContentLoaded', add)
})()`

/** Draw the pointer in every page of `page`'s window from now on (and in this one). */
export async function showPointer(page: Surface) {
  if (!(page instanceof AppWindow)) await page.context().addInitScript({ content: OVERLAY })
  await evaluate(page, OVERLAY)
}

const at = new WeakMap<Surface, { x: number; y: number }>()
/** Moves the pointer to `target` (a point or the middle of an element) at a hand's pace. */
export async function glide(page: Surface, target: Target | { x: number; y: number }, { ms = 450, framed = false }: { ms?: number; /** It goes over a framed page. */ framed?: boolean } = {}) {
  const to = 'x' in target ? target : await centre(target)
  // With no move of its own yet, the pointer comes in from a little below and to the left, inside the window.
  const { height } = page.viewportSize()!
  const from = at.get(page) ?? { x: Math.max(4, to.x - 120), y: Math.min(height - 4, to.y + 80) }
  const steps = Math.max(8, Math.round(ms / 16))
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2
    const x = from.x + (to.x - from.x) * e, y = from.y + (to.y - from.y) * e
    await page.mouse.move(x, y)
    if (framed) await evaluate(page, `(window.__gifAt(${x}, ${y}), 1)`)
    await page.waitForTimeout(ms / steps)
  }
  at.set(page, to)
  return to
}
async function centre(target: Target) {
  const box = await target.boundingBox()
  if (!box) throw new Error('Nothing to point at')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
/** Glides to `target` and clicks it. */
export async function press(page: Surface, target: Target | { x: number; y: number }, options: { ms?: number; button?: 'left' | 'right'; framed?: boolean } = {}) {
  const { x, y } = await glide(page, target, options)
  await page.waitForTimeout(120)
  if (options.framed) await evaluate(page, `(window.__gifRing(${x}, ${y}), 1)`)
  await page.mouse.down({ button: options.button ?? 'left' })
  await page.waitForTimeout(70)
  await page.mouse.up({ button: options.button ?? 'left' })
}
/** Types `text` at a person's pace. */
export async function type(page: Surface, text: string, { each = 55 } = {}) {
  for (const ch of text) {
    await page.keyboard.type(ch)
    await page.waitForTimeout(each)
  }
}

/** Films `journey` on `page` and writes the GIF; returns its size in bytes. */
export async function film(page: Surface, options: Film, journey: () => Promise<void>) {
  const fps = options.fps ?? 12.5
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-gif-'))
  const frames: Array<{ file: string; t: number }> = []
  const started = performance.now()
  if (page instanceof AppWindow) {
    // Each frame is stamped when its screenshot was asked for: the window as it was then.
    let filming = true, drawn = 0
    const shoot = (async () => {
      while (filming) {
        const t = performance.now() / 1000
        const png = await page.screenshot()
        drawn ||= png.readUInt32BE(16)
        const file = path.join(dir, `${String(frames.length).padStart(5, '0')}.png`)
        fs.writeFileSync(file, png)
        frames.push({ file, t })
      }
    })()
    try {
      await journey()
    } catch (error) {
      // What it showed up to the failure, beside where the GIF would go, to see why.
      filming = false
      await shoot
      await encode(page, { ...options, out: options.out.replace(/\.gif$/, '.failed.gif') }, dir, frames, drawn, started, fps).catch(() => {})
      throw error
    } finally {
      filming = false
      await shoot
    }
    return encode(page, options, dir, frames, drawn, started, fps)
  }
  const ratio = await page.evaluate<number>('devicePixelRatio')
  let drawn = 0
  const { width: vw, height: vh } = page.viewportSize()!
  const cdp = await page.context().newCDPSession(page)
  let writing = Promise.resolve()
  cdp.on('Page.screencastFrame', (frame) => {
    const file = path.join(dir, `${String(frames.length).padStart(5, '0')}.png`)
    frames.push({ file, t: frame.metadata.timestamp ?? performance.now() / 1000 })
    const png = Buffer.from(frame.data, 'base64')
    // A screencast frame need not be at the window's pixel ratio (a phone's is drawn smaller): its own width says.
    drawn ||= png.readUInt32BE(16)
    writing = writing.then(() => fs.promises.writeFile(file, png))
    void cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {})
  })
  await cdp.send('Page.startScreencast', { format: 'png', maxWidth: Math.round(vw * ratio), maxHeight: Math.round(vh * ratio), everyNthFrame: 1 })
  // A still page sends no frames: one change at the start gives the first.
  await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))')
  try {
    await journey()
  } finally {
    await page.waitForTimeout(80)
    await cdp.send('Page.stopScreencast').catch(() => {})
    await writing
    await cdp.detach().catch(() => {})
  }
  return encode(page, options, dir, frames, drawn, started, fps)
}

async function encode(page: Surface, options: Film, dir: string, frames: Array<{ file: string; t: number }>, drawn: number, started: number, fps: number) {
  const { width: vw, height: vh } = page.viewportSize()!
  const length = (performance.now() - started) / 1000
  // What the film showed in words, for a privacy word scan before it is published (GIF_TEXT=<dir>).
  if (process.env['GIF_TEXT']) {
    fs.mkdirSync(process.env['GIF_TEXT'], { recursive: true })
    const words = await evaluate<string>(page, "document.body.innerText + '\\n' + [...document.querySelectorAll('[title],[aria-label],img[alt]')].map((e) => [e.getAttribute('title'), e.getAttribute('aria-label'), e.getAttribute('alt')].filter(Boolean).join(' ')).join('\\n')")
    fs.writeFileSync(path.join(process.env['GIF_TEXT'], path.basename(options.out, '.gif') + '.txt'), words)
  }
  if (!frames.length) throw new Error('The page drew nothing')
  // Each frame lasts until the next one; the last one rests before the loop.
  const list = frames.map((f, i) => {
    const next = frames[i + 1]?.t ?? f.t + (options.rest ?? 1200) / 1000
    return `file '${f.file}'\nduration ${Math.max(0.001, next - f.t).toFixed(4)}`
  })
  list.push(`file '${frames.at(-1)!.file}'`)
  fs.writeFileSync(path.join(dir, 'frames.txt'), list.join('\n') + '\n')
  const clip = options.clip ?? { x: 0, y: 0, width: vw, height: vh }
  const scale = drawn / vw
  const px = (n: number) => Math.round(n * scale)
  const width = options.width ?? clip.width
  const filter = [
    `crop=${px(clip.width)}:${px(clip.height)}:${px(clip.x)}:${px(clip.y)}`,
    `fps=${fps}`,
    `scale=${width}:-1:flags=lanczos`,
    'split[a][b];[a]palettegen=max_colors=192:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
  ].join(',')
  fs.mkdirSync(path.dirname(options.out), { recursive: true })
  const run = spawnSync(process.env['FFMPEG'] ?? 'ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'frames.txt'), '-vf', filter, '-loop', '0', options.out], { encoding: 'utf8' })
  fs.rmSync(dir, { recursive: true, force: true })
  if (run.status !== 0) throw new Error(`ffmpeg: ${run.stderr || run.error?.message}`)
  const bytes = fs.statSync(options.out).size
  console.log(`${path.basename(options.out)}: ${(bytes / 1024).toFixed(0)} KB, ${length.toFixed(1)} s, ${frames.length} frames`)
  return bytes
}
