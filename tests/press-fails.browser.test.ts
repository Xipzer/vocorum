// When something fails: every surface (tests/scenes-kit.ts) is opened with a hub that is well, and then each of its buttons
// is pressed once while the hub refuses. What it is to come to: words for him, in the right place, nothing of his lost,
// nothing that turns for good, and a way on.
// Every surface takes hours, so a plain run walks one press of each kind. SCENES=. walks them all; SCENES=, SIZES=, WAYS=, PRESS= (with VIA=, what leads to it) are regexes;
// FAILS_OUT=<dir> writes what was seen at every press there, with a picture of each.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { CDPSession, Page, Route, WebSocketRoute } from 'playwright-core'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { engine, ready, type Fold } from './fold-kit.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'
import { inTurn } from './helpers.ts'
import { foldsWithScenes, HELD_BACK, NOW, SCENES, SIZES, type Scene, type Seed, type Size } from './scenes-kit.ts'

// One of each kind, two of the surfaces in a round before a release: a reaction, what a menu does, a form, what stands on a message, a message, and two panels.
const PLAIN = { SCENES: `^(${inTurn(['message-menu', 'create-channel', 'chat-approvals', 'chat-top', 'inbox'], 2).join('|')})$`, PRESS: /React 👍|item Bookmark Message|Create Channel$|Accept$|Send$|Pinned Messages|Mark all read/, WAYS: '^(broke|silent)$' }
// At night (max/scripts/nightly-full.sh gives a file 45 minutes) as many surfaces as there is time for, and the next night on from there.
const night = Number(process.env['VOCORUM_TEST_MOST'] ?? 0) >= 40 && !process.env['SCENES'], day = Math.floor(Date.now() / 86_400_000)
const all = night || Boolean(process.env['SCENES']), filter = (name: string, plain: string) => new RegExp(process.env[name] ?? (all ? '.' : plain))
const onlyScenes = filter('SCENES', PLAIN.SCENES), onlySizes = new RegExp(process.env['SIZES'] ?? (night ? '^(desktop|phone-390|tablet)$' : '^(desktop|phone-390)$')), onlyWays = filter('WAYS', PLAIN.WAYS)
const onlyPresses = filter('PRESS', PLAIN.PRESS.source), via = new RegExp(process.env['VIA'] ?? (all && !process.env['PRESS'] ? '.' : '^$'))
const out = process.env['FAILS_OUT'], DEPTH = Number(process.env['DEPTH'] ?? 3)

// What a hub that broke says of itself: none of it is ever his to read.
const RAW = "ENOENT: no such file or directory, open '/srv/vocorum/hub.db' at Object.openSync (node:fs:573:18)"
const answers = (status: number, json: object) => (r: Route) => r.fulfill({ status, json })
const WAYS: Record<string, (r: Route) => Promise<unknown> | void> = {
  broke: answers(500, { error: RAW }),
  denied: answers(403, { message: 'Missing Permissions', code: 50013 }),
  gone: answers(404, { message: 'Unknown Message', code: 10008 }),
  line: (r) => r.abort('internetdisconnected'),
  silent: () => {},
}
type Way = keyof typeof WAYS
const ways = Object.keys(WAYS).filter((w) => onlyWays.test(w))

let fold: { f: Fold; s: Seed } | undefined
beforeAll(async () => { if (ready) fold = (await foldsWithScenes(1))[0] }, 600_000)
afterAll(async () => { await fold?.f.stop(); vi.useRealTimers() })

// These end the window, or ask for what a test has none of.
const LEFT = /^rail |reload|refresh the app|upload|choose a file|attach/i
// Asked by the page for itself, whatever he presses.
const OWN = /\/client\/(read|typing|presence|overview|state|events|log|logs|load-record|tips|drafts?|jobs|loads|telemetry$)\b|\/seen$|\/auth\/status|\.(png|jpg|svg|webp|js|css|woff2)$/

// What he is told, whenever it stood there, however briefly; and long waits, passed thirty times as fast.
const EYE = `(() => {
  const w = window
  w.heard = []
  // Put in as it is asked for: the test's own clock has put its timers in place by then.
  w.hurry = () => { const later = w.setTimeout.bind(w); w.setTimeout = (f, ms, ...rest) => later(f, (ms >= 9000 || ms === 5000) && ms < 3600000 ? ms / 30 : ms, ...rest) }
  const SAYS = '.error-pill, .error-note, .not-loaded, [role=alert], [role=status], .notice, .toast, .offline-notice, .composer-error, .send-waiting'
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 3 && r.height > 3 }
  const look = () => {
    if (!w.heardFrom) return
    for (const el of document.querySelectorAll(SAYS)) {
      const words = (el.querySelector('[data-words]')?.getAttribute('data-words') ?? el.textContent ?? '').trim().replace(/\\s+/g, ' ')
      if (!words) continue
      const kind = el.matches('.error-pill') ? 'pill' : el.matches('.error-note') ? 'note' : el.className || el.getAttribute('role')
      const key = kind + ': ' + words
      if (w.heardFrom.has(key)) continue
      w.heardFrom.add(key)
      w.heard.push({ kind: String(kind), words, seen: shown(el), title: el.getAttribute('title') || undefined, retry: Boolean(el.querySelector('[aria-label=Retry]')) || /\\bRetry\\b|Try again/.test(el.textContent), chat: Boolean(el.closest('.messages, .chat-history, .composer')) })
    }
  }
  w.listen = () => { w.heard = []; w.heardFrom = null; w.heardFrom = new Set(); look(); w.heard = [] }
  new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-words', 'class', 'role'] })
})()`

type Heard = { kind: string; words: string; seen: boolean; title?: string; retry: boolean; chat: boolean }
type Looks = { fields: string[]; states: string[]; lines: string[]; dialogs: number; hash: string; waits: string[]; off: string[] }
type Seen = { shot: string; size: string; scene: string; way: Way; steps: string[]; key: string; asks: string[]; heard: Heard[]; before: Looks; after: Looks; still: boolean; jumps: string[] }
const seen: Seen[] = [], missed: string[] = []

const looks = (p: Page): Promise<Looks> => p.evaluate(() => {
  const on = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(el).visibility !== 'hidden' }
  const name = (el: Element) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 50)
  const all = <T extends Element>(s: string) => [...document.querySelectorAll<T>(s)].filter(on)
  const lines: string[] = [], walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let t = walk.nextNode(); t; t = walk.nextNode()) {
    const words = t.textContent!.trim(), el = t.parentElement!
    if (words && !el.closest('script, style, .visually-hidden') && on(el)) lines.push(words.slice(0, 120))
  }
  return {
    fields: all<HTMLInputElement>('input:not([type=checkbox]):not([type=radio]):not([type=file]), textarea, [contenteditable=true], [contenteditable=plaintext-only]').map((el) => (el.value ?? el.textContent ?? '').slice(0, 80)).filter(Boolean),
    states: all<HTMLInputElement>('[aria-checked], [aria-pressed], [aria-selected], input[type=checkbox], input[type=radio], select').map((el) => `${name(el) || el.name || el.id}: ${el.getAttribute('aria-checked') ?? el.getAttribute('aria-pressed') ?? el.getAttribute('aria-selected') ?? (el.localName === 'select' ? el.value : el.checked)}`),
    lines,
    dialogs: document.querySelectorAll('[role=dialog], .sheet-layer, .side-panel, .overlay').length,
    hash: location.hash,
    waits: all('.send-mark:not([data-done]):not([data-failed]), .wait-ring, .spinner, [aria-busy=true]').map((el) => `${el.className?.toString?.() ?? ''} in ${name(el.closest('button, section, [role=dialog]') ?? el)}`),
    off: all<HTMLButtonElement>('button:disabled, [aria-disabled=true]').map(name),
  }
})

async function opened(scene: Scene, size: Size) {
  const { f, s } = fold!
  const p = await f.page({ width: size.width, height: size.height }, scene.storage ?? {}, { touch: size.touch, windows: Boolean(scene.windows), motion: true })
  p.setDefaultTimeout(15_000)
  await p.addInitScript(EYE)
  const lines = new Set<WebSocketRoute>()
  let way: Way | null = null, asks: string[] = [], reads = true
  await p.routeWebSocket(/\/client\/events/, (ws) => { if (way === 'line') return void ws.close(); lines.add(ws); ws.connectToServer() })
  const cdp = engine === 'chromium' ? await p.context().newCDPSession(p) : { send: async () => ({}) } as unknown as CDPSession
  if (size.insets) await cdp.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { ...size.insets, topMax: size.insets.top, bottomMax: size.insets.bottom } } as never)
  await p.clock.setFixedTime(NOW)
  if (scene.signedOut) await p.context().clearCookies()
  for (const held of HELD_BACK) await p.route(held, (r) => (r.request().method() === 'GET' ? r.fallback() : r.fulfill({ status: 204 })))
  await p.route(() => true, (r) => (r.request().method() === 'DELETE' ? r.fulfill({ status: 204 }) : r.fallback()))
  try {
    await scene.run({ p, cdp, f, s, size, phone: size.kind === 'phone', touch: size.touch })
  } catch (e) {
    await p.context().close()
    throw e
  }
  // The scene's own answers come before the hub's, and the refusal before both.
  await p.route(/\/(client|app|workspace|api)\//, async (r) => {
    const at = new URL(r.request().url()).pathname, method = r.request().method(), write = !['GET', 'HEAD'].includes(method)
    if (!way) return r.fallback()
    if (OWN.test(at)) return way === 'line' || way === 'silent' ? WAYS[way]!(r) : r.fallback()
    asks.push(`${method} ${at.replace(/\d{15,}/g, '#').replace(/(reactions\/).*/, '$1x')}`)
    if (!write && !reads) return r.fallback()
    await WAYS[way]!(r)
  })
  return { p, asks: () => asks, refuse: async (by: Way | null, andReads: boolean) => {
    asks = []; way = by; reads = andReads
    await p.evaluate((fast) => { const w = window as unknown as { listen: () => void; hurry: () => void }; if (fast) w.hurry(); w.listen() }, by === 'line' || by === 'silent')
    if (by === 'line') for (const ws of lines) await ws.close().catch(() => {})
  } }
}
type Opened = Awaited<ReturnType<typeof opened>>

// What can be pressed and is not covered, each with a name that is the same wherever it stands.
const buttons = (p: Page) => p.evaluate(() => {
  const all = [...document.querySelectorAll<HTMLElement>('button, summary, [role=button], [role=tab], [role=switch], [role=menuitem], [role=radio], [role=checkbox], [role=option], .sheet-item')]
  const count = new Map<string, number>()
  return all.flatMap((el, at) => {
    const r = el.getBoundingClientRect()
    if (r.width < 4 || r.height < 4 || (el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') return []
    const under = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    if (!under || !el.contains(under)) return []
    const box = el.closest('[role=dialog], .side-panel, .sheet, .sidebar, .rail, .chat-header, .composer, .message, .channel-panel, .user-panel')
    const kind = `${box ? box.classList[0] ?? box.getAttribute('role') : ''} ${el.localName}.${[...el.classList].filter((c) => !/\d/.test(c)).slice(0, 2).join('.')}`
    const n = (count.get(kind) ?? 0) + 1
    count.set(kind, n)
    // Of a long list of the same the first few say it all.
    if (n > (el.matches('.emoji-cell, .channel, .switcher-item, .slash-item') ? 2 : el.closest('.sheet, [role=menu]') ? 25 : 6)) return []
    el.dataset['failAt'] = String(at)
    return [{ at, key: `${kind} ${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').replace(/\d+/g, '0').slice(0, 40)}` }]
  })
})
const quiet = async (p: Page, ms = 350) => { await p.waitForTimeout(ms); for (let i = 0; i < 20 && await p.evaluate(() => document.getAnimations().some((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)); i++) await p.waitForTimeout(100) }

const FILL = '(his words)'
/** Every empty field of the topmost surface gets words, one after the other: what needs them can be pressed then. */
async function fill(p: Page) {
  const at = await p.evaluate(() => {
    const top = [...document.querySelectorAll('[role=dialog], .sheet')].at(-1) ?? document.body
    return [...top.querySelectorAll<HTMLInputElement>('input, textarea, [contenteditable=true], [contenteditable=plaintext-only]')].flatMap((el, i) => {
      const r = el.getBoundingClientRect()
      if (r.width < 4 || r.height < 4 || el.disabled || el.readOnly || ['checkbox', 'radio', 'file', 'range', 'color'].includes(el.type) || (el.value ?? el.textContent)) return []
      el.dataset['fillAt'] = String(i)
      return [{ i, type: el.type ?? '', mode: el.inputMode }]
    })
  })
  for (const { i, type, mode } of at) await p.locator(`[data-fill-at="${i}"]`).first().fill(type === 'number' || mode === 'numeric' ? '12' : type === 'date' ? '2026-12-12' : type === 'time' ? '12:00' : type === 'url' ? 'https://example.com/a' : 'harbour words', { timeout: 2000 }).catch(() => {})
  if (at.length) await quiet(p)
  return at.length
}
async function tap(p: Page, size: Size, at: number) {
  const point = await p.locator(`[data-fail-at="${at}"]`).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } }, undefined, { timeout: 3000 })
  await (size.touch ? p.touchscreen.tap(point.x, point.y) : p.mouse.click(point.x, point.y))
}
/** The surface again, and the presses that led on from it. */
async function reached(scene: Scene, size: Size, steps: string[]): Promise<Opened> {
  const o = await opened(scene, size)
  try {
    // In a chat's first second what changes takes its size at once (OPENING_MS in Chat.tsx): a fast computer pressed within it.
    await quiet(o.p, 1100)
    for (const step of steps) {
      if (step === FILL) { await fill(o.p); continue }
      const b = (await buttons(o.p)).find((x) => x.key === step)
      if (!b) throw new Error(`"${step}" is not there again`)
      await tap(o.p, size, b.at)
      await quiet(o.p, 1100)
    }
    return o
  } catch (e) {
    await o.p.context().close()
    throw e
  }
}

const shot = async (p: Page, name: string) => { if (out) await p.screenshot({ path: path.join(out, 'shots', `${name}.jpg`), type: 'jpeg', quality: 60 }).catch(() => {}) }
const nameOf = (size: Size, scene: Scene, n: number, way: Way) => `${size.id}-${scene.name}-${String(n).padStart(3, '0')}-${way}`

/** One press while the hub refuses: what was asked of it, what he was told, and what stands there after. */
async function refused(o: Opened, size: Size, scene: Scene, steps: string[], b: { at: number; key: string }, way: Way, reads: boolean, n: number): Promise<Seen> {
  const { p } = o, before = await looks(p)
  await o.refuse(way, reads)
  await watchLeaps(p)
  await tap(p, size, b.at)
  await p.waitForTimeout(way === 'line' ? 1800 : 900)
  if (o.asks().length && out) await shot(p, `${nameOf(size, scene, n, way)}-a`)
  // The longest wait of the app is a minute.
  if (o.asks().length) await p.waitForTimeout(way === 'silent' ? 6500 : way === 'line' ? 4500 : 700)
  const after = await looks(p)
  const heard = await p.evaluate(() => (window as unknown as { heard: Heard[] }).heard), jumps = (await leaps(p)).found.map((l) => `${l.what} at ${l.at} ms by ${l.x}, ${l.y}`)
  if (o.asks().length) await shot(p, `${nameOf(size, scene, n, way)}-b`)
  return { shot: nameOf(size, scene, n, way), size: size.id, scene: scene.name, way, steps, key: b.key, asks: [...o.asks()], heard, before, after, still: before.dialogs === after.dialogs && before.hash === after.hash, jumps }
}

const save = (size: Size) => { if (out) fs.writeFileSync(path.join(out, `${size.id}-${process.env['PART'] ?? 'all'}.json`), JSON.stringify({ pressed: [...pressed], missed, seen }, null, 1)) }
const pressed = new Set<string>()
/** Several runs beside each other share the walk: what one has taken, the others leave. */
const claim = (what: string) => path.join(out!, 'claims', createHash('sha1').update(what).digest('hex'))
const known = (what: string) => pressed.has(what) || Boolean(out && fs.existsSync(claim(what)))
function taken(what: string) {
  if (pressed.has(what)) return true
  pressed.add(what)
  if (!out) return false
  try { fs.closeSync(fs.openSync(claim(what), 'wx')); return false } catch { return true }
}
let number = 0
async function walk(scene: Scene, size: Size, left: () => boolean) {
  const todo: string[][] = [[]]
  for (let steps = todo.shift(); steps && left(); steps = todo.shift()) {
    let o: Opened | null = null
    try {
      let first = true
      for (;;) {
        o ??= await reached(scene, size, steps)
        if (first) {
          first = false
          // With words in its fields it is a surface of its own.
          if (steps.at(-1) !== FILL && await o.p.evaluate(() => [...document.querySelectorAll<HTMLInputElement>('input:not([type=checkbox]):not([type=radio]):not([type=file]), textarea, [contenteditable=true]')].some((el) => el.getBoundingClientRect().width > 4 && !(el.value ?? el.textContent)))) todo.push([...steps, FILL])
        }
        // A surface with many presses took five minutes beyond the time: the file was ended in the last size.
        if (!left()) break
        const b = (await buttons(o.p)).find((x) => !LEFT.test(x.key) && (onlyPresses.test(x.key) || via.test(x.key)) && !taken(`${size.kind} ${x.key}`))
        if (!b) break
        const n = ++number
        try {
          // With its questions answered and its changes refused: which it asks, and what it opens.
          const look = await refused(o, size, scene, steps, b, ways[0]!, false, n)
          const asked = look.asks.length > 0, writes = look.asks.some((a) => !a.startsWith('GET'))
          const wanted = onlyPresses.test(b.key)
          if (writes && wanted) seen.push(look)
          const leads = !writes && steps.length < DEPTH && (look.after.dialogs > look.before.dialogs || look.after.hash !== look.before.hash || look.after.lines.join() !== look.before.lines.join())
          if (leads && look.after.hash === look.before.hash && (await buttons(o.p)).some((x) => !LEFT.test(x.key) && !known(`${size.kind} ${x.key}`))) todo.push([...steps, b.key])
          // The same page again where the press left it as it was.
          if (asked || leads || look.after.dialogs !== look.before.dialogs || look.after.hash !== look.before.hash || look.after.lines.join() !== look.before.lines.join()) {
            await o.p.context().close()
            o = null
          } else await o.refuse(null, false)
          save(size)
          // One of a list that asks the same as another one did fails the same.
          const same = !asked || !wanted || taken(`${size.kind} ${b.key.split(' ').slice(0, 2).join(' ')} ${[...new Set(look.asks)].sort().join()}`)
          // A phone's are the same words in the same places: in a plain run one way tells it.
          for (const way of same || (!all && size.kind === 'phone') ? [] : ways) {
            if (writes && way === ways[0]) continue
            const at = await reached(scene, size, steps)
            try {
              const again = (await buttons(at.p)).find((x) => x.key === b.key)
              if (!again) throw new Error('not there again')
              seen.push(await refused(at, size, scene, steps, again, way, true, n))
            } finally { await at.p.context().close().catch(() => {}) }
          }
        } catch (e) {
          missed.push(`${size.id} ${scene.name} ${steps.join(' > ')} ${b.key}: ${String(e).split('\n')[0]}`)
          await o?.p.context().close().catch(() => {})
          o = null
        }
      }
    } catch (e) {
      missed.push(`${size.id} ${scene.name} ${steps.join(' > ')}: ${String(e).split('\n')[0]}`)
    } finally {
      await o?.p.context().close().catch(() => {})
    }
  }
}

// Meant so: these alone, and only at that press.
const MEANT: Array<{ press: RegExp; only: RegExp; /** And only where that is all that moved. */ once?: true }> = [
  // What he wrote stands in the chat as he sends it, and waits there with its own Retry.
  { press: /\.send Send |Send anyway/, only: /^(his words are gone|nothing told)/ },
  // It stands there at once, and what is over it goes up by its height, one time (message-glide.browser.test.ts). A chat
  // that scrolls has it so too; seen here is one too short for that.
  { press: /\.send Send |Send anyway/, only: /^jumps: .* by 0, -\d+$/, once: true },
  // The choices of a command's field: he can go on without them.
  { press: /^slash-form .*slash-item/, only: /^(his words are gone|nothing told)/ },
  // The app's own errand beside what he pressed.
  { press: /Terminal on /, only: /^nothing told/ },
  // What he pressed is gone, and the mouse lies over another row of the list, whose tools come out as ever.
  { press: /inbox-place |cm-jump |Hide Muted Channels /, only: /^jumps: (svg "" in [\w.-]+|span\.badge\.num "[^"]*") at \d+ ms by -?\d+, 0$/ },
  // Without the hub nobody knows that he is online: the arrow stands behind the word that says so, and the word is a longer one.
  { press: /./, only: /^jumps: svg "" in button\.profile-presence at \d+ ms by \d+, 0$/ },
]
const TOLD = /couldn['’]t|could not|can['’]t|cannot|didn['’]t|did not|don['’]t|no longer|was not|were not|not \w+ed\b|^No code|^Not |^You (still|are still|do not|have not)|still show|has no|try again|Retry|waiting (for the hub|to send)/i
const BROKEN = /ENOENT|\/srv\/|openSync|HTTP \d|\b50[0-4]\b|TypeError|undefined|\[object|Unknown (Message|\w+$)|That didn.t work/
// Where an error is said, by what it is drawn as: the red pill, the chat's red bar, and what could not be loaded.
const DRAWN = /^(pill|note|visually-hidden|snackbar bad|not-loaded|offline-pill|system-light|send-waiting|send-failed|login-card|tm-|loading|alert$)/
/** What is wrong with how a press that failed was answered, each in some words. */
function faults(s: Seen): string[] {
  const { before, after, heard, way } = s, writes = s.asks.some((a) => !a.startsWith('GET')), wrong: string[] = []
  const fresh = after.lines.filter((l) => !before.lines.includes(l)), told = heard.filter((h) => TOLD.test(h.words))
  for (const words of [...heard.map((h) => h.words), ...fresh]) if (BROKEN.test(words)) wrong.push(`not his to read: ${words}`)
  // One without an answer is told of once the wait for it is over, which can be later than this looks.
  if (writes && way !== 'silent' && !told.some((h) => h.seen) && !fresh.some((l) => TOLD.test(l))) wrong.push('nothing told')
  for (const { kind, words } of told) {
    if (!DRAWN.test(kind)) wrong.push(`drawn as "${kind}": ${words}`)
    else if (words.replace(/(Retry|Open|Try again|Dismiss|Delete)+$/, '').split(/\s+/).length > 16) wrong.push(`long: ${words}`)
  }
  if (writes) for (const words of before.fields) if (!after.fields.includes(words)) wrong.push(`his words are gone: ${words}`)
  const turns = way === 'silent' ? [] : after.waits.filter((w) => !before.waits.includes(w) && !/confirmed|done/.test(w))
  if (turns.length) wrong.push(`turns on: ${turns}`)
  if (fresh.some((l) => /^(No |Nothing |You're all)/.test(l) && !TOLD.test(l)) && told.some((h) => h.kind.startsWith('not-loaded'))) wrong.push('says there is nothing beside that it did not load')
  for (const jump of s.jumps) wrong.push(`jumps: ${jump}`)
  const at = `${s.scene} ${s.key} `
  return [...new Set(wrong)].filter((w) => !MEANT.some((m) => m.press.test(at) && m.only.test(w) && (!m.once || s.jumps.length === 1)))
}

/** Whether the time is not up yet. The day of a scene stands still, and Date with it. */
const within = (minutes: number) => { const from = process.hrtime.bigint(); return () => process.hrtime.bigint() - from < BigInt(minutes * 60) * 1_000_000_000n }
for (const size of SIZES.filter((s) => onlySizes.test(s.id)))
  test.skipIf(!ready)(`what fails is said and leaves a way on: ${size.id}`, async () => {
    if (out) for (const dir of ['shots', 'claims']) fs.mkdirSync(path.join(out, dir), { recursive: true })
    const first = night ? (day * 13) % SCENES.length : 0, left = within(night ? 14 : 600)
    for (const scene of [...SCENES.slice(first), ...SCENES.slice(0, first)]) if (left() && onlyScenes.test(scene.name) && (!scene.on || scene.on(size)) && !(scene.signedOut && engine === 'webkit')) {
      await walk(scene, size, left)
      save(size)
    }
    const found = seen.filter((s) => s.size === size.id).flatMap((s) => faults(s).map((w) => `${s.scene}: ${[...s.steps, s.key].join(' > ')}, ${s.way}: ${w}`))
    if (out) fs.writeFileSync(path.join(out, `${size.id}-${process.env['PART'] ?? 'all'}-faults.txt`), found.join('\n'))
    expect(found).toEqual([])
    expect(missed).toEqual([])
  }, 36_000_000)
