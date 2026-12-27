// Real Composer, AttachSheet, emoji list and send button. Only synthetic thumbnails,
// in-memory upload/send sinks and intercepted documents in a fresh phone context.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { inTurn } from './helpers.ts'
import { finger as hand, shortRests, springAt, type Finger } from './touch-kit.ts'
import { SLOP } from '../web/src/gesture.ts'

const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) && fs.readdirSync(cache).sort().reverse()
  .map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)))
const check = test.runIf(!!executablePath)
const proof = process.env['PICKER_PROOF'], url = 'http://127.0.0.1:9876/'
type Kind = 'photo' | 'emoji'
// Every case in each theme: 88 of them, close to four minutes. A round before a release takes one theme, the next the other.
const THEMES = inTurn(['vocorum', 'dark'], 1)
let browser: Browser, script: string, css: string, p: Page, client: CDPSession, tip: Finger, errors: string[]
beforeAll(async () => {
  if (!executablePath) return
  const resolveDir = path.resolve(import.meta.dirname, '../web/src')
  const assets = await build({ bundle: true, write: false, outdir: 'fixture', jsx: 'automatic', minify: true,
    plugins: [{ name: 'synthetic-library', setup(b) {
      b.onLoad({ filter: /\/extensions\.tsx$/ }, () => ({ contents: 'export const extensions = []' }))
      b.onLoad({ filter: /pdf\.worker\.min\.mjs$/ }, () => ({ contents: 'export default ""' }))
      b.onResolve({ filter: /.*/ }, a => a.kind === 'url-token' ? { path: a.path, external: true } : undefined)
      b.onLoad({ filter: /\/emoji\.json$/ }, () => ({ contents: 'export default "/emoji.json"', loader: 'js' }))
      b.onLoad({ filter: /\/photos\.ts$/ }, () => ({ contents: `
        export const THUMB = 104, SMALLER = { longest: 3840, quality: 0.8 }, photoCancelled = () => false
        const photos = Array.from({ length: 48 }, (_, i) => ({ id: 'tile-' + i, name: 'tile-' + i + '.png',
          width: 20, height: 20, kind: 'image', created: 0 }))
        const library = { status: async () => 'granted', recent: async () => photos,
          get: async ids => photos.filter(p => ids.includes(p.id)),
          thumb: () => 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>'),
          upload(id, filename) {
            window.sink.uploads.push(id)
            return { done: Promise.resolve({ id: '401', filename, size: 12, url: '/attachments/401/' + filename, content_type: 'image/png' }), cancel() {} }
          } }
        export const photoLibrary = async () => library
      ` }))
    } }],
    stdin: { resolveDir, loader: 'tsx', contents: `
      import './motion.ts'
      import './stylesheets.ts'
      import { createRoot } from 'react-dom/client'
      import { store } from './store.ts'
      import { api } from './api.ts'
      import { bindInput } from './input-owner.ts'
      import { Composer } from './Composer.tsx'
      const permissions = '1099511627775', guild = { id: '11', name: 'Example', permissions }
      const channel = { id: '71', name: 'Notes', guild_id: guild.id, type: 0, permissions }
      const me = { id: '31', username: 'Writer' }, sink = window.sink = { uploads: [], sends: [], errors: [] }
      store.data.state = { guild, guilds: [guild], me, users: [me], device: { id: 'fixture' }, bot: { id: '12' },
        channels: [channel], threads: [], machines: [], roles: [], members: [], emojis: [], features: ['message-nonce'], favourites: [], commands: [], read: {} }
      bindInput(store.data.state)
      store.data.online = true
      store.data.messages[channel.id] = { list: [], hasMore: false, loading: false }
      api.send = async (id, body) => {
        sink.sends.push({ id, files: body.attachmentIds, text: body.content })
        await new Promise(done => { window.finishSend = done })
        return { channel_id: id, id: '91', author: me, content: body.content, nonce: body.nonce, timestamp: new Date().toISOString(),
          attachments: [], mentions: [], embeds: [], type: 0 }
      }
      const root = createRoot(document.querySelector('#root'))
      store.data.state.channels.push({ ...channel, id: '72', name: 'Other' })
      store.data.messages['72'] = { list: [], hasMore: false, loading: false }
      window.switchChat = id => root.render(<main className="chat" data-id={id} style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column' }}>
        <header className="chat-header"/><div className="messages" style={{ flex: 1 }}><button id="row">Garden</button></div>
        <div className="chat-foot"><div className="footer"><Composer channelId={id} placeholder="Notes" commands={[]} channels={[channel]}
          replyTo={null} onError={e => sink.errors.push(e)} /></div></div>
      </main>)
      window.switchChat(channel.id)
    ` },
  })
  script = assets.outputFiles.find(f => f.path.endsWith('.js'))!.text
  css = assets.outputFiles.find(f => f.path.endsWith('.css'))!.text
  browser = await chromium.launch({ executablePath })
})
afterAll(async () => { await browser?.close() })
afterEach(async () => { await p?.context().close(); expect(errors).toEqual([]) })

const frame = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
const settled = async () => {
  await frame()
  await p.waitForFunction(() => !document.querySelector('.attach-sheet')?.getAnimations().some(a => a.playState === 'running'))
}
const capture = () => p.evaluate(() => {
  const el = document.querySelector<HTMLElement>('.attach-sheet')!
  const list = el.querySelector('.attach-photos,.emoji-scroll')!
  return { top: el.getBoundingClientRect().top, scroll: list.scrollTop, held: el.hasAttribute('data-dragging'),
    limit: parseFloat(getComputedStyle(el).getPropertyValue('--attach-limit')), down: Number(document.body.dataset.down),
    grid: document.body.dataset.grid, selected: document.querySelectorAll('.attach-tile.on').length }
})
const save = (name: string, data: unknown) => {
  if (proof) fs.writeFileSync(path.join(proof, name + '.json'), JSON.stringify(data, null, 2) + '\n')
}
/** `holds`: a finger that rests long enough is a long press, as it is for him. */
async function open(kind: Kind, theme: string, keyboard = false, holds = false) {
  errors = []
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    serviceWorkers: 'block', reducedMotion: 'no-preference' })
  p = await ctx.newPage()
  // When to give up, not how fast it must be: a starved page answers late and is still right.
  p.setDefaultTimeout(15_000)
  p.on('pageerror', e => errors.push(e.message))
  await p.routeWebSocket('**/*', ws => ws.close())
  await p.route('**/*', r => {
    const req = r.request()
    if (req.method() !== 'GET') errors.push(req.method())
    if (req.url() === url) return r.fulfill({ contentType: 'text/html', body: `<!doctype html><html ${theme === 'dark' ? 'data-theme="dark"' : ''}><meta name="viewport" content="width=device-width,initial-scale=1"><body><div id="root"></div></body></html>` })
    if (req.url() === url + 'picker.js') return r.fulfill({ contentType: 'application/javascript', body: script })
    if (req.url() === url + 'picker.css') return r.fulfill({ contentType: 'text/css', body: css })
    if (req.url() === url + 'emoji.json') return r.fulfill({ path: 'web/src/emoji.json' })
    return r.abort()
  })
  if (!holds) await shortRests(p)
  await p.goto(url)
  await p.addStyleTag({ url: '/picker.css' })
  await p.addScriptTag({ url: '/picker.js' })
  client = await ctx.newCDPSession(p)
  // Every stroke on the finger's own clock: a flick reads as a flick, a rest as a rest, under any load.
  tip = await hand(p, { cdp: client })
  await p.evaluate(keyboard => {
    document.addEventListener('touchstart', e => {
      const target = e.target as Element, sheet = target.closest('.attach-sheet')
      if (!sheet) return
      Reflect.set(window, 'contact', e.touches[0])
      document.body.dataset.down = String(sheet.getBoundingClientRect().top)
      document.body.dataset.grid = target.closest('.attach-photos,.emoji-scroll')?.className ?? ''
    }, { capture: true, passive: true })
    document.addEventListener('touchmove', e => {
      document.body.dataset.y = String(Math.round(e.touches[0]!.clientY))
    }, { capture: true, passive: true })
    if (keyboard) document.documentElement.dataset.keyboard = 'open'
  }, keyboard)
  await p.locator(kind === 'photo' ? 'button.attach' : 'button.emoji-button').first().tap()
  await p.locator(kind === 'photo' ? '.attach-tile[aria-pressed]' : '.emoji-scroll .emoji-cell').first().waitFor()
  if (!keyboard) await settled()
}
const lift = (quick = false) => tip.up({ quick })
async function finger(y: number, x = 5) {
  await tip.down(y, x)
  // `quick`: a flick's move, one frame after the last event, however late it is sent.
  return async (dy: number, dx = 0, quick = false) => {
    await tip.move(y + dy, x + dx, { quick })
    // A native scroll can be composited before its move reaches the grid listener.
    await p.waitForFunction(y => document.body.dataset.y === String(y), y + dy)
    await frame()
    return capture()
  }
}

async function full() {
  const half = await capture(), move = await finger(Math.round(half.top + 118))
  await move(-half.limit + 12)
  tip.rest(130) // let go at rest
  await lift()
  await settled()
  const rest = await capture()
  expect(Math.round(half.top - rest.top)).toBe(half.limit)
  return rest
}

async function sendPhoto() {
  const button = p.locator('.attach-quick button[aria-label="Send"]')
  await button.tap()
  await p.waitForFunction(() => !!Reflect.get(window, 'finishSend'))
  await settled()
  const rest = await capture(), y = Math.round(rest.top + 250)
  const touch = await finger(y)
  await touch(136)
  tip.rest(130) // let go at rest
  // The next contact finds the return 140 ms in, however late it comes; and no sooner than it did.
  const spring = await springAt(p, '.attach-sheet', 140)
  await lift()
  await spring()
  await p.waitForTimeout(140)
  const again = await finger(y)
  await p.waitForTimeout(360)
  const held = await capture(), moved = await again(34), reversed = await again(-12)
  await lift()
  await p.evaluate('window.finishSend()')
  await settled()
  const sink = await p.evaluate('window.sink')
  expect(sink).toEqual({ uploads: ['tile-0'], sends: [{ id: '71', files: ['401'], text: '' }], errors: [] })
  expect.soft(Math.abs(held.top - held.down)).toBeLessThanOrEqual(1)
  expect.soft(Math.abs(moved.top - held.down - 34)).toBeLessThanOrEqual(1)
  expect.soft(Math.abs(reversed.top - held.down + 12)).toBeLessThanOrEqual(1)
  return { rest, held, moved, reversed, sink }
}

const cancelTouch = () => tip.cancel()
const pickerState = () => p.evaluate(() => {
  const el = document.querySelector('.attach-sheet')
  return { top: el?.getBoundingClientRect().top ?? null, held: !!el?.hasAttribute('data-dragging'),
    selected: document.querySelectorAll('.attach-tile.on').length,
    text: document.querySelector<HTMLTextAreaElement>('.composer textarea')!.value,
    clicks: document.body.dataset.click ?? '', sends: Reflect.get(window, 'sink').sends.length }
})

// Deliver the trailing frames to the original event target, even if a new grid has since
// replaced it. The contact itself and the change of viewport are Chromium operations.
const rememberContact = () => p.evaluate(() => {
  const t = Reflect.get(window, 'contact') as Touch
  if (!(t.target as Element).closest('.attach-photos,.emoji-scroll')) throw Error('Not a grid contact')
  Reflect.set(window, 'oldContact', t)
})
async function lateStroke() {
  const attached = await p.evaluate(() => {
    const { target, identifier, clientX, clientY } = Reflect.get(window, 'oldContact') as Touch
    const moved = new Touch({ target, identifier, clientX, clientY: clientY + 284 })
    target.dispatchEvent(new TouchEvent('touchmove', { touches: [moved], changedTouches: [moved], bubbles: true, cancelable: true }))
    target.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [moved], bubbles: true, cancelable: true }))
    return (target as Node).isConnected
  })
  await p.waitForTimeout(540)
  return attached
}

for (const theme of THEMES) for (const kind of ['photo', 'emoji'] as const) {
  for (const mode of ['half', 'full', 'caught', 'return', 'width'] as const) {
    check(`viewport changes during ${kind} ${mode}: ${theme}`, async () => {
      await open(kind, theme)
      if (kind === 'photo') await selectPhoto()
      const raised = mode === 'full' || mode === 'width'
      if (raised) await full()
      const before = await pickerState(), y = Math.round(before.top! + 136)
      const move = await finger(y)
      const returning = mode === 'return' || mode === 'caught'
      const pulled = await move(returning ? -134 : 82)
      if (returning) {
        tip.rest(130) // let go at rest
        await lift()
        await p.waitForTimeout(120)
        if (mode === 'caught') await finger(y)
      }
      await rememberContact()
      const size = { width: mode === 'full' ? 390 : 430, height: mode === 'width' ? 844 : 764 }
      await p.setViewportSize(size)
      await p.waitForFunction(s => innerHeight === s.height && innerWidth === s.width, size)
      await frame()
      const resized = await pickerState()
      const attached = await lateStroke()
      if (mode !== 'return') await cancelTouch()
      const after = await pickerState()
      save(`viewport-${theme}-${kind}-${mode}`, { size, before, pulled, resized, attached, after })
      const rest = { ...before, top: raised ? before.top : before.top! + size.height - 844 }
      expect.soft(resized).toEqual(rest)
      expect(after).toEqual(rest)
      if (kind === 'photo' && mode === 'full') save(`viewport-${theme}-sent`, await sendPhoto())
    })
  }

  check(`viewport control: keyboard signal and ordinary ${kind} scrolling: ${theme}`, async () => {
    await open(kind, theme)
    const rest = await full(), y = Math.round(rest.top + 204)
    const pull = await finger(y), first = await pull(45)
    await p.evaluate(() => {
      document.documentElement.style.setProperty('--kb-height', '286px')
      window.dispatchEvent(new Event('vocorum:keyboard'))
      window.dispatchEvent(new Event('resize'))
    })
    const next = await pull(86)
    await cancelTouch()
    await settled()
    const scroll = await finger(y)
    const native = await scroll(-98)
    await lift()
    save(`viewport-${theme}-${kind}-control`, { rest, first, next, native })
    expect([first.top, next.top]).toEqual([rest.top + 45, rest.top + 86])
    expect(native).toMatchObject({ top: rest.top, held: false })
    expect(native.scroll).toBeGreaterThan(0)
  })

  check(`viewport control: retained composer switches chats with ${kind} open: ${theme}`, async () => {
    await open(kind, theme)
    if (kind === 'photo') await selectPhoto()
    const old = await pickerState(), move = await finger(Math.round(old.top! + 124))
    await move(74)
    await rememberContact()
    const change = async (id: string) => {
      await p.evaluate(id => Reflect.get(window, 'switchChat')(id), id)
      await p.locator('.attach-sheet').waitFor({ state: 'detached' })
      await p.locator(`.chat[data-id="${id}"] ${kind === 'photo' ? 'button.attach' : 'button.emoji-button'}`).first().click()
      await p.locator(kind === 'photo' ? '.attach-tile[aria-pressed]' : '.emoji-scroll').first().waitFor()
      await settled()
      return pickerState()
    }
    const other = await change('72')
    const attached = await lateStroke()
    await cancelTouch()
    const after = await pickerState(), restored = await change('71')
    save(`viewport-${theme}-${kind}-chat`, { old, other, attached, after, restored })
    expect(attached).toBe(false)
    expect(other).toMatchObject({ selected: 0, sends: 0, held: false })
    expect(after).toEqual(other)
    expect(restored).toEqual(old)
  })
}
async function selectPhoto() {
  await p.locator('.attach-tile[aria-pressed]').first().tap()
  await p.locator('.attach-tile.on').waitFor()
  await settled()
}

for (const theme of THEMES) for (const kind of ['photo', 'emoji'] as const) {
  for (const height of ['half', 'full']) for (const stop of ['cancel', 'second', 'resume']) {
    check(`interrupt ${kind} ${height} with ${stop}: ${theme}`, async () => {
      await open(kind, theme)
      if (kind === 'photo') await selectPhoto()
      if (height === 'full') await full()
      const before = await pickerState()
      await p.evaluate(() => {
        document.addEventListener('click', e => { document.body.dataset.click = (e.target as Element).tagName }, true)
        document.addEventListener('touchstart', e => { if (e.touches.length > 1) document.body.dataset.second = 'yes' }, true)
      })
      const y = Math.round(before.top! + 128), dy = 116
      const move = await finger(y, 168)
      const pulled = await move(dy)
      if (stop === 'cancel') await cancelTouch()
      else {
        if (stop === 'second') {
          await tip.down([{ id: 0, x: 168, y: y + dy }, { id: 1, x: 232, y: y + dy }])
          expect(await p.evaluate(() => document.body.dataset.second)).toBe('yes')
        } else await p.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
        await lift() // A later lift must not finish the interrupted drag again.
      }
      // Long enough for a wrong second ending to begin; then read once the drawer stands still, however
      // late a starved page started its return.
      await p.waitForTimeout(550)
      await settled()
      const after = await pickerState()
      // If an interruption closed the photo grid, inspect the selection after reopening it.
      if (kind === 'photo' && after.top === null) {
        await p.locator('button.attach').first().tap()
        await p.locator('.attach-tile[aria-pressed]').first().waitFor()
        await settled()
      }
      const selected = await p.locator('.attach-tile.on').count()
      save(`interrupt-${theme}-${kind}-${height}-${stop}`, { before, pulled, after, selected })
      expect(pulled.grid).toContain(kind === 'photo' ? 'attach-photos' : 'emoji-scroll')
      expect(pulled.top - before.top!).toBe(dy)
      expect(selected).toBe(kind === 'photo' ? 1 : 0)
      expect.soft(after).toEqual(before)
      if (kind === 'photo' && height === 'full' && stop === 'cancel') {
        if (after.top !== before.top) await full()
        save(`once-${theme}`, await sendPhoto())
      }
    })
  }

  check(`interrupt controls: deliberate ${kind} collapse, dismissal and tap: ${theme}`, async () => {
    await open(kind, theme)
    const half = await pickerState(), raised = await full()
    const collapse = await finger(Math.round(raised.top + 144))
    await collapse(124, 0, true)
    await lift(true) // a flick down: let go on the next frame
    await settled()
    const lowered = await pickerState()
    expect(lowered.top).toBe(half.top)
    if (kind === 'photo') await selectPhoto()
    else await p.locator('.emoji-scroll button').first().tap()
    const tapped = await pickerState()
    if (kind === 'photo') expect(tapped.selected).toBe(1)
    else expect(tapped.text.length).toBeGreaterThan(0)
    const close = await finger(Math.round(half.top! + 130))
    await close(122)
    await lift()
    await p.locator('.attach-sheet').waitFor({ state: 'detached' })
    const after = await pickerState()
    save(`interrupt-${theme}-${kind}-control`, { half, raised, lowered, tapped, after })
    expect(after).toMatchObject({ top: null, text: tapped.text, sends: 0 })
  })

  for (const caughtReturn of [true, false]) check(`interrupt ${caughtReturn ? 'caught' : 'plain'} ${kind} return during keyboard handover: ${theme}`, async () => {
    await open(kind, theme)
    if (kind === 'photo') await selectPhoto()
    const before = await pickerState(), y = Math.round(before.top! + 125)
    let caught
    if (caughtReturn) {
      const first = await finger(y)
      await first(-134)
      tip.rest(130) // let go at rest
      // The next contact finds the return 140 ms in, however late it comes; and no sooner than it did.
      const spring = await springAt(p, '.attach-sheet', 140)
      await lift()
      await spring()
      await p.waitForTimeout(140)
      const next = await finger(y)
      caught = await next(128)
    }
    // Reopened instead of the keyboard coming up, all of it in the page: the handover waits 700 ms of the page's time, and four
    // commands of a busy computer took longer.
    const yielding = await p.evaluate(async ([button, caught]) => {
      const frame = () => new Promise(requestAnimationFrame), sheets = () => document.querySelectorAll('.attach-sheet.yielding').length
      document.querySelector<HTMLElement>('.composer textarea')!.focus()
      while (!sheets()) await frame()
      if (caught) {
        const contact = Reflect.get(window, 'contact') as Touch
        contact.target.dispatchEvent(new TouchEvent('touchcancel', { touches: [], changedTouches: [contact], bubbles: true }))
      }
      await frame()
      const yielding = sheets()
      document.querySelector<HTMLElement>(button)!.click()
      return yielding
    }, [kind === 'photo' ? 'button.attach' : 'button.emoji-button', caughtReturn] as const)
    if (caughtReturn) await cancelTouch()
    // Beyond the abandoned handover's deadline, and until the drawer rests.
    await p.waitForTimeout(1050)
    await settled()
    const after = await pickerState()
    save(`interrupt-${theme}-${kind}-${caughtReturn ? 'caught' : 'plain'}-keyboard`, { before, caught, yielding, after })
    if (caught) expect(caught.down).toBeLessThan(before.top!)
    expect.soft(yielding).toBe(1)
    expect(after).toEqual(before)
  })
}

for (const theme of THEMES) for (const kind of ['photo', 'emoji'] as const) {
  check(`${kind} recontact during half return: ${theme}`, async () => {
    await open(kind, theme)
    const rest = await capture(), y = Math.round(rest.top + 118)
    const move = await finger(y)
    const pulled = await move(-134)
    tip.rest(130) // let go at rest
    // The next contact finds the return 140 ms in, however late it comes; and no sooner than it did.
    const spring = await springAt(p, '.attach-sheet', 140)
    await lift()
    // Recontact partway through the 440 ms return and hold past its deadline
    // (as long as a long press, too: the case after this one).
    await spring()
    await p.waitForTimeout(140)
    const next = await finger(y)
    await p.waitForTimeout(360)
    const held = await capture(), first = await next(-38), reversed = await next(22)
    tip.rest(130) // let go at rest
    await lift()
    await settled()
    const after = await capture()
    save(`${theme}-${kind}-half`, { rest, pulled, held, first, reversed, after })
    expect(held.grid).toContain(kind === 'photo' ? 'attach-photos' : 'emoji-scroll')
    expect(rest.top - held.down).toBeGreaterThan(5)
    expect.soft(Math.abs(held.top - held.down)).toBeLessThanOrEqual(1)
    expect.soft(Math.abs(first.top - held.down + 38)).toBeLessThanOrEqual(1)
    expect.soft(Math.abs(reversed.top - held.down - 22)).toBeLessThanOrEqual(1)
    expect(after.top).toBe(rest.top)
  })

  check(`${kind} stopped on its way back and held as long as a hold: nothing opens, and it follows: ${theme}`, async () => {
    await open(kind, theme, false, true)
    const rest = await capture(), y = Math.round(rest.top + 118)
    const move = await finger(y)
    await move(-134)
    tip.rest(130) // let go at rest
    // The next contact finds the return 140 ms in, however late it comes; and no sooner than it did.
    const spring = await springAt(p, '.attach-sheet', 140)
    await lift()
    await spring()
    const next = await finger(y)
    await p.waitForTimeout(700)
    const opened = await p.locator('.lightbox, .sheet-layer').count(), held = await capture(), first = await next(-38)
    tip.rest(130) // let go at rest
    await lift()
    await settled()
    const after = await capture()
    save(`${theme}-${kind}-long`, { rest, held, opened, first, after })
    expect(rest.top - held.down).toBeGreaterThan(SLOP)
    expect.soft(opened, 'what a hold on it opens').toBe(0)
    expect.soft(Math.abs(first.top - held.down + 38)).toBeLessThanOrEqual(1)
    expect(after).toMatchObject({ top: rest.top, selected: 0 })
  })

  check(`${kind} recontact during full return: ${theme}`, async () => {
    await open(kind, theme)
    if (kind === 'photo') await p.locator('.attach-tile[aria-pressed]').first().tap()
    const rest = await full(), y = Math.round(rest.top + 250)
    const move = await finger(y), pulled = await move(138)
    tip.rest(130) // let go at rest
    // The next contact finds the return 140 ms in, however late it comes; and no sooner than it did.
    const spring = await springAt(p, '.attach-sheet', 140)
    await lift()
    await spring()
    await p.waitForTimeout(140)
    const next = await finger(y)
    await p.waitForTimeout(360)
    const held = await capture(), first = await next(36), reversed = await next(-18)
    tip.rest(130) // let go at rest
    await lift()
    await settled()
    const after = await capture()
    save(`${theme}-${kind}-full`, { rest, pulled, held, first, reversed, after })
    expect(held.grid).toContain(kind === 'photo' ? 'attach-photos' : 'emoji-scroll')
    expect(held.down - rest.top).toBeGreaterThan(5)
    expect.soft(Math.abs(held.top - held.down)).toBeLessThanOrEqual(1)
    expect.soft(Math.abs(first.top - held.down - 36)).toBeLessThanOrEqual(1)
    expect.soft(Math.abs(reversed.top - held.down + 18)).toBeLessThanOrEqual(1)
    expect.soft(after).toMatchObject({ top: rest.top, scroll: 0, selected: kind === 'photo' ? 1 : 0 })
    if (kind === 'photo') save(`${theme}-selected`, await sendPhoto())
  })

  check(`${kind} free settling and grid scroll handoff: ${theme}`, async () => {
    await open(kind, theme)
    const half = await capture(), rest = await full()
    await p.locator('.attach-photos,.emoji-scroll').evaluate(el => { el.scrollTop = 74 })
    await frame()
    const move = await finger(Math.round(rest.top + 250))
    await move(48)
    const crossed = await move(174)
    // It rests there until the browser's own scrolling has heard whose the finger is now: only then a list that still scrolls
    // by itself runs on as well when the finger turns back.
    await p.screenshot({ clip: { x: 0, y: 0, width: 8, height: 8 } })
    const reversed = await move(46)
    tip.rest(130) // let go at rest
    await lift()
    await settled()
    const after = await capture()
    save(`${theme}-${kind}-normal`, { half, rest, crossed, reversed, after })
    expect(crossed.top - rest.top).toBe(100)
    expect(reversed).toMatchObject({ top: rest.top, scroll: 28 })
    expect(after).toMatchObject({ top: rest.top, held: false })
  })

  check(`${kind} horizontal recontact resumes the original height: ${theme}`, async () => {
    await open(kind, theme)
    const rest = await capture(), y = Math.round(rest.top + 135)
    const move = await finger(y)
    await move(-130)
    tip.rest(130) // let go at rest
    // The next contact finds the return 140 ms in, however late it comes; and no sooner than it did.
    const spring = await springAt(p, '.attach-sheet', 140)
    await lift()
    await spring()
    await p.waitForTimeout(140)
    const next = await finger(y, 194)
    await next(2, -108)
    await lift()
    await settled()
    const after = await capture()
    save(`${theme}-${kind}-horizontal`, { rest, after })
    expect(after).toMatchObject({ top: rest.top, held: false, selected: 0 })
  })

  check(`${kind} stationary contact during keyboard exchange: ${theme}`, async () => {
    await open(kind, theme, true)
    const drawer = p.locator('.attach-sheet')
    expect(await drawer.evaluate(el => el.classList.contains('swap'))).toBe(true)
    await p.evaluate(() => { delete document.documentElement.dataset.keyboard })
    await p.waitForTimeout(120)
    const entering = await capture()
    const next = await finger(Math.round(entering.top + 114))
    await p.waitForTimeout(380)
    const held = await capture(), moved = await next(-50)
    tip.rest(130) // let go at rest
    await lift()
    await settled()
    const rest = await capture()
    await p.locator('.composer textarea').first().focus()
    await p.locator('.attach-sheet.yielding').waitFor({ state: 'attached' })
    await p.evaluate(() => { document.documentElement.dataset.keyboard = 'open' })
    await drawer.waitFor({ state: 'detached' })
    save(`${theme}-${kind}-keyboard`, { entering, held, moved, rest })
    expect(held.top).toBeCloseTo(rest.top, 0)
    expect(moved.top).toBeCloseTo(rest.top - 50, 0)
    expect(rest.held).toBe(false)
  })
}
