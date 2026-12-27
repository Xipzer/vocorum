// Journeys: the app driven as its heaviest user drives it, end to end, on his devices' sizes, with a
// hub as full as his. A power user on a phone (and an iPad in landscape with a trackpad): he resumes
// into the app many times a day, reads the Inbox first, opens a thread, reads, replies by voice or a
// swipe, changes a thread's model from a long press (never by typing /model), searches and jumps,
// and moves between servers. These files run each journey through, step by step, and check after
// every step what he would notice: his place kept, one send per send, no layer left behind, no error.
// Demo data only. The hub is filled as an import fills it (the hub's own mirror routes), not one
// message at a time.
//
// Each journeys-<device>.browser.test.ts runs in Chromium; journeys-<device>-webkit.browser.test.ts
// runs the same journeys in WebKit, the engine of the iPhone, iPad and Mac apps. A step that needs
// Chromium's raw touches (a held mic) says so in its name and is skipped in WebKit.
// JOURNEY_REPORT=<file> appends one JSON line per journey: its steps, how long each took, what failed.
// JOURNEY_SHOTS=<dir> keeps a picture of the screen at a step that failed.

import fs from 'node:fs'
import type { CDPSession, Locator, Page } from 'playwright-core'
import { expect } from 'vitest'
import { appKeyboard, behaviour, engine, safeArea, startFold, type Fold } from './fold-kit.ts'
import { kimakiModel, type ModelCall } from './kimaki-model-bot.ts'

export { behaviour, engine }

// His devices in points, as the app's web view sees them (measured on his devices): an iPhone of the
// largest size, always portrait, and a 13-inch iPad, mostly landscape with a hardware keyboard.
export const IPHONE = { width: 440, height: 956 }
export const IPHONE_SAFE = { top: 62, bottom: 34 }
export const IPAD_LANDSCAPE = { width: 1376, height: 1032 }
export const IPAD_PORTRAIT = { width: 1032, height: 1376 }
export const IPAD_SAFE = { top: 24, bottom: 20 }
// The iPhone's software keyboard with its predictive bar; the iPad's in landscape.
export const IPHONE_KEYBOARD = 348
export const IPAD_KEYBOARD = 440

// A hub the size of his: a handful of servers, about eighty channels, about a thousand threads (one
// channel holding two hundred of them, a few hundred not archived, a hundred or so active today) and
// chats of thousands of messages. Big enough that a list that draws every row, or a chat that loads
// its whole history, shows.
export const VOLUME = { servers: 4, channelsPerServer: 8, threadsPerProject: [206, 140, 120, 110, 100, 95, 90, 80, 70, 50], openPerProject: 38, recentPerProject: 11, longChat: 2500, mentions: 12 }

const EPOCH = 1420070400000n
let seq = 0n
/** A snowflake for `ms`: ids in a chat sort by time, as Discord's do. */
export const snowflakeAt = (ms: number) => (((BigInt(Math.floor(ms)) - EPOCH) << 22n) | (seq++ & 0x3fffffn)).toString()

const WORDS = ['plan', 'build', 'check', 'merge', 'deploy', 'notes', 'review', 'tidy', 'sync', 'trace', 'parity', 'drawer', 'sheet', 'voice', 'rail', 'inbox', 'search', 'queue', 'cache', 'index']
const phrase = (i: number, n = 3) => Array.from({ length: n }, (_, k) => WORDS[(i * 7 + k * 3) % WORDS.length]).join(' ')
/** A body like an agent's: a line, sometimes a list or a code block, so rows are not all one height. */
const body = (i: number) => i % 9 === 0
  ? `Step ${i}: ${phrase(i, 5)}.\n\`\`\`ts\nconst step${i} = await run('${phrase(i, 2)}')\n\`\`\``
  : i % 4 === 0 ? `Step ${i}: ${phrase(i, 4)}.\n- ${phrase(i + 1)}\n- ${phrase(i + 2)}\n- ${phrase(i + 3)}` : `Step ${i}: ${phrase(i, 6)}.`

export type Filled = {
  servers: Array<{ id: string; name: string; channels: string[] }>
  projects: Array<{ id: string; name: string }>
  threads: string[]
  recent: string[]
  longChat: string
  longChatIds: string[]
  /** A message far back in the long chat, with a word nothing else has: what a search jumps to. */
  needle: { id: string; word: string }
  mentionThreads: string[]
}

/** Fills the hub through its import routes, as his was filled: servers, project channels with their
 *  threads (a few active today, the rest older), one long chat, and mentions of him for the Inbox. */
export async function fill(f: Fold, v = VOLUME): Promise<Filled> {
  const token = fs.readFileSync(f.hub.options.paths.adminToken, 'utf8').trim()
  const post = async (route: string, json: unknown) => {
    const r = await fetch(`${f.hub.localUrl}/admin/mirror/${route}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(json) })
    if (!r.ok) throw new Error(`mirror ${route}: ${r.status} ${await r.text()}`)
    return r.json()
  }
  const now = Date.now()
  const guild = f.hub.options.config.guildId
  const bot = f.demo.bot.user!.id
  const author = { id: f.demo.bot.user!.id, username: f.demo.bot.user!.username, bot: true }

  const servers: Filled['servers'] = []
  for (let s = 0; s < v.servers; s++) {
    const id = snowflakeAt(now - 400 * 86_400_000 + s)
    const name = `Server ${String.fromCharCode(65 + s)}`
    await post('guild', { id, name })
    const channels = Array.from({ length: v.channelsPerServer }, (_, c) => ({ id: snowflakeAt(now - 300 * 86_400_000 + s * 100 + c), guild_id: id, type: 0, name: `${phrase(s + c, 1)}-${c}`, position: c }))
    await post('channels', channels)
    servers.push({ id, name, channels: channels.map((c) => c.id) })
  }

  // His main server: project channels under machine categories, each with its session threads.
  const category = { id: snowflakeAt(now - 200 * 86_400_000), guild_id: guild, type: 4, name: 'workbench', position: 10 }
  const projects = v.threadsPerProject.map((_, i) => ({ id: snowflakeAt(now - 199 * 86_400_000 + i), guild_id: guild, type: 0, name: `project-${phrase(i, 1)}-${i}`, parent_id: category.id, position: i }))
  await post('channels', [category, ...projects])
  const threads: string[] = [], recent: string[] = []
  const rows: unknown[] = [], firsts: unknown[] = []
  projects.forEach((p, pi) => {
    for (let t = 0; t < v.threadsPerProject[pi]!; t++) {
      const fresh = t < v.recentPerProject
      // Today's threads in the last few hours; the rest spread back over two months, the first few
      // dozen of them still open (not archived).
      const at = fresh ? now - (pi * v.recentPerProject + t + 1) * 9 * 60_000 : now - (2 + ((t * 13 + pi) % 60)) * 86_400_000
      const id = snowflakeAt(at)
      rows.push({ id, guild_id: guild, parent_id: p.id, type: 11, name: `${phrase(pi * 31 + t, 3)} ${t}`, owner_id: bot, last_message_id: id,
        thread_metadata: { archived: t >= v.openPerProject, auto_archive_duration: 1440, archive_timestamp: new Date(at).toISOString() } })
      firsts.push({ id, channel_id: id, author, content: body(t), timestamp: new Date(at).toISOString() })
      threads.push(id)
      if (fresh) recent.push(id)
    }
  })
  for (let i = 0; i < rows.length; i += 400) await post('channels', rows.slice(i, i + 400))
  for (let i = 0; i < firsts.length; i += 400) await post('messages', firsts.slice(i, i + 400))

  // One long chat, today's, at the top of its project: what he reads, scrolls and searches.
  const longChat = recent[0]!
  const start = now - 6 * 3_600_000
  const longChatIds: string[] = []
  const chat: Array<{ id: string; channel_id: string; author: typeof author; content: string; timestamp: string }> = []
  for (let i = 1; i <= v.longChat; i++) {
    const at = start + (i * 6 * 3_600_000) / (v.longChat + 10)
    const id = snowflakeAt(at)
    longChatIds.push(id)
    chat.push({ id, channel_id: longChat, author, content: body(i), timestamp: new Date(at).toISOString() })
  }
  const needleAt = Math.floor(v.longChat * 0.12)
  const needle = { id: longChatIds[needleAt]!, word: 'quokkaline' }
  chat[needleAt]!.content = `Step ${needleAt + 1}: the ${needle.word} figures are in.`
  for (let i = 0; i < chat.length; i += 400) await post('messages', chat.slice(i, i + 400))

  // Mentions of him, through the bot as an agent sends them: they reach the Inbox as his do.
  const mentionThreads = recent.slice(1, 1 + Math.min(v.mentions, recent.length - 1))
  for (const [i, id] of mentionThreads.entries()) {
    const channel = await f.demo.bot.channels.fetch(id).catch(() => null)
    if (channel && 'send' in channel) await (channel as unknown as { send(c: string): Promise<unknown> }).send(`<@${f.owner}> ${phrase(i, 4)}: ready for you.`)
  }
  await f.hub.search.flush()
  await f.hub.events.flush()
  return { servers, projects: projects.map((p) => ({ id: p.id, name: p.name })), threads, recent, longChat, longChatIds, needle, mentionThreads }
}

export type Journeys = { f: Fold; filled: Filled; modelCalls: ModelCall[] }
export async function startJourneys(): Promise<Journeys> {
  const t0 = performance.now()
  const f = await startFold()
  const modelCalls = await kimakiModel(f.demo)
  const filled = await fill(f)
  const file = process.env['JOURNEY_REPORT']
  if (file) fs.appendFileSync(file, `${JSON.stringify({ name: 'start and fill', engine, at: new Date().toISOString(), ms: Math.round(performance.now() - t0) })}\n`)
  return { f, filled, modelCalls }
}

export type Device = 'iphone' | 'ipad' | 'ipad-portrait'
const SIZES = { iphone: IPHONE, ipad: IPAD_LANDSCAPE, 'ipad-portrait': IPAD_PORTRAIT }

/** A window of the iPhone or iPad app (keyboard over the page, safe areas, haptics heard), its
 *  page errors collected, and a hand that works the same in both engines. */
export async function asApp(f: Fold, device: Device, { theme = 'dark' }: { theme?: string } = {}) {
  const size = SIZES[device]
  const p = await f.page(size, { theme }, { ios: true, touch: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await p.addInitScript(() => {
    const w = window as unknown as { __buzz: unknown[] }
    w.__buzz = []
    const touched: unknown[] = (window as unknown as { __touched: unknown[] }).__touched = []
    for (const type of ['touchstart', 'touchend', 'touchcancel', 'pointercancel', 'click', 'hashchange']) addEventListener(type, (e) => {
      const el = e.target instanceof Element ? e.target : null
      touched.push([Math.round(performance.now()), type, el ? el.closest('[data-nav]')?.getAttribute('data-nav') ?? `${el.tagName} ${el.getAttribute('class')}` : location.hash])
    }, { capture: true, passive: true })
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: (pattern: unknown) => { w.__buzz.push(pattern); return true } })
  })
  const errors: string[] = []
  p.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  if (engine === 'chromium') await safeArea(p, device === 'iphone' ? IPHONE_SAFE : IPAD_SAFE)
  return { p, errors, hand: hand(p), device }
}

/** One finger, the same in Chromium and WebKit: the page's own touch and pointer events, as iOS
 *  sends them (WebKit's touches made the old way, as lists). */
export function hand(p: Page) {
  const fire = (target: Locator, steps: Array<{ x?: number; y?: number; hold?: number }>, { from = 0.5, lift = true }: { from?: number; lift?: boolean } = {}) =>
    target.evaluate(async (el, { steps, from, lift }) => {
      const b = el.getBoundingClientRect()
      const x0 = b.left + b.width * from, y0 = b.top + Math.min(b.height / 2, 24)
      const target = document.elementFromPoint(x0, y0) ?? el
      const doc = document as unknown as { createTouch?: (...a: unknown[]) => Touch; createTouchList?: (...t: Touch[]) => TouchList }
      const old = (() => { try { new Touch({ identifier: 1, target, clientX: 0, clientY: 0 }); return false } catch { return true } })()
      const touch = (x: number, y: number) => old ? doc.createTouch!(window, target, 1, x, y, x, y) : new Touch({ identifier: 1, target, clientX: x, clientY: y })
      const list = (t: Touch[]) => (old ? doc.createTouchList!(...t) : t) as unknown as Touch[]
      const send = (type: string, t: Touch[], c: Touch[]) => target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: list(t), targetTouches: list(t), changedTouches: list(c) }))
      const point = (type: string, x: number, y: number) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 51, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1 }))
      let x = x0, y = y0
      point('pointerdown', x, y)
      send('touchstart', [touch(x, y)], [touch(x, y)])
      for (const s of steps) {
        if (s.hold) await new Promise((r) => setTimeout(r, s.hold))
        if (s.x === undefined && s.y === undefined) continue
        x = x0 + (s.x ?? 0); y = y0 + (s.y ?? 0)
        await new Promise((r) => setTimeout(r, 16))
        point('pointermove', x, y)
        send('touchmove', [touch(x, y)], [touch(x, y)])
      }
      const end = () => { point('pointerup', x, y); send('touchend', [], [touch(x, y)]); target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y })) }
      const endNoClick = () => { point('pointerup', x, y); send('touchend', [], [touch(x, y)]) }
      if (!lift) { (window as unknown as { __lift?: () => void }).__lift = endNoClick; return }
      if (steps.length) endNoClick()
      else end()
    }, { steps, from, lift })
  return {
    /** A tap where the target is drawn. Playwright's own tap (both engines), which iOS's is closest to. It brings the target
     *  into view, and takes the new one where a page still on its way draws it again. */
    tap: async (target: Locator) => { await target.first().tap() },
    /** A tap, and whether a click reached the target (a touch that ends with no click at all). */
    tapHeard: async (target: Locator) => {
      await target.first().scrollIntoViewIfNeeded()
      const heard = target.first().evaluate((el) => new Promise<boolean>((res) => {
        const on = () => res(true)
        el.addEventListener('click', on, { capture: true, once: true })
        setTimeout(() => { el.removeEventListener('click', on, { capture: true }); res(false) }, 600)
      }))
      await target.first().tap()
      return heard
    },
    /** A finger held still until `opened` shows, then lifted: a long press. */
    hold: async (target: Locator, opened: Locator) => {
      await target.first().scrollIntoViewIfNeeded()
      await fire(target.first(), [{ hold: 0 }], { lift: false })
      await opened.first().waitFor({ timeout: 5000 })
      await p.waitForTimeout(80)
      await p.evaluate(() => { const w = window as unknown as { __lift?: () => void }; w.__lift?.(); delete w.__lift })
    },
    /** A finger drawn across a row: `dx` to the right (negative: right to left), from `from` of its width. */
    swipe: async (target: Locator, dx: number, { dy = 0, from = 0.9, steps = 12 }: { dy?: number; from?: number; steps?: number } = {}) =>
      fire(target.first(), Array.from({ length: steps }, (_, i) => ({ x: (dx * (i + 1)) / steps, y: (dy * (i + 1)) / steps })), { from }),
    /** A flick as his are (median 101 px in 79 ms, starting about 0.6 of the way across): sent from
     *  inside the page with its own times, so a loaded machine cannot stretch it into a slow drag. */
    flick: (at: { x: number; y: number }, dx: number, dy = 0, ms = 80) => p.evaluate(async ({ at, dx, dy, ms }) => {
      const target = document.elementFromPoint(at.x, at.y)!
      const doc = document as unknown as { createTouch?: (...a: unknown[]) => Touch; createTouchList?: (...t: Touch[]) => TouchList }
      const old = (() => { try { new Touch({ identifier: 1, target, clientX: 0, clientY: 0 }); return false } catch { return true } })()
      const touch = (x: number, y: number) => old ? doc.createTouch!(window, target, 1, x, y, x, y) : new Touch({ identifier: 1, target, clientX: x, clientY: y })
      const list = (t: Touch[]) => (old ? doc.createTouchList!(...t) : t) as unknown as Touch[]
      let t = performance.now()
      const real = Date.now
      let now = real()
      Date.now = () => now
      const send = (type: string, x: number, y: number) => {
        const one = touch(x, y), down = type === 'touchend' ? [] : [one]
        const pe = new PointerEvent(type === 'touchstart' ? 'pointerdown' : type === 'touchend' ? 'pointerup' : 'pointermove', { bubbles: true, cancelable: true, composed: true, pointerId: 52, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y })
        Object.defineProperty(pe, 'timeStamp', { value: t })
        target.dispatchEvent(pe)
        const e = new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: list(down), targetTouches: list(down), changedTouches: list([one]) })
        Object.defineProperty(e, 'timeStamp', { value: t })
        target.dispatchEvent(e)
      }
      try {
        send('touchstart', at.x, at.y)
        const steps = 5
        for (let i = 1; i <= steps; i++) { t += ms / steps; now += ms / steps; send('touchmove', at.x + (dx * i) / steps, at.y + (dy * i) / steps) }
        t += 8; now += 8
        send('touchend', at.x + dx, at.y + dy)
      } finally { Date.now = real }
    }, { at, dx, dy, ms }),
  }
}
export type Hand = ReturnType<typeof hand>

/** The app sent to the back (Home, a call, the app switcher) and brought to the front again after
 *  `ms`, as iOS tells a web view: hidden, then visible, with the app's own resumed event. */
export async function background(p: Page, ms = 1500) {
  await p.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pagehide'))
  })
  await p.waitForTimeout(ms)
  await p.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('vocorum:resumed'))
  })
}

/** The keyboard as the app moves it (its height on screen; 0: down). */
export const keyboard = (p: Page, height: number) => appKeyboard(p, height)

/** A slow network as a phone has on the move: every request to the hub held `ms` first. */
export async function slowNetwork(p: Page, ms: number) {
  await p.route((url) => url.pathname.startsWith('/client/'), async (route) => { await new Promise((r) => setTimeout(r, ms)); await route.fallback() })
}

/** What must hold between steps: no error on the page, at most one sheet, none stuck leaving, the
 *  message box (where a chat is open) present, nothing left inert or passing touches through. */
export async function sane(p: Page, errors: string[], what: string, { chat = false }: { chat?: boolean } = {}) {
  await p.waitForTimeout(400)
  const s = await p.evaluate(() => ({
    layers: document.querySelectorAll('.sheet-layer').length,
    leaving: document.querySelectorAll('.sheet-layer .sheet.leaving, .sheet-layer.leaving').length,
    box: Boolean(document.querySelector('.composer textarea')),
    inert: [...document.querySelectorAll('[inert], #root[aria-hidden]')].filter((el) => !el.closest('.sheet-layer') && el.getBoundingClientRect().width > 0 && !el.matches('.rail, .sidebar, .chat, .page, .members-panel')).length,
    stuckNav: document.documentElement.hasAttribute('data-nav-pop'),
  }))
  expect.soft(errors, `${what}: errors on the page`).toEqual([])
  expect.soft(s.layers, `${what}: sheets left open`).toBeLessThanOrEqual(1)
  expect.soft(s.leaving, `${what}: a sheet stuck leaving`).toBe(0)
  if (chat) expect.soft(s.box, `${what}: the message box is there`).toBe(true)
  expect.soft(s.stuckNav, `${what}: a pop left the page passing touches through`).toBe(false)
  errors.length = 0
  return s
}

/** What the page showed as a step failed, and the last touches it had: a round keeps no picture, and most such a step is red by chance. */
const stood = (page: Page) => Promise.race([page.evaluate(() => {
  const q = (css: string) => document.querySelector(css), cut = (el: Element | null) => el?.outerHTML.slice(0, 160)
  return `on the page: ${JSON.stringify({ hash: location.hash, list: Boolean(q('.sidebar.open')), server: q('.sidebar .side-title-pill')?.textContent, chat: q('.chat-header .chat-title')?.textContent, messages: document.querySelectorAll('.chat-history .message').length, start: cut(q('.chat .channel-start')), history: cut(q('.chat-history')), box: Boolean(q('.composer textarea')), layers: document.querySelectorAll('.sheet-layer').length, nav: document.documentElement.getAttributeNames(), touched: (window as unknown as { __touched?: unknown[] }).__touched?.slice(-14) })}`
}).catch((e: Error) => `the page does not answer: ${e.message}`), new Promise<string>((go) => setTimeout(go, 5000, 'the page does not answer'))])

/** One journey's steps, timed, for JOURNEY_REPORT. A step that throws ends the journey and is reported with it. */
export function journey(name: string, device: string, page?: Page) {
  const steps: Array<{ step: string; ms: number; ok: boolean; error?: string }> = []
  const notes: Record<string, unknown> = {}
  const report = () => {
    const file = process.env['JOURNEY_REPORT']
    if (file) fs.appendFileSync(file, `${JSON.stringify({ name, device, engine, at: new Date().toISOString(), steps, ...(Object.keys(notes).length ? { notes } : {}) })}\n`)
  }
  return {
    async step<T>(what: string, run: () => Promise<T>): Promise<T> {
      const t0 = performance.now()
      try {
        const out = await run()
        steps.push({ step: what, ms: Math.round(performance.now() - t0), ok: true })
        return out
      } catch (e) {
        steps.push({ step: what, ms: Math.round(performance.now() - t0), ok: false, error: String((e as Error).message ?? e).split('\n')[0] })
        const shots = process.env['JOURNEY_SHOTS']
        if (shots && page) {
          fs.mkdirSync(shots, { recursive: true })
          await page.screenshot({ path: `${shots}/${engine}-${device}-${name}-${what}.png`.replace(/[^\w./-]+/g, '-') }).catch(() => {})
        }
        throw new Error(`${name} on ${device}, at "${what}": ${(e as Error).message}\n${page ? await stood(page) : ''}`)
      }
    },
    /** Something seen on the way, kept in the report beside the steps. */
    note: (key: string, value: unknown) => { notes[key] = value },
    report,
  }
}

/** Where a scrolled list stands: its first row on screen, so a test can say his place was kept. */
export const firstShown = (p: Page, list: string, rows: string) => p.evaluate(({ list, rows }) => {
  const l = document.querySelector(list)
  if (!l) return null
  const top = l.getBoundingClientRect().top
  const row = [...l.querySelectorAll<HTMLElement>(rows)].find((r) => r.getBoundingClientRect().bottom > top + 1)
  return row ? (row.dataset['nav'] ?? row.id ?? null) : null
}, { list, rows })

/** The CDP session for raw touches, Chromium only (a held mic needs a real touch sequence). */
export const rawTouch = async (p: Page): Promise<CDPSession | null> => (engine === 'chromium' ? p.context().newCDPSession(p) : null)
