// Exercise the actual Lightbox and attachment owner, using only local marker images and a test pattern.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { build } from 'esbuild'
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) && fs.readdirSync(cache).sort().reverse()
  .map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)))
const check = test.runIf(!!executablePath), proof = process.env['VIEWER_PROOF']
const origin = 'http://127.0.0.1:9876/'
let browser: Browser, p: Page, client: CDPSession, errors: string[], script: string, css: string, movie: Buffer | undefined
beforeAll(async () => {
  if (!executablePath) return
  const resolveDir = path.resolve(import.meta.dirname, '../web/src')
  const bundle = await build({ bundle: true, write: false, outdir: 'fixture', jsx: 'automatic', minify: true,
    plugins: [{ name: 'isolated-viewer', setup(b) {
      b.onLoad({ filter: /\/extensions\.tsx$/ }, () => ({ contents: 'export const extensions = []' }))
      b.onLoad({ filter: /pdf\.worker\.min\.mjs$/ }, () => ({ contents: 'export default ""' }))
      b.onResolve({ filter: /.*/ }, a => a.kind === 'url-token' ? { path: a.path, external: true } : undefined)
    } }],
    stdin: { resolveDir, loader: 'tsx', contents: `
      import './motion.ts'
      import './stylesheets.ts'
      import { createRoot } from 'react-dom/client'
      import { Lightbox, Attachments } from './Media.tsx'
      const root = createRoot(document.querySelector('#root'))
      const mode = location.hash.slice(1), closed = window.closedItems = []
      const render = window.renderRow = (base = 'A') => {
        const items = [0, 1, 2].map(i => ({ name: base + i, width: 800, height: 600,
          video: mode === 'video' && i === 0, url: '/attachments/' + (71 + i) + '/' + base + i + (mode === 'video' && !i ? '.webm' : '.png') }))
        const close = index => { closed.push(items[index].name); root.render(null) }
        root.render(mode === 'row' ? <Attachments attachments={items.map((m,i) => ({ ...m, filename: m.name + '.png', id: String(i + 71), size: 30, content_type: 'image/png' }))} />
          : <Lightbox items={items} start={0} onClose={close} />)
      }
      render()
    ` },
  })
  script = bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text
  css = bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text
  browser = await chromium.launch({ executablePath })
})
afterAll(async () => { await browser?.close() })
afterEach(async () => { await p?.context().close(); expect(errors).toEqual([]) })

const save = (name: string, data: unknown) => {
  if (proof) fs.writeFileSync(path.join(proof, name + '.json'), JSON.stringify(data, null, 2) + '\n')
}
const frame = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
const stage = '.lightbox-stage'
const read = () => p.evaluate(() => {
  const el = document.querySelector<HTMLElement>('.lightbox'), stage = el?.querySelector<HTMLElement>('.lightbox-stage')
  const img = stage?.querySelector<HTMLImageElement>('img'), video = stage?.querySelector('video')
  return { name: el?.getAttribute('aria-label'), closed: Reflect.get(window, 'closedItems') as string[],
    drag: el?.hasAttribute('data-drag'), shift: stage?.style.translate, page: stage?.style.transform,
    neighbour: !!stage?.querySelector('.viewer-neighbour'), zoom: el?.hasAttribute('data-pinched'),
    pinch: el?.hasAttribute('data-pinched'), image: img?.style.transform,
    video: video?.getAttribute('src'), time: video?.currentTime }
})
async function open(theme: string, mode = 'lightbox') {
  errors = []
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    reducedMotion: 'no-preference', serviceWorkers: 'block' })
  p = await ctx.newPage()
  client = await ctx.newCDPSession(p)
  p.setDefaultTimeout(2800)
  p.on('pageerror', e => errors.push(e.message))
  await p.routeWebSocket('**/*', ws => ws.close())
  await p.route('**/*', r => {
    const req = r.request(), url = req.url()
    // As it goes the page may tell the hub of a slow frame, which a busy computer has.
    if (req.method() !== 'GET' && !url.endsWith('/client/perf')) errors.push(`${req.method()} ${url}`)
    if (url === origin) return r.fulfill({ contentType: 'text/html', body: `<!doctype html><html ${theme === 'dark' ? 'data-theme="dark"' : ''}><meta name="viewport" content="width=device-width,initial-scale=1"><body><div id="root"></div></body></html>` })
    if (url === origin + 'viewer.js') return r.fulfill({ contentType: 'application/javascript', body: script })
    if (url === origin + 'viewer.css') return r.fulfill({ contentType: 'text/css', body: css })
    if (url.startsWith(origin + 'attachments/')) {
      if (url.includes('.webm') && movie) {
        const range = req.headers()['range'], at = Number(range?.match(/bytes=(\d+)/)?.[1] ?? 0)
        return r.fulfill({ status: range ? 206 : 200, contentType: 'video/webm', body: movie.subarray(at), headers: {
          'accept-ranges': 'bytes', ...(range ? { 'content-range': `bytes ${at}-${movie.length - 1}/${movie.length}` } : {}),
        } })
      }
      return r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="green"/></svg>' })
    }
    return r.abort()
  })
  await p.goto(origin + '#' + mode)
  await p.addStyleTag({ url: '/viewer.css' })
  await p.addScriptTag({ url: '/viewer.js' })
  if (mode === 'row') await p.locator('.media-open').first().tap()
  await p.locator(stage).waitFor()
  if (mode !== 'video') await p.locator(`${stage} img`).first().evaluate(img => (img as HTMLImageElement).decode())
  await p.evaluate(() => document.addEventListener('touchstart', e => {
    Reflect.set(window, 'contact', e.touches[0])
  }, { capture: true, passive: true }))
  await p.waitForTimeout(260)
}
const point = (x: number, y: number, id = 0) => ({ x, y, id })
const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', ...touchPoints: ReturnType<typeof point>[]) =>
  client.send('Input.dispatchTouchEvent', { type, touchPoints })
async function flick(horizontal: boolean) {
  await touch('touchStart', point(235, 174))
  await touch('touchMove', horizontal ? point(104, 175) : point(236, 440))
  await frame()
  const moving = await read()
  expect(moving.drag).toBe(true)
  return moving
}
async function late(horizontal: boolean) {
  const attached = await p.evaluate(horizontal => {
    const { target, identifier } = Reflect.get(window, 'contact') as Touch
    const t = new Touch({ target, identifier, clientX: horizontal ? 64 : 235, clientY: horizontal ? 175 : 500 })
    target.dispatchEvent(new TouchEvent('touchmove', { touches: [t], changedTouches: [t], bubbles: true, cancelable: true }))
    target.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [t], bubbles: true, cancelable: true }))
    return (target as Node).isConnected
  }, horizontal)
  await p.waitForTimeout(340)
  await touch('touchCancel')
  return attached
}
const resume = () => p.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
const resize = () => p.setViewportSize({ width: 428, height: 754 })
const replace = () => p.evaluate('renderRow("B")')
const zoom = () => p.getByRole('button', { name: 'Zoom in', exact: true }).evaluate(el => (el as HTMLElement).click())

for (const theme of ['vocorum', 'dark']) {
  for (const reason of ['resize', 'resume', 'hide', 'replace', 'step', 'zoom', 'cancel', 'intent', 'repaint'] as const) {
    for (const horizontal of [false, true]) check(`viewer ${horizontal ? 'page' : 'close'} ${reason}: ${theme}`, async () => {
      await open(theme)
      const moving = await flick(horizontal)
      if (reason === 'resize') await resize()
      if (reason === 'resume') await resume()
      if (reason === 'hide') await p.evaluate(() => window.dispatchEvent(new Event('pagehide')))
      if (reason === 'repaint') await p.evaluate('renderRow(); window.dispatchEvent(new Event("resize"))')
      if (reason === 'replace') await replace()
      if (reason === 'step') await p.keyboard.press('ArrowRight')
      if (reason === 'zoom') await zoom()
      if (reason === 'cancel') await touch('touchCancel')
      await frame()
      const changed = await read()
      const intentional = reason === 'intent' || reason === 'repaint'
      if (intentional) { await touch('touchEnd'); await p.waitForTimeout(330) }
      else if (reason !== 'cancel') expect(await late(horizontal)).toBe(true)
      const after = await read()
      save(`${theme}-${horizontal ? 'page' : 'close'}-${reason}`, { moving, changed, after })
      if (intentional && !horizontal) expect(after.closed).toEqual(['A0'])
      else {
        const name = reason === 'replace' ? 'B0' : reason === 'step' || intentional ? 'A1' : 'A0'
        expect(after).toMatchObject({ name, closed: [], drag: false, shift: '', page: '', neighbour: false, zoom: reason === 'zoom' })
      }
    })
  }

  for (const reason of ['resize', 'resume', 'replace', 'pan'] as const) check(`pinched pan ${reason}: ${theme}`, async () => {
    await open(theme)
    await touch('touchStart', point(144, 420), point(244, 420, 1))
    await touch('touchMove', point(28, 420), point(360, 420, 1))
    await touch('touchEnd')
    await p.waitForTimeout(310)
    const enlarged = await read()
    expect(enlarged.pinch).toBe(true)
    await touch('touchStart', point(220, 420))
    await touch('touchMove', point(154, 400))
    await frame()
    const moved = await read()
    expect(moved.image).not.toBe(enlarged.image)
    if (reason === 'resize') await resize()
    if (reason === 'resume') await resume()
    if (reason === 'replace') await replace()
    await frame()
    const held = await read()
    if (reason === 'pan') await touch('touchEnd')
    else await late(true)
    const after = await read()
    save(`${theme}-pan-${reason}`, { enlarged, moved, held, after })
    expect(after).toMatchObject({ name: reason === 'replace' ? 'B0' : 'A0', closed: [], pinch: reason !== 'replace', drag: false })
    if (reason !== 'pan') expect(after.image).toBe(held.image)
  })

  check(`replacing the attachment row retires its old touch: ${theme}`, async () => {
    await open(theme, 'row')
    const moving = await flick(true)
    await replace()
    await p.locator(stage).waitFor({ state: 'detached' })
    await p.locator('.media-open').first().evaluate(el => (el as HTMLElement).click())
    await p.locator(stage).waitFor()
    const attached = await late(true), after = await read()
    save(`${theme}-row`, { moving, attached, after })
    expect(attached).toBe(false)
    expect(after).toMatchObject({ name: 'B0.png', closed: [], drag: false })
  })

  for (const reason of ['resume', 'resize', 'intent']) check(`animated mosaic page ${reason}: ${theme}`, async () => {
    await open(theme, 'row')
    const moving = await flick(true)
    expect(moving.neighbour).toBe(true)
    await touch('touchEnd')
    await p.locator(stage).evaluate(el => {
      const turn = el.getAnimations().find(a => (a.effect as KeyframeEffect).getKeyframes().some(f => 'transform' in f))!
      turn.pause(); Reflect.set(window, 'turn', turn)
    })
    if (reason === 'resume') await resume()
    if (reason === 'resize') await resize()
    await frame()
    await p.evaluate(() => {
      const a = Reflect.get(window, 'turn') as Animation
      if (a.playState === 'paused') a.finish()
    })
    await frame()
    const after = await read()
    save(`${theme}-turn-${reason}`, { moving, after })
    expect(after).toMatchObject({ name: reason === 'intent' ? 'A1.png' : 'A0.png', drag: false, page: '', neighbour: false })
  })

  check(`the button's zoom leaves the picture to a finger: ${theme}`, async () => {
    await open(theme)
    await zoom(); await p.waitForTimeout(310)
    const before = await read()
    await touch('touchStart', point(248, 420))
    await touch('touchMove', point(95, 421))
    await frame()
    await touch('touchEnd')
    const after = await read()
    save(`${theme}-button-pan`, { before, after })
    expect(after).toMatchObject({ name: 'A0', closed: [], zoom: true, drag: false })
    expect(after.image).not.toBe(before.image)
  })
}

// Drive the browser's actual media timeline, including a lift after the video was replaced.
function pattern() {
  if (movie) return
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scrub-'))
  try {
    const file = path.join(dir, 'clip.webm')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10', '-t', '8', '-c:v', 'libvpx', '-threads', '1', '-pix_fmt', 'yuv420p', '-g', '10', file])
    movie = fs.readFileSync(file)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}
type Part = { nodeId: number; attributes?: string[]; children?: Part[]; shadowRoots?: Part[] }
function timeline(node: Part): Part | undefined {
  if (node.attributes?.includes('-webkit-media-controls-timeline')) return node
  for (const child of [...node.children ?? [], ...node.shadowRoots ?? []]) {
    const hit = timeline(child)
    if (hit) return hit
  }
}
for (const theme of ['vocorum', 'dark']) for (const replaceClip of [false, true]) {
  check(`native scrub ${replaceClip ? 'replacement' : 'control'}: ${theme}`, async () => {
    pattern()
    await open(theme, 'video')
    const ready = async () => {
      await p.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2)
      await p.locator('video').evaluate((v: HTMLVideoElement) => { v.pause(); v.currentTime = 1 })
      await frame()
    }
    await ready()
    const slider = timeline((await client.send('DOM.getDocument', { depth: -1, pierce: true })).root)!
    const { model: { content: r } } = await client.send('DOM.getBoxModel', { nodeId: slider.nodeId })
    const at = (fraction: number) => point(r[0]! + (r[2]! - r[0]!) * fraction, (r[1]! + r[5]!) / 2)
    await touch('touchStart', at(0.18))
    await touch('touchMove', at(0.68))
    await frame()
    const dragging = await read()
    if (replaceClip) {
      await replace()
      await p.waitForFunction(() => document.querySelector('video')?.src.includes('B0.webm'))
      await ready()
    }
    const before = await read()
    await touch('touchMove', at(0.86))
    await touch('touchEnd')
    await p.waitForTimeout(230)
    const after = await read()
    save(`${theme}-scrub-${replaceClip}`, { r, dragging, before, after })
    expect(dragging.time).toBeGreaterThan(1.1)
    expect(after).toMatchObject({ name: replaceClip ? 'B0' : 'A0', closed: [], drag: false })
    if (replaceClip) expect(after.time).toBeCloseTo(1, 1)
    else expect(after.time).toBeGreaterThan(4)
  })
}
