// The computed-style proof for a stylesheet change that must draw nothing differently (cascade layers,
// one file per component, a deleted restatement). Never part of the normal suite: it runs only with
// STYLE_SNAPSHOT=<dir>. It brings the built app to 93 scenes at 5 sizes (desktop, two tablets, two phones,
// one with an iPhone's safe areas) in Vocorum and Dark, and Light, Ash and Onyx on the desktop and the
// 440 phone (1,319 dumps), and writes one gzip'd JSON per scene, size and theme: every element (portaled
// layers too) under a key of tag.class segments, ALL its computed properties and custom properties,
// those of ::before, ::after, ::marker and ::placeholder, and its box to 0.01px. Before and after:
//   STYLE_SNAPSHOT=<dir A> vitest run tests/style-snapshot.browser.test.ts   (on the build before; FOLD_WEB=<dist> for another)
//   STYLE_SNAPSHOT=<dir B> vitest run tests/style-snapshot.browser.test.ts   (on the build after)
//   node scripts/style-snapshot-diff.mjs <dir A> <dir B> [--out report.md] [--common]   (exit 1 on any difference)
// A full run takes about 22 minutes with 4 hubs (STYLE_WORKERS, 3) and writes 53 MB. While one surface
// is moved, SCENES=, SIZES=, THEMES= (regexes) narrow it to seconds; diff with --common. STYLE_SHOTS=1
// adds pictures, STYLE_COVERAGE=1 coverage.md (rules exercised per stylesheet, largest gaps), and on a
// loaded machine STYLE_MINUTES=<n> with STYLE_RESUME=1 takes a run in parts.
// A clean diff proves every element has the same computed style and box in every state a scene reaches,
// at every size and theme of the matrix. It proves nothing about states no scene reaches (about half the
// rules, coverage.md): hover and press but on the few staged (e.g. .thread-card:hover, where 26-review-pass
// and 27-states disagree, and the hover of a disabled icon button), keyboard focus but one, a joined call,
// recording, uploads, the image editor, the terminal, drag and drop, the iPhone app's keyboard overlay,
// widths outside the five (wide screens), motion (all at rest, reduced motion), ::-webkit-scrollbar,
// ::selection, ::backdrop, frames' insides (Workspace pages), and engines other than Chromium.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { transform } from 'esbuild'
import { AttachmentBuilder, ChannelType, type Guild, type Message, type TextChannel, type ThreadChannel } from 'discord.js'
import type { CDPSession, Locator, Page, Request } from 'playwright-core'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

const gzip = promisify(zlib.gzip)
const out = process.env['STYLE_SNAPSHOT'] ? path.resolve(process.env['STYLE_SNAPSHOT']) : null
const on = ready && Boolean(out)
const filter = (name: string) => (process.env[name] ? new RegExp(process.env[name]!) : null)
const [onlyScenes, onlySizes, onlyThemes] = [filter('SCENES'), filter('SIZES'), filter('THEMES')]
const withShots = Boolean(process.env['STYLE_SHOTS'])
const withCoverage = Boolean(process.env['STYLE_COVERAGE'])
// On a loaded machine: STYLE_UNTIL=<epoch ms> starts no scene after that moment and ends cleanly;
// STYLE_RESUME=1 skips every dump the folder already holds. Run again until nothing is left.
const resume = Boolean(process.env['STYLE_RESUME'])
const until = Number(process.env['STYLE_UNTIL'] ?? 0)
// STYLE_MINUTES=<n>: the same, n minutes after the scenes began (a run that waited for the machine first keeps its budget).
const minutes = Number(process.env['STYLE_MINUTES'] ?? 0)
// The real clock: Date is held for the hub.
const realNow = () => performance.timeOrigin + performance.now()

// ---- The matrix ----

type Size = { id: string; width: number; height: number; touch: boolean; kind: 'desktop' | 'tablet' | 'phone'; insets?: { top: number; bottom: number } }
const SIZES: Size[] = [
  { id: 'desktop', width: 1440, height: 900, touch: false, kind: 'desktop' },
  { id: 'tablet', width: 1376, height: 1032, touch: true, kind: 'tablet' },
  { id: 'tablet-portrait', width: 1032, height: 1376, touch: true, kind: 'tablet' },
  // An iPhone's status bar and home indicator, as the app's web view reports them.
  { id: 'phone-440', width: 440, height: 956, touch: true, kind: 'phone', insets: { top: 62, bottom: 34 } },
  { id: 'phone-390', width: 390, height: 844, touch: true, kind: 'phone' },
]
// Vocorum (the base sheet) and Dark at every size; Light, Ash and Onyx on the desktop and one phone.
const THEMES = ['vocorum', 'dark', 'light', 'ash', 'onyx']
const EVERYWHERE = new Set(['vocorum', 'dark'])
const ALL_THEMES = new Set(['desktop', 'phone-440'])
const matrix = SIZES.flatMap((size) => THEMES.filter((theme) => EVERYWHERE.has(theme) || ALL_THEMES.has(size.id)).map((theme) => ({ size, theme })))
  .filter(({ size, theme }) => (!onlySizes || onlySizes.test(size.id)) && (!onlyThemes || onlyThemes.test(theme)))

// ---- What is held still ----

// One moment for the hub's clock and every page's: a Wednesday afternoon. Everything the scenes show
// was written at a set time before it, so no age, clock or date in any box depends on when the run is.
const NOW = Date.UTC(2026, 11, 9, 14, 7, 12)
const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR
// Nothing else is normalised. Each entry: what is changed in the dump, and why it cannot be stable.
const HELD = {
  // The hub listens on a port of its own in every run, and its ids are minted with random bits: an
  // address inside a computed value (a background-image, a mask) names both.
  urls: 'in a value that holds url(): the hub\'s origin is written "hub:" and a run of 15 to 20 digits "ID"',
  // An id from the hub or from React in an element's id or class would make a key of one run only.
  keys: 'in a key: an id or a class that holds four digits in a row, is a field’s random id (SettingsKit.tsx: settings-<Math.random in base 36>), or is one of React\'s (:r1:, «r1», _r_1_), is left out',
  // A picture far from the screen is asked for only when it comes near (loading=lazy), and how near
  // is the engine's own rule: its box would depend on that rule and on the moment.
  pictures: 'loading=lazy is taken off every picture, and the dump waits for them all',
  // Where the pointer rests: a computer's leaves the page, a touch screen's rests in the bottom right
  // corner, and the dump waits until what is hovered is what lies under it (scenes marked `pointer` excepted).
  pointer: 'off the page (computers) or in the bottom right corner (touch); a hover left by the last tap is waited out',
  updates: 'the hub\'s own update check (src/updates.ts) is stopped as each hub starts: a minute in, Updates would name the tree\'s commit and the time of the check',
  // Text replaced before the dump because it cannot be the same twice. Every other age, clock and
  // date is the same by itself: the hub's clock (vi's Date) and each page's Date are held at NOW.
  text: [
    { selector: '.working-for', text: ' · 12m 05s', why: 'how long the agent has worked counts real seconds on performance.now(), which no clock holds (run-clock.ts)' },
  ] as Array<{ selector: string; text: string; why: string }>,
}

// What a scene would write to the hub and must not, answered in the page instead: the scenes after it
// would open on other unread marks and Workspace dots. Any other write is counted in summary.json.
const HELD_BACK = [/\/client\/read$/, /\/workspace\/[^/]+\/seen$/]
// And what no scene may do to the hub the others share: a DELETE is answered in the page, always.

// ---- The dump, in the page ----

type Dump = { props: string[]; values: string[]; styles: number[][]; vars: number[][]; elements: unknown[][] }
function dumpPage({ origin, text }: { origin: string; text: Array<{ selector: string; text: string }> }): Dump {
  for (const held of text) for (const el of document.querySelectorAll(held.selector)) el.textContent = held.text
  const VOLATILE = /\d{4,}|^:|«|^_r_|^settings-[a-z\d]{6,}$/
  const SKIP = new Set(['head', 'script', 'style', 'link', 'template', 'noscript'])
  const values: string[] = []
  const valueAt = new Map<string, number>()
  const value = (s: string) => {
    if (s.includes('url(')) s = s.replaceAll(origin, 'hub:').replace(/\d{15,20}/g, 'ID')
    let i = valueAt.get(s)
    if (i === undefined) valueAt.set(s, (i = values.push(s) - 1))
    return i
  }
  // The engine lists the same properties for every element, and after them the element's custom ones.
  const root = getComputedStyle(document.documentElement)
  const props: string[] = []
  for (let i = 0; i < root.length && !root[i]!.startsWith('--'); i++) props.push(root[i]!)
  const styles: number[][] = [], vars: number[][] = []
  const styleAt = new Map<string, number>(), varsAt = new Map<string, number>()
  const read = (cs: CSSStyleDeclaration): [number, number] => {
    if (cs[props.length - 1] !== props[props.length - 1] || (cs.length > props.length && !cs[props.length]!.startsWith('--'))) throw new Error('the engine listed other properties for an element than for the root')
    const style = props.map((name) => value(cs.getPropertyValue(name)))
    const styleKey = style.join()
    let s = styleAt.get(styleKey)
    if (s === undefined) styleAt.set(styleKey, (s = styles.push(style) - 1))
    const own: Array<[string, number]> = []
    for (let i = props.length; i < cs.length; i++) own.push([cs[i]!, value(cs.getPropertyValue(cs[i]!))])
    const listed = own.map((pair) => pair[0] + ':' + pair[1]).join()
    let v = varsAt.get(listed)
    if (v === undefined) {
      // By name: the order the engine lists custom properties in is its own.
      const sorted = own.sort((a, b) => (a[0] < b[0] ? -1 : 1)).flatMap(([name, at]) => [value(name), at])
      const key = sorted.join()
      v = varsAt.get(key)
      if (v === undefined) varsAt.set(key, (v = vars.push(sorted) - 1))
      varsAt.set(listed, v)
    }
    return [s, v]
  }
  const segment = (el: Element) => [el.localName, ...(el.id && !VOLATILE.test(el.id) ? ['#' + el.id] : []), ...[...el.classList].filter((c) => !VOLATILE.test(c)).map((c) => '.' + c)].join('')
  const elements: unknown[][] = []
  const walk = (el: Element, parent: number, name: string) => {
    const cs = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    const round = (n: number) => Math.round(n * 100) / 100
    const row: unknown[] = [parent, name, ...read(cs), round(r.x), round(r.y), round(r.width), round(r.height)]
    const pseudos: unknown[] = []
    for (const pseudo of ['::before', '::after']) {
      const ps = getComputedStyle(el, pseudo)
      if (ps.content !== 'none') pseudos.push(pseudo, ...read(ps))
    }
    if (cs.display === 'list-item') pseudos.push('::marker', ...read(getComputedStyle(el, '::marker')))
    if ((el.localName === 'input' || el.localName === 'textarea') && el.hasAttribute('placeholder')) pseudos.push('::placeholder', ...read(getComputedStyle(el, '::placeholder')))
    if (pseudos.length) row.push(pseudos)
    const at = elements.push(row) - 1
    const children = [...el.children].filter((c) => !SKIP.has(c.localName))
    const names = children.map(segment)
    const count = new Map<string, number>()
    for (const n of names) count.set(n, (count.get(n) ?? 0) + 1)
    const seen = new Map<string, number>()
    children.forEach((child, i) => {
      const n = names[i]!
      const nth = (seen.get(n) ?? 0) + 1
      seen.set(n, nth)
      walk(child, at, count.get(n)! > 1 ? `${n}:nth(${nth})` : n)
    })
  }
  walk(document.documentElement, -1, 'html')
  return { props, values, styles, vars, elements }
}

// Whether the page is at rest: what it has drawn where, what still moves, what has not loaded.
function restOf(): string {
  for (const img of document.images) if (img.loading === 'lazy') img.loading = 'eager'
  let h = 0, n = 0
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect()
    h = (h * 31 + r.x * 7 + r.y * 13 + r.width * 17 + r.height * 19) % 2147483647
    n++
  }
  const hovered = [...document.querySelectorAll(':hover')].map((el) => el.localName + '.' + el.classList.length).join(' ')
  h = (h * 31 + hovered.length) % 2147483647
  const moving = document.getAnimations().filter((a) => a.playState === 'running' || a.pending).length
  const loading = [...document.images].filter((i) => !i.complete).length
  return moving || loading ? `moving ${moving} loading ${loading} ${Math.random()}` : `${n} ${h}`
}

// ---- A window on a scene ----

type Seed = Awaited<ReturnType<typeof seed>>
type Stage = { p: Page; cdp: CDPSession; f: Fold; s: Seed; size: Size; phone: boolean; touch: boolean }
// `pointer`: the scene's state is where the pointer rests (a hover, a press); every other scene's pointer
// leaves the page before the dump, as a tap leaves a hover behind only for as long as the engine
// happens to keep it (styles/11-phone-stack.css drops transitions under *:hover).
type Scene = { name: string; on?: (size: Size) => boolean; storage?: Record<string, string>; signedOut?: true; windows?: true; pointer?: true; run: (stage: Stage) => Promise<unknown> }

// A target brought to the middle of its scroller first: a click or a tap scrolls only as far as it
// must, from wherever the chat happens to stand, and the scene would end at another scroll.
const centre = (target: Locator) => target.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }))
const press = async ({ touch }: Stage, target: Locator) => {
  await centre(target)
  await (touch ? target.tap() : target.click())
}
// The start of a chat: scrolled to the top until its first message is drawn and the place holds
// (older messages and pictures still arriving move it).
async function toTop({ p }: Stage) {
  const history = p.locator('.app > .chat .messages').first()
  let last = ''
  for (let i = 0; i < 40; i++) {
    const at = await history.evaluate((m) => { m.scrollTo({ top: 0 }); return `${m.scrollTop} ${m.scrollHeight} ${Boolean(m.querySelector('.channel-start'))}` })
    if (at === last && at.startsWith('0 ') && at.endsWith('true')) return
    last = at
    await p.waitForTimeout(250)
  }
  throw new Error(`the chat never stood at its start (${last})`)
}
// A finger held on a row until what it opens is there.
async function hold({ p, cdp }: Stage, target: Locator, opens: Locator) {
  const b = (await target.boundingBox())!
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: Math.round(b.x + Math.min(b.width / 2, 120)), y: Math.round(b.y + Math.min(b.height / 2, 20)) }] })
  await opens.waitFor()
  await p.waitForTimeout(100)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  // Lifting the finger picks nothing; the sheet takes a tap a moment later.
  await p.waitForTimeout(500)
}
// A finger drawn up or down the screen: a sheet card taller than the screen scrolls only under it.
async function drag({ p, cdp }: Stage, x: number, from: number, to: number) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: from }] })
  for (let i = 1; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: Math.round(from + ((to - from) * i) / 12) }] })
    await p.waitForTimeout(16)
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await p.waitForTimeout(400)
}
const open = async ({ p, f }: Stage, hash: string) => {
  await f.go(p, hash)
}
// A chat with its messages drawn.
// A chat with its messages drawn, at rest: its pictures loaded and nothing moving, so what a scene
// scrolls to is found where it will stay.
async function chat(stage: Stage, id: string) {
  await open(stage, `#/c/${id}`)
  await stage.p.locator('.app > .chat .messages .message').last().waitFor()
  let last = ''
  for (let i = 0; i < 60; i++) {
    const now = await stage.p.evaluate(restOf)
    if (now === last) return
    last = now
    await stage.p.waitForTimeout(150)
  }
}
// The channel list: a phone opens it over the chat; a computer and a tablet show it beside the chat.
async function list(stage: Stage, id = stage.s.gallery.id) {
  await chat(stage, id)
  if (stage.phone) {
    await stage.p.getByRole('button', { name: 'Channels' }).first().tap()
    await stage.p.locator('.sidebar.open .user-panel').waitFor()
  }
}

// Settings: from the user panel (a computer's menu, a phone's profile sheet), then a section. A
// server's are a layer of their own from the server's menu; a phone lists them with the rest.
async function settings(stage: Stage, section?: string, server = false) {
  const { p } = stage
  await list(stage)
  if (server && !stage.phone) {
    await press(stage, p.locator('.side-title'))
    await press(stage, p.locator('.sheet-item', { hasText: 'Server Settings' }))
  } else {
    await press(stage, p.locator('.user-panel').getByRole('button', { name: 'Settings', exact: true }))
    await press(stage, p.getByRole('button', { name: 'User settings' }).or(p.locator('.profile-dock button')).first())
  }
  const dialog = p.getByRole('dialog', { name: server && !stage.phone ? 'Server settings' : 'Settings' })
  await dialog.waitFor()
  if (!section) return
  const item = dialog.locator('.settings-nav-item, .settings-phone-row', { hasText: new RegExp(`^${section}$`) }).first()
  await press(stage, item)
  await (stage.phone ? dialog.locator('.settings-phone-head', { hasText: section }).last() : dialog.locator('.settings-nav-item[aria-current=page]', { hasText: new RegExp(`^${section}$`) })).waitFor()
}
// A message's menu: a computer's More button on the hover toolbar, a finger held on a touch screen.
async function messageMenu(stage: Stage, text: string, channel = stage.s.gallery.id) {
  const { p } = stage
  await chat(stage, channel)
  const message = p.locator('.app > .chat .message', { hasText: text }).last()
  await centre(message)
  if (stage.touch) return hold(stage, message.locator('.markdown').first(), p.locator('.sheet-layer .sheet'))
  await message.hover()
  await message.locator('.message-actions').getByRole('button', { name: 'More' }).click()
  await p.getByRole('menuitem').first().waitFor()
}
// One of an open menu's rows. A tablet's sheet card is shorter than its rows: a row under its edge is reached by scrolling it.
async function pick(stage: Stage, name: string | RegExp) {
  const item = stage.p.getByRole('menuitem', { name, ...(typeof name === 'string' && { exact: true }) }).first()
  // Where it rests: a tap while the sheet still settles can land on nothing.
  await centre(item)
  for (let i = 0; stage.touch && i < 4 && (await item.boundingBox())!.y + 60 > stage.size.height; i++) await drag(stage, stage.size.width / 2, stage.size.height - 200, stage.size.height - 600)
  let last = ''
  for (let i = 0; i < 20; i++) {
    const b = JSON.stringify(await item.boundingBox())
    if (b === last) break
    last = b
    await stage.p.waitForTimeout(100)
  }
  // A tap the sheet did not take (it can ignore one just after it moved) is made again, only when
  // nothing at all changed on the page after it: a taken tap closes the menu or opens something.
  for (let i = 0; i < 3; i++) {
    await stage.p.evaluate(() => { const w = window as unknown as { tapWatch?: MutationObserver; tapChanges: number }; w.tapChanges = 0; w.tapWatch?.disconnect(); w.tapWatch = new MutationObserver((m) => { w.tapChanges += m.length }); w.tapWatch.observe(document.body, { subtree: true, childList: true, attributes: true }) })
    await (stage.touch ? item.tap() : item.click())
    await stage.p.waitForTimeout(1500)
    const changed = await stage.p.evaluate(() => { const w = window as unknown as { tapWatch?: MutationObserver; tapChanges: number }; w.tapWatch?.disconnect(); return w.tapChanges }).catch(() => 1)
    if (changed) return
  }
}
const box = ({ p }: Stage) => p.locator('.app > .chat .composer textarea').first()
// The panels a computer opens from the chat's header; a phone and a tablet have them on the channel's page.
async function headerPanel(stage: Stage, button: string, shows: string) {
  await chat(stage, stage.s.gallery.id)
  await stage.p.locator('.app > .chat .chat-header').getByRole('button', { name: button, exact: true }).click()
  await stage.p.locator(shows).first().waitFor()
}
async function channelPage(stage: Stage, tab: string, shows: string) {
  const { p } = stage
  await chat(stage, stage.s.gallery.id)
  await p.locator('.app > .chat .chat-header .chat-title').tap()
  // A tablet's page stands beside the chat; a phone's is a drawer over it, outside `.app`.
  const page = p.locator('.channel-panel').filter({ visible: true }).first()
  await page.locator('.member').first().waitFor()
  if (tab !== 'Members') await page.getByRole('tab', { name: tab }).tap()
  await page.locator(shows).first().waitFor()
}
// Search: a computer's panel beside the chat (Ctrl+F), a phone's page with its field, a tablet's
// panel from the header's button (it has the tabs and no field of its own).
async function search(stage: Stage, query: string, tab?: string, shows = '.result') {
  const { p } = stage
  await chat(stage, stage.s.gallery.id)
  if (stage.size.kind === 'desktop') await p.keyboard.press('Control+f')
  else await p.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
  await p.locator('.search-panel').waitFor()
  if (query) await p.getByRole('textbox', { name: 'Search messages' }).fill(query)
  if (tab) await press(stage, p.getByRole('tab', { name: tab }))
  await p.locator(shows).first().waitFor()
}
// A thread's Workspace: it opens on the page the agent published last.
async function workspace(stage: Stage) {
  const { p } = stage
  // The page has no origin, and asks for the kit's script across origins: with the test hub's header on every request the browser asks leave first, which a route lets through.
  await p.route('**/kit/**', (r) => r.continue())
  await chat(stage, stage.s.work.id)
  if (stage.size.kind === 'desktop') await p.locator('.app > .chat .chat-header').getByRole('button', { name: /^Workspace/ }).click()
  else {
    await p.locator('.app > .chat .chat-header .chat-title').tap()
    await p.getByRole('button', { name: 'More options' }).tap()
    await p.locator('.sheet-item', { hasText: /^Workspace/ }).tap()
  }
  await p.locator('.workspace-pop .wsp-frame').waitFor()
  await p.frameLocator('.wsp-frame').locator('h1, h2').first().waitFor()
}
const desktop = (size: Size) => size.kind === 'desktop'
const touch = (size: Size) => size.touch
const routines = (stage: Stage) => stage.p.route('**/client/routines', (r) => r.fulfill({ json: { machines: [{ machine: 'workstation', updated_at: NOW - 5 * MIN, routines: [['r1', 'Post the morning summary', '0 9 * * 1-5 (UTC)', 'active'], ['r2', 'Re-index the docs', '30 2 * * * (UTC)', 'paused']].map(([id, prompt, schedule, status]) => ({ id, prompt, schedule, channel_id: stage.s.gallery.id, thread_id: null, agent: 'build', model: null, next_run: new Date(NOW + 19 * HOUR).toISOString(), status })) }] } }))

const SETTINGS = ['My Account', 'Devices', 'Privacy', 'Secrets', 'Appearance', 'Accessibility', 'Notifications', 'Advanced', 'Updates']
const SERVER_SETTINGS = ['Overview', 'Channels', 'Roles', 'Members', 'Permissions']
const slug = (name: string) => name.toLowerCase().replace(/[^a-z]+/g, '-')

const SCENES: Scene[] = [
  // The chat.
  { name: 'chat', run: (st) => chat(st, st.s.gallery.id) },
  { name: 'chat-top', run: async (st) => { await chat(st, st.s.gallery.id); await toTop(st); await st.p.locator('.message table').first().waitFor() } },
  { name: 'chat-thread', run: (st) => chat(st, st.f.demo.thread.id) },
  { name: 'chat-working', run: async (st) => {
    await chat(st, st.s.working.id)
    const summary = st.f.hub.sessions.summaryOf(st.s.working.id)!
    st.f.hub.events.send('SESSION_STATE', { ...summary, state: 'busy', runStartedAt: NOW - 12 * MIN - 5 * SEC, lastStep: 'grep -rn "plugin" src', server_time_ms: NOW }, { channelId: st.s.working.id })
    await st.p.locator('.working-dots').first().waitFor()
  } },
  { name: 'chat-formats', run: async (st) => { await chat(st, st.s.formats.id); await st.p.locator('.message.failed').first().waitFor() } },
  { name: 'chat-formats-top', run: async (st) => { await chat(st, st.s.formats.id); await toTop(st); await st.p.locator('.tk-kw').first().waitFor() } },
  { name: 'relay-open', run: async (st) => { await chat(st, st.s.formats.id); const toggle = st.p.locator('.relay-toggle').last(); await centre(toggle); await press(st, toggle); await st.p.locator('.relay.open li').first().waitFor() } },
  { name: 'chat-approvals', run: async (st) => { await chat(st, st.s.approvals.id); await st.p.locator('.approval.open').first().waitFor() } },
  { name: 'chat-media', run: async (st) => { await chat(st, st.s.media.id); await st.p.locator('.app > .chat .message audio, .app > .chat .message .audio, .app > .chat .message .player').first().waitFor({ state: 'attached' }) } },
  { name: 'chat-media-top', run: async (st) => { await chat(st, st.s.media.id); await toTop(st); await st.p.locator('.embed-card').first().waitFor() } },
  { name: 'chat-compact', storage: { messageDisplay: 'compact' }, run: (st) => chat(st, st.s.gallery.id) },
  { name: 'forum', run: async (st) => { await open(st, `#/c/${st.s.forum.id}`); await st.p.locator('.forum-post').first().waitFor() } },
  { name: 'title-bar', on: desktop, windows: true, run: (st) => chat(st, st.s.gallery.id) },
  { name: 'offline', run: async (st) => {
    // The hub lost after the app drew: its live connection is cut and not taken again.
    const live: Array<{ close(): Promise<void> }> = []
    let cut = false
    await st.p.routeWebSocket(/\/client\/events/, (ws) => { if (cut) return void ws.close(); live.push(ws); ws.connectToServer() })
    await chat(st, st.s.gallery.id)
    cut = true
    for (const ws of live) await ws.close()
    await st.p.locator('.offline-notice').waitFor()
  } },
  { name: 'focus-visible', on: desktop, run: async (st) => { await chat(st, st.s.gallery.id); for (let i = 0; i < 4; i++) await st.p.keyboard.press('Tab'); await st.p.locator(':focus-visible').first().waitFor() } },
  { name: 'pressed', on: desktop, pointer: true, run: async (st) => { await chat(st, st.s.gallery.id); const button = st.p.locator('.app > .chat .action-row .button', { hasText: 'Approve' }).first(); await centre(button); await button.hover(); await st.p.mouse.down() } },
  { name: 'chat-jobs', run: async (st) => { await chat(st, st.s.jobs.id); await st.p.locator('.job-card').first().waitFor() } },
  { name: 'message-hover', on: desktop, pointer: true, run: async (st) => { await chat(st, st.s.gallery.id); const m = st.p.locator('.app > .chat .message', { hasText: 'A longer answer' }).last(); await m.hover(); await m.locator('.message-actions').waitFor() } },
  { name: 'message-menu', run: (st) => messageMenu(st, 'A longer answer') },
  { name: 'message-delete', run: async (st) => { await messageMenu(st, 'so the second one sits'); await pick(st, /^Delete( Message)?$/); await st.p.getByText('Delete message?').first().waitFor() } },
  { name: 'message-edit', run: async (st) => { await messageMenu(st, 'so the second one sits'); await pick(st, 'Edit Message'); await st.p.locator('.message textarea, .message [contenteditable], .editing').first().waitFor() } },
  { name: 'select-messages', run: async (st) => { await messageMenu(st, 'so the second one sits'); await pick(st, 'Select Messages'); await st.p.locator('.pick-row.picked').first().waitFor() } },
  { name: 'reactions-detail', run: async (st) => {
    // Who reacted: a row of a computer's menu; a finger held on a reaction's pill.
    if (!st.touch) { await messageMenu(st, 'The flamingo migration finished overnight'); await pick(st, 'Reactions') }
    else { await chat(st, st.s.gallery.id); const pill = st.p.locator('.app > .chat .message', { hasText: 'The flamingo migration finished overnight' }).last().locator('.reaction:not(.add)').first(); await centre(pill); await hold(st, pill, st.p.locator('.sheet.reactions-sheet')) }
    await st.p.locator('.reactions-tab').first().waitFor()
  } },
  { name: 'reply-bar', on: desktop, run: async (st) => { await chat(st, st.s.gallery.id); const m = st.p.locator('.app > .chat .message', { hasText: 'A longer answer' }).last(); await m.hover(); await m.locator('.message-actions').getByRole('button', { name: 'Reply' }).click(); await st.p.getByRole('button', { name: 'Cancel reply' }).waitFor() } },
  { name: 'profile-card', run: async (st) => { await chat(st, st.s.gallery.id); await press(st, st.p.locator('.app > .chat .message', { hasText: 'A longer answer' }).last().locator('.author, .message-author, .name').first()); await st.p.locator('.profile, .profile-card, .profile-sheet').first().waitFor() } },
  { name: 'image-viewer', run: async (st) => { await chat(st, st.s.gallery.id); const img = st.p.locator('.app > .chat .message', { hasText: 'The harbour at dawn' }).locator('img').last(); await centre(img); await press(st, img); await st.p.locator('.lightbox, .viewer, .image-viewer').first().waitFor() } },
  { name: 'select-open', run: async (st) => { await chat(st, st.f.demo.thread.id); await press(st, st.p.locator('.app > .chat').getByText('Pick a strategy').first()); await st.p.getByText('Linear history').first().waitFor() } },
  { name: 'modal', run: async (st) => { await chat(st, st.f.demo.thread.id); await press(st, st.p.locator('.app > .chat').getByRole('button', { name: 'Other…' })); await st.p.getByRole('dialog', { name: 'Your answer' }).waitFor() } },
  // The message box.
  { name: 'composer-draft', run: async (st) => { await chat(st, st.s.gallery.id); await box(st).fill('A draft with **bold** and a second line\nthat is not sent') } },
  { name: 'composer-mention', run: async (st) => { await chat(st, st.s.gallery.id); await box(st).fill('@ow'); await st.p.locator('.palette, .suggestions').first().waitFor() } },
  { name: 'emoji-picker', run: async (st) => { await chat(st, st.s.gallery.id); await press(st, st.p.locator('.app > .chat .composer .emoji-button')); await st.p.locator('.emoji-picker .emoji-cell').first().waitFor() } },
  { name: 'slash-list', run: async (st) => { await chat(st, st.s.gallery.id); await box(st).fill('/'); await st.p.locator('.slash-item').first().waitFor() } },
  { name: 'slash-theme', run: async (st) => { await chat(st, st.s.gallery.id); await box(st).fill('/theme'); await st.p.locator('.slash-item', { hasText: 'theme' }).first().waitFor(); await box(st).press('Enter'); await st.p.locator('.vcard-choices').first().waitFor() } },
  { name: 'emoji-search', run: async (st) => { await chat(st, st.s.gallery.id); await press(st, st.p.locator('.app > .chat .composer .emoji-button')); await st.p.locator('.emoji-picker').getByRole('textbox').fill('rocket'); await st.p.locator('.emoji-picker').getByRole('button', { name: 'rocket' }).first().waitFor() } },
  { name: 'secret-guard', run: async (st) => { await chat(st, st.s.gallery.id); await box(st).fill(`set this up please ANTHROPIC_KEY=${['sk', 'ant', 'api03'].join('-')}-${'Q7mZx2Lp9VtR4wYc8NbD1fHs6KjE3gAu'}0001abcdEFGH`); await box(st).press('Enter'); await st.p.locator('.secret-bar').waitFor() } },
  // The picked command stays in the box with its options as pills over it (996c9bcb): `.slash-arg` is gone.
  { name: 'slash-form', run: async (st) => { await chat(st, st.s.gallery.id); await box(st).fill('/pick-model'); await st.p.locator('.slash-item', { hasText: 'pick-model' }).first().waitFor(); await box(st).press('Enter'); await st.p.locator('.slash-command .slash-pills').first().waitFor(); await st.p.locator('.palette .slash-item', { hasText: 'gemini-4-pro' }).waitFor() } },
  { name: 'plus-drawer', run: async (st) => { await chat(st, st.s.gallery.id); await press(st, st.p.locator('.app > .chat .composer').getByRole('button', { name: 'Add to message' })); await st.p.locator('.sheet-layer .sheet, .attach-sheet').first().waitFor() } },
  // The channel list and what opens from it.
  { name: 'channel-list', run: (st) => list(st) },
  { name: 'channel-menu', run: async (st) => {
    await list(st)
    const row = st.p.locator('.sidebar .channel', { hasText: 'website' }).first()
    if (st.touch) await hold(st, row, st.p.locator('.sheet-layer .sheet'))
    else { await row.click({ button: 'right' }); await st.p.locator('.sheet-layer .sheet').waitFor() }
  } },
  { name: 'thread-menu', run: async (st) => {
    await list(st)
    const row = st.p.locator('.sidebar .channel', { hasText: 'Importer rollout' }).first()
    if (st.touch) await hold(st, row, st.p.locator('.sheet-layer .sheet'))
    else { await row.click({ button: 'right' }); await st.p.locator('.sheet-layer .sheet').waitFor() }
  } },
  { name: 'thread-filter', run: async (st) => { await list(st); await press(st, st.p.getByRole('button', { name: 'Filter threads by status' }).first()); await st.p.locator('[aria-expanded=true]').first().waitFor() } },
  { name: 'dms', run: async (st) => { await list(st); await press(st, st.p.getByRole('button', { name: 'Direct messages' }).first()); await st.p.getByText('No direct messages yet').first().waitFor() } },
  { name: 'channel-settings', run: async (st) => {
    await list(st)
    const row = st.p.locator('.sidebar .channel', { hasText: 'website' }).first()
    if (st.touch) await hold(st, row, st.p.locator('.sheet-layer .sheet'))
    else { await row.click({ button: 'right' }); await st.p.locator('.sheet-layer .sheet').waitFor() }
    await pick(st, /^Edit Channel$/i)
    await st.p.getByRole('dialog').first().waitFor()
  } },
  { name: 'server-menu', run: async (st) => { await list(st); await press(st, st.p.locator('.side-title')); await st.p.locator('.sheet-item', { hasText: 'Server Settings' }).waitFor() } },
  { name: 'user-menu', run: async (st) => { await list(st); await press(st, st.p.locator('.user-panel').getByRole('button', { name: 'Settings', exact: true })); await st.p.getByRole('button', { name: 'User settings' }).or(st.p.locator('.profile-dock button')).first().waitFor() } },
  { name: 'create-channel', run: async (st) => { await list(st); await press(st, st.p.locator('.side-title')); await press(st, st.p.locator('.sheet-item', { hasText: /^Create channel$/i }).first()); await st.p.getByRole('dialog').waitFor() } },
  { name: 'switcher', on: (size) => size.kind !== 'phone', run: async (st) => { await chat(st, st.s.gallery.id); await st.p.keyboard.press('Control+k'); await st.p.locator('.switcher').waitFor(); await st.p.keyboard.type('web'); await st.p.locator('.switcher-item.picked', { hasText: 'website' }).waitFor() } },
  { name: 'shortcuts', on: desktop, run: async (st) => { await chat(st, st.s.gallery.id); await st.p.keyboard.press('Control+/'); await st.p.getByRole('dialog').waitFor() } },
  { name: 'tooltip', on: desktop, pointer: true, run: async (st) => { await chat(st, st.s.gallery.id); await st.p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Members', exact: true }).hover(); await st.p.getByRole('tooltip').waitFor() } },
  // Panels and pages.
  { name: 'search', run: (st) => search(st, '', undefined, '.search-panel') },
  { name: 'search-results', on: (size) => size.kind !== 'tablet', run: (st) => search(st, 'flamingo') },
  { name: 'search-media', run: (st) => search(st, '', 'Media', '.search-media-tile') },
  { name: 'search-links', run: (st) => search(st, '', 'Links', '.find-row') },
  { name: 'search-files', run: (st) => search(st, '', 'Files', '.find-row') },
  { name: 'inbox', run: async (st) => { await list(st); await press(st, st.p.locator('.user-panel .inbox-button')); await st.p.locator('.side-panel > .panel-head').first().waitFor(); await st.p.locator('.side-panel').getByText('the deploy needs your login').first().waitFor() } },
  // A computer's tab: on a touch screen the Inbox is the Notifications page, with no Unreads ('inbox' takes it).
  { name: 'inbox-unreads', on: desktop, run: async (st) => { await list(st); await press(st, st.p.locator('.user-panel .inbox-button')); await press(st, st.p.locator('.side-panel').getByRole('tab', { name: /Unreads/ }).or(st.p.locator('.side-panel').getByText(/^Unreads/)).first()); await st.p.locator('.side-panel').getByText('Deployed the docs site again').first().waitFor() } },
  // A computer's page: on a touch screen #/inbox is the Notifications page, which 'inbox' takes.
  { name: 'mentions-page', on: desktop, run: async (st) => { await open(st, '#/inbox'); await st.p.locator('.mentions-page :is(.cm-row, .mention-row)').first().waitFor() } },
  { name: 'threads-panel', on: desktop, run: (st) => headerPanel(st, 'Threads', '.side-panel .thread-group, .side-panel .thread-card') },
  { name: 'members-panel', on: desktop, run: (st) => headerPanel(st, 'Members', '.side-panel.members-panel .member') },
  { name: 'pins', on: desktop, run: (st) => headerPanel(st, 'Pinned messages', '.pin') },
  { name: 'notifications-menu', on: desktop, run: (st) => headerPanel(st, 'Notification settings', '.sheet-layer .sheet') },
  { name: 'channel-page-members', on: touch, run: (st) => channelPage(st, 'Members', '.member') },
  { name: 'channel-page-media', on: touch, run: (st) => channelPage(st, 'Media', '.search-media-tile') },
  { name: 'channel-page-pins', on: touch, run: (st) => channelPage(st, 'Pins', '.pin') },
  { name: 'channel-page-threads', on: touch, run: (st) => channelPage(st, 'Threads', '.thread-group') },
  { name: 'channel-page-links', on: touch, run: (st) => channelPage(st, 'Links', '.find-row') },
  { name: 'channel-page-files', on: touch, run: (st) => channelPage(st, 'Files', '.find-row') },
  { name: 'services', run: async (st) => { await list(st); await press(st, st.p.locator('.machines-button')); await press(st, st.p.locator('.machines-panel').getByRole('tab', { name: 'Services' })); await st.p.locator('.service-broken').first().waitFor() } },
  { name: 'services-unit', run: async (st) => { await list(st); await press(st, st.p.locator('.machines-button')); await press(st, st.p.locator('.machines-panel').getByRole('tab', { name: 'Services' })); await st.p.locator('.service-broken').first().waitFor(); await press(st, st.p.locator('.side-panel').getByText('price-feed').first()); await st.p.waitForTimeout(400) } },
  { name: 'scheduled', run: async (st) => { await routines(st); await list(st); await press(st, st.p.locator('.agents-button')); await press(st, st.p.locator('.agents-panel').getByRole('tab', { name: 'Scheduled' })); await st.p.getByText('Post the morning summary').first().waitFor() } },
  { name: 'workspace-page', run: (st) => workspace(st) },
  { name: 'workspace-files', run: async (st) => { await workspace(st); await press(st, st.p.locator('.workspace-pop .wsp-title')); await st.p.locator('.sheet-layer').getByText('Rollout notes').waitFor() } },
  { name: 'workspace-doc', run: async (st) => { await workspace(st); await press(st, st.p.locator('.workspace-pop .wsp-title')); await press(st, st.p.locator('.sheet-layer').getByText('Rollout notes')); await st.p.locator('.workspace-pop table').first().waitFor() } },
  { name: 'agents-waiting', run: async (st) => { await list(st); await press(st, st.p.locator('.agents-button')); await press(st, st.p.locator('.agents-panel').getByRole('tab', { name: /^Waiting/ })); await st.p.locator('.agents-panel .ov-item').first().waitFor() } },
  { name: 'voice-room', run: async (st) => { await st.p.routeWebSocket(/\/client\/voice/, () => {}); await open(st, `#/c/${st.s.lounge.id}`); await st.p.getByRole('button', { name: 'Join voice' }).waitFor() } },
  // Settings.
  { name: 'settings', run: (st) => settings(st) },
  ...SETTINGS.map((section): Scene => ({ name: `settings-${slug(section)}`, run: (st) => settings(st, section) })),
  { name: 'server-settings', on: (size) => size.kind !== 'phone', run: (st) => settings(st, undefined, true) },
  ...SERVER_SETTINGS.map((section): Scene => ({ name: `server-settings-${slug(section)}`, run: (st) => settings(st, section, true) })),
  // Before the app: no hub, and no session.
  { name: 'unreachable', run: async (st) => { await st.p.route('**/client/auth/status', (r) => r.abort()); await st.p.goto(`${st.f.origin}/`); await st.p.getByRole('heading', { name: "Can't reach the hub" }).waitFor() } },
  { name: 'sign-in', signedOut: true, run: async (st) => { await st.p.goto(`${st.f.origin}/`); await st.p.getByLabel('Pairing code').waitFor() } },
]

// ---- The content every scene reads: written once, at set times before NOW ----

// While the hub is started and filled, its clock moves on a millisecond each time it is read, from
// the moment `at` set: two things made one after the other are never made in the same millisecond,
// where the order of their ids would fall to random bits (a person's and a bot's id, two channels'
// last messages). Held still at NOW for the scenes.
let clock = NOW
const at = (ago: number) => vi.setSystemTime((clock = NOW - ago))
function ticking(on: boolean) {
  const fake = Date as unknown as { now(): number; held?: () => number }
  if (on && !fake.held) {
    fake.held = fake.now
    fake.now = () => { vi.setSystemTime(++clock); return clock }
  } else if (!on && fake.held) {
    fake.now = fake.held
    delete fake.held
  }
}
const unit = (id: string, extra: Record<string, unknown> = {}) => ({ Id: id, Description: '', LoadState: 'loaded', ActiveState: 'active', SubState: 'running', Result: 'success', MainPID: 4100, NRestarts: 0, FragmentPath: path.join(os.homedir(), '.config/systemd/user', id), WorkingDirectory: '', UnitFileState: 'enabled', ActiveEnterTimestamp: new Date(NOW - 3 * HOUR).toISOString(), InactiveEnterTimestamp: '', ExecMainStartTimestamp: '', Triggers: '', ...extra })
// A picture of one colour and a second of sound, so the scenes need no files.
const HUES: Array<[number, number, number]> = [[0, 170, 220], [230, 120, 60], [60, 190, 120], [220, 200, 70], [200, 80, 110], [90, 120, 230], [140, 140, 150]]
function solid(width: number, height: number, [r, g, b]: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const head = Buffer.alloc(4), crc = Buffer.alloc(4)
    head.writeUInt32BE(data.length)
    crc.writeUInt32BE(zlib.crc32(body))
    return Buffer.concat([head, body, crc])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())])
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk('IEND', Buffer.alloc(0))])
}
function tone(): Buffer {
  const n = 8000, out = Buffer.alloc(44 + n * 2)
  out.write('RIFF', 0); out.writeUInt32LE(36 + n * 2, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22)
  out.writeUInt32LE(8000, 24); out.writeUInt32LE(16000, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) out.writeInt16LE(Math.round(Math.sin(i / 4) * 8000), 44 + i * 2)
  return out
}
const FOOTER = '-# *kimaki ⋅ main ⋅ 2m 30s ⋅ 12% ⋅ claude-opus-5-5*'

async function seed(f: Fold) {
  const { hub, demo, owner } = f
  const me = `<@${owner}>`
  const guild: Guild = demo.kimaki.guild
  const parent = demo.kimaki.parentId!
  const say = (channelId: string, content: string) => hub.twin.simulateUserMessage({ channelId, userId: owner, content })
  const png = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))

  at(3 * DAY)
  const gallery = (await guild.channels.create({ name: 'gallery', type: ChannelType.GuildText, parent, topic: 'Every kind of message' })) as TextChannel
  const alerts = (await guild.channels.create({ name: 'alerts', type: ChannelType.GuildText, parent })) as TextChannel
  await say(gallery.id, 'Where does the importer stand? A short summary is enough.')
  at(3 * DAY - 2 * MIN)
  await gallery.send(['## Importer', 'Two of three steps are **done**; the last one waits on `schema.sql`. In *short*:', '- the reader handles ~~CSV~~ and JSON', '- the writer is behind a flag', '1. canary on Monday', '2. everyone on Friday', '> Nothing reads from the new table yet.', '```ts', 'export const rows = (file: string) => parse(read(file)).filter((row) => row.id !== null)', '```', '| Step | When | Owner |', '| --- | --- | --- |', '| canary | Monday | build |', '| half | Wednesday | build |', '| all | Friday | release |', FOOTER].join('\n'))
  at(2 * DAY)
  await gallery.send({ embeds: [{ title: 'Edition preview', description: 'Check the margins before the release note goes out.', color: 0xf59e0b, fields: [{ name: 'Pages', value: '12', inline: true }, { name: 'Words', value: '3,480', inline: true }], footer: { text: 'Preview build' } }] })
  at(2 * DAY - 5 * MIN)
  const picture = await gallery.send({ content: 'The harbour at dawn', files: [new AttachmentBuilder(png, { name: 'harbour.png' })] })
  await gallery.send({ content: 'Two more from the pier', files: [new AttachmentBuilder(png, { name: 'pier.png' }), new AttachmentBuilder(png, { name: 'gulls.png' })] })
  await gallery.send({ content: 'The release notes', files: [new AttachmentBuilder(Buffer.from('notes'), { name: 'release-notes.pdf' })] })
  await gallery.send('The flamingo docs: https://example.com/flamingo')
  at(1 * DAY)
  const asked = await say(gallery.id, 'Is the flamingo migration finished?')
  at(1 * DAY - 3 * MIN)
  const reply = await gallery.send({ content: 'The flamingo migration finished overnight. ||No rows were lost.||', reply: { messageReference: asked.id } })
  await reply.react('👍')
  await reply.react('🎉')
  await reply.pin()
  await gallery.send({ flags: 32768, components: [{ type: 17, accent_color: 0xf59e0b, components: [{ type: 10, content: '`pnpm test` still fails in **one** file. The tests for this change pass.' }] }] } as never)
  await gallery.send({ content: '**Question:** Which branch should the release go out from?', components: [{ type: 1, components: [{ type: 2, style: 1, label: 'main', custom_id: 'main' }, { type: 2, style: 2, label: 'next', custom_id: 'next' }, { type: 2, style: 3, label: 'Approve', custom_id: 'approve' }, { type: 2, style: 4, label: 'Cancel', custom_id: 'cancel' }] }] } as never)
  at(5 * HOUR)
  const starter = await say(gallery.id, 'Track the importer rollout in a thread')
  const rollout = await gallery.threads.create({ name: 'Importer rollout', startMessage: starter.id })
  at(5 * HOUR - 1 * MIN)
  await rollout.send(`The canary is out.\n${FOOTER}`)
  at(3 * HOUR)
  await say(gallery.id, 'Thanks. Two lines in a row from me now,')
  await say(gallery.id, 'so the second one sits under the first without a head.')
  await gallery.send(`A longer answer, so a line wraps on every screen: the reader was moved behind the flag, the writer was not, and the table that both will share has its indexes but no rows yet, which is why nothing reads from it.\n${FOOTER}`)

  // A thread whose agent is at work, one with long jobs, one with a Workspace, and a voice room.
  at(90 * MIN)
  const asks = async (name: string, ask: string, answer: string) => {
    const first = await say(gallery.id, ask)
    const thread = await gallery.threads.create({ name, startMessage: first.id })
    await thread.send(answer)
    return thread
  }
  const working = await asks('Speed up cold start', 'Cold start takes four seconds. Find out where the time goes.', `Most of it is the plugin scan: 2.3 s of the 4.1 s.\n${FOOTER}`)
  await say(working.id, 'Good. Defer the plugin scan until the first command needs it.')
  const jobs = await asks('Fetch the models', 'Download the three models for the benchmark.', 'Started the downloads.')
  const job = (id: string, body: Record<string, unknown>) => fetch(`${f.origin}/hub/jobs/${jobs.id}/${id}`, { method: 'PUT', headers: { authorization: `Bot ${demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => (r.ok ? r : Promise.reject(new Error(`job ${id}: ${r.status}`))))
  await job('models', { label: 'Model downloads', value: 33.2, max: 304.5, unit: 'GB', detail: '8 files', message_id: (await jobs.send('**Model downloads** · 33.2 of 304.5 GB')).id })
  await job('build', { label: 'Release build', detail: 'linking', message_id: (await jobs.send('**Release build** · running')).id })
  await job('index', { label: 'Index rebuild', value: 40, max: 100, unit: '%', message_id: (await jobs.send('**Index rebuild** · 40%')).id })
  await job('index', { state: 'stalled' })
  await job('tests', { label: 'Test run', value: 10, max: 10, unit: 'files', message_id: (await jobs.send('**Test run** · 10 of 10')).id })
  await job('tests', { state: 'done' })
  await job('deploy', { label: 'Deploy', detail: 'uploading', message_id: (await jobs.send('**Deploy** · uploading')).id })
  await job('deploy', { state: 'failed', error: 'out of disk space' })
  const work = await asks('Ship the importer', 'Build a dashboard for the importer rollout.', 'Building the deploy dashboard.')
  await waitFor(() => hub.sessions.summaryOf(work.id)?.machine)
  const put = (id: string, body: string, headers: Record<string, string>) => fetch(`${hub.localUrl}/hub/workspace/${work.id}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${demo.credential}`, ...headers }, body }).then((r) => (r.ok ? r : Promise.reject(new Error(`workspace ${id}: ${r.status}`))))
  await put('rollout-notes', ['# Rollout notes', '', 'The importer goes out in **three** steps.', '', '| Step | When |', '| --- | --- |', '| canary | Monday |', '| all | Friday |'].join('\n'), { 'content-type': 'text/markdown', 'x-ws-kind': 'doc', 'x-ws-title': encodeURIComponent('Rollout notes') })
  await put('deploy-dash', fs.readFileSync(path.resolve(import.meta.dirname, '../web/workspace-kit/sample.html'), 'utf8'), { 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': encodeURIComponent('Deploy dashboard') })
  await work.send(`The dashboard is in the Workspace.\n${FOOTER}`)
  const lounge = await guild.channels.create({ name: 'lounge', type: ChannelType.GuildVoice, parent })
  const forum = await guild.channels.create({ name: 'ideas', type: ChannelType.GuildForum, parent })
  await forum.threads.create({ name: 'Dark mode for the docs', message: { content: 'Too bright at night.' } })
  await forum.threads.create({ name: 'Pin threads to the top', message: { content: 'So the important ones stay in view.' } })

  // Every way an agent writes: code, a diff, status rows, relayed prompts and tool lines, cards, every mark of markdown, then a failed turn.
  at(80 * MIN)
  const formats = await asks('Every kind of answer', 'Show me every kind of answer you can write.', ['Run finished in ses_' + 'x'.repeat(26) + ' after 13m 15s, 311213 tokens. Wrote `x` to web/src/styles.css at 9f4ab0c, mode=fast.', '```ts', 'export async function load(id: string): Promise<number> {', '  // fetch it once', "  const res = await fetch(`/api/${id}`, { method: 'GET' })", '  return res.ok ? 42 : null', '}', '```', '```diff', '@@ -1,2 +1,2 @@', '-const a = 1', '+const a = 2', '```'].join('\n'))
  await formats.send(['💭 _Checking the logs before the deploy._', '🗣️ Give me a sec, two builds are queued.', '🔧 `pnpm test` in web → 134 passed (694 ms)', '✅ build passed in 27.3s', '⚠️ cache was cold', '⛔ deploy cancelled', '✋ waiting for review'].join('\n'))
  await formats.send(['┣ shell _Build the docs site_', '┣ general **Tidy the changelog** (background)'].join('\n'))
  await formats.send(['Now the composer tools.', '-# » **CLI:** Progress from the other thread:', '-# - **Search is live** (commit `abc1234`, tests in `tests/search.test.ts`). Results keep their ids.', '-# - **Sync is running now** for two servers.'].join('\n'))
  at(70 * MIN)
  await formats.send({ flags: 32768, components: [{ type: 17, accent_color: null, components: [{ type: 10, content: '**Pipeline** web\n**Runs** 212\n**Median** 4.1 min\n**Cache hits** **81%**' }, { type: 14, spacing: 1, divider: true }, { type: 10, content: '**Pipeline** api\n**Runs** 148\n**Median** 6.0 min\n**Cache hits** 74%' }] }] } as never)
  await formats.send({ flags: 32768, components: [{ type: 17, accent_color: 3900150, components: [{ type: 10, content: '## My suggestion\nShip the cache change on Monday.' }] }] } as never)
  const seconds = Math.floor(NOW / 1000)
  await formats.send(['# Heading one', 'Plain **bold** *italic* __underline__ ~~strike~~ ||spoiler|| `inline code` and [a masked link](https://example.com/very/long/path).', '## Heading two', `Mentions: <@123456789012345678> <@&123456789012345679> <#${gallery.id}> @everyone </model:123456789012345680> <id:customize>`, `Times: <t:${seconds - 300}:R> · <t:${seconds}:t> · <t:${seconds}:D> · <t:${seconds}:f>`, '### Heading three', '- one', '  - nested', '1. first', '2. second', '> quoted line with `code`', '-# subtext with **bold**'].join('\n'))
  await formats.send(['Fixed. Why it did not show:', '', '<callout accent="#3b82f6">', '## Why % was missing', 'The list endpoint only returns the **top 100**.', '</callout>', '', FOOTER].join('\n'))
  await formats.send('🎉🔥')
  await formats.send({ content: '× OpenCode model.default failed', components: [{ type: 1, components: [{ type: 2, style: 2, label: 'Retry', custom_id: 'retry' }] }] } as never)
  // An agent asking leave: one answered, one still open.
  const approvals = await asks('Revoke the old laptop', 'Revoke the old laptop and remove its user.', '⚠️ **Permission Required**\n**Type:** `bash`\n**Pattern:** `vocorum people remove sam`\n❌ Permission **rejected**')
  await approvals.send({ content: '⚠️ **Permission Required**\n**Type:** `bash`\n**Pattern:** `vocorum devices revoke laptop`', components: [{ type: 1, components: [{ type: 2, style: 3, label: 'Accept', custom_id: 'permission_once:x' }, { type: 2, style: 3, label: 'Accept Always', custom_id: 'permission_always:x' }, { type: 2, style: 2, label: 'Deny', custom_id: 'permission_reject:x' }] }] } as never)
  // Pictures and files: a rich embed, mosaics of three and five, a hidden picture, sound, a text file, an archive, an edited line.
  at(60 * MIN)
  const shade = (w: number, h: number, rgb: [number, number, number]) => `data:image/png;base64,${solid(w, h, rgb).toString('base64')}`
  const photo = (n: number, w = 480, h = 320) => new AttachmentBuilder(solid(w, h, HUES[n % HUES.length]!), { name: `photo-${n + 1}.png` })
  const media = await asks('Pictures and files', 'Post the pictures and the files from the launch.', 'Here they are.')
  await media.send({ content: 'Deploy report', embeds: [{ color: 0x00d2ff, url: 'https://example.com/deploys/42', title: 'Deploy #42 finished', description: 'Shipped to the hub. `pnpm build` took 41s.', author: { name: 'Workstation CI', icon_url: shade(48, 48, HUES[0]!) }, thumbnail: { url: shade(160, 160, HUES[1]!) }, fields: [{ name: 'Branch', value: 'main', inline: true }, { name: 'Commit', value: '`a28d15b`', inline: true }, { name: 'Notes', value: 'Containers render as cards.' }], image: { url: shade(800, 400, HUES[2]!) }, footer: { text: 'ci', icon_url: shade(40, 40, HUES[3]!) }, timestamp: new Date(NOW - 60 * MIN).toISOString() }] })
  await media.send({ content: 'One picture', files: [photo(0, 900, 600)] })
  await media.send({ content: 'Three of them', files: [photo(1), photo(2), photo(3)] })
  await media.send({ content: 'Five for the mosaic', files: [0, 1, 2, 3, 4].map((i) => photo(i + 2)) })
  await media.send({ content: 'Hidden one', files: [new AttachmentBuilder(solid(480, 320, HUES[5]!), { name: 'SPOILER_photo.png' })] })
  const code = Array.from({ length: 24 }, (_, i) => (i % 5 === 0 ? `// step ${i}` : `export const value${i} = await load('item-${i}')`)).join('\n')
  await media.send({ content: 'Files', files: [new AttachmentBuilder(tone(), { name: 'voice-note.wav' }), new AttachmentBuilder(Buffer.from(code), { name: 'loader.ts' }), new AttachmentBuilder(Buffer.alloc(48_213, 7), { name: 'release-build.zip' })] })
  await (await media.send('Fixed the tipo in that last note')).edit('Fixed the typo in that last note')
  // The two jobs still running report at NOW, the moment every page is held at: "updated 0 s ago", always.
  // They take a day to go stale: the hub's stall watch counts real time, which the held clock does not stop.
  at(0)
  await job('models', { value: 33.2, stale_after_s: 86_400 })
  await job('build', { detail: 'linking', stale_after_s: 86_400 })

  // Unread, and a mention: never opened by any scene, so they stay as they are.
  at(2 * HOUR)
  await demo.website.send('Deployed the docs site again.')
  await alerts.send(`${me} the deploy needs your login`)
  const friends = await hub.store.addGuild('Friends')
  await hub.reload()
  const friendsGeneral = (await hub.twin.prisma.channel.findMany({ where: { guildId: friends.id, type: 0 } }))[0]!.id
  await hub.twin.simulateUserMessage({ channelId: friendsGeneral, userId: demo.bot.user!.id, content: `${me} are you around tonight?` })

  at(0)
  await hub.search.flush()
  await hub.events.flush()
  const unread = new Set([demo.website.id, alerts.id, friendsGeneral])
  const channels = await hub.twin.prisma.channel.findMany({ select: { id: true, lastMessageId: true } })
  await hub.store.markRead(owner, channels.flatMap((c): Array<[string, string]> => (c.lastMessageId && !unread.has(c.id) ? [[c.id, c.lastMessageId]] : [])))
  for (const c of channels) await hub.sessions.recompute(c.id).catch(() => {})
  await hub.sessions.services.poll()
  return { gallery, alerts, rollout: rollout as ThreadChannel, working: working as ThreadChannel, jobs: jobs as ThreadChannel, work: work as ThreadChannel, formats: formats as ThreadChannel, approvals: approvals as ThreadChannel, media: media as ThreadChannel, lounge, forum, picture: picture as Message, reply: reply as Message }
}

// ---- Coverage: which rules of which stylesheet the scenes exercised ----

type Rule = { start: number; end: number; selector: string; within: string }
// The index of the "}" that closes the "{" at `open`, past strings.
function closing(css: string, open: number): number {
  let depth = 0
  for (let i = open; i < css.length; i++) {
    const c = css[i]
    if (c === '"' || c === "'") { for (i++; css[i] !== c; i++) if (css[i] === '\\') i++ }
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return i
  }
  return css.length - 1
}
// The blocks of a sheet at one depth: [where it starts, its "{", its "}"].
function blocks(css: string, from: number, to: number): Array<[number, number, number]> {
  const found: Array<[number, number, number]> = []
  for (let i = from; i < to; ) {
    const open = css.indexOf('{', i), semi = css.indexOf(';', i)
    if (open < 0 || open >= to) break
    // A statement with no block (@import, @charset).
    if (css[i] === '@' && semi >= 0 && semi < open) { i = semi + 1; continue }
    const close = closing(css, open)
    found.push([i, open, close])
    i = close + 1
  }
  return found
}
// Every style rule of a sheet with the conditions it stands in. @keyframes, @font-face and @property hold none.
function styleRules(css: string, from = 0, to = css.length, within = ''): Rule[] {
  return blocks(css, from, to).flatMap(([start, open, close]): Rule[] => {
    const prelude = css.slice(start, open).trim()
    if (!prelude.startsWith('@')) return [{ start, end: close + 1, selector: prelude, within }]
    return /^@(media|supports|container|layer|scope)\b/.test(prelude) ? styleRules(css, open + 1, close, within ? `${within} ${prelude}` : prelude) : []
  })
}
// The build is one minified sheet with no mark of where a source file begins. Each source file is
// minified alone, the way the build minifies the whole, and its first blocks are looked for in the
// build from where the file before it ended: the files are in stylesheets.ts's order, so each one's
// rules are the stretch from its first block to the next file's.
async function sourceFiles(built: string): Promise<Array<{ file: string; start: number; found: boolean; rules: number }>> {
  const dir = path.resolve(import.meta.dirname, '../web/src')
  const listed = [...fs.readFileSync(path.join(dir, 'stylesheets.ts'), 'utf8').matchAll(/^import\s+'\.\/([\w/-]+\.css)'/gm)].map((m) => m[1]!)
  const files: Array<{ file: string; start: number; found: boolean; rules: number }> = []
  let expected = 0
  for (const file of listed) {
    const alone = (await transform(fs.readFileSync(path.join(dir, file), 'utf8'), { loader: 'css', minify: true, target: 'es2022' })).code.trim()
    let start = -1, before = 0
    for (const [from, , close] of blocks(alone, 0, alone.length).slice(0, 6)) {
      const at = built.indexOf(alone.slice(from, close + 1), Math.max(0, expected - 200))
      // Only where the file is expected: the same block further on belongs to another file.
      if (at >= 0 && Math.abs(at - before - expected) < 4000) { start = Math.max(0, at - before); break }
      before = close + 1
    }
    files.push({ file, start: start < 0 ? expected : start, found: start >= 0, rules: styleRules(alone).length })
    expected = (start < 0 ? expected : start) + alone.length
  }
  return files
}
// The first selector of a list, past the commas inside :is() and :not().
function firstOf(selectors: string): string {
  for (let i = 0, depth = 0; i < selectors.length; i++) {
    if (selectors[i] === '(' || selectors[i] === '[') depth++
    else if (selectors[i] === ')' || selectors[i] === ']') depth--
    else if (selectors[i] === ',' && depth === 0) return selectors.slice(0, i)
  }
  return selectors
}
async function writeCoverage() {
  // Runs into one folder add up (a full run in halves, SIZES=...): what an earlier one exercised is kept.
  const raw = path.join(out!, 'coverage-used.json')
  const before = fs.existsSync(raw) ? (JSON.parse(fs.readFileSync(raw, 'utf8')) as Record<string, { length: number; used: Array<[number, number]> }>) : {}
  for (const [file, sheet] of covered) {
    const old = before[file.replace(/-[\w-]{8}\.css$/, '.css')]
    if (old?.length === sheet.text.length) for (const [from, to] of old.used) sheet.used.fill(1, from, to)
  }
  const runs = (used: Uint8Array) => { const list: Array<[number, number]> = []; for (let i = 0; i < used.length; i++) if (used[i] && !used[i - 1]) { let j = i; while (used[j]) j++; list.push([i, j]) } return list }
  fs.writeFileSync(raw, JSON.stringify(Object.fromEntries([...covered].map(([file, sheet]) => [file.replace(/-[\w-]{8}\.css$/, '.css'), { length: sheet.text.length, used: runs(sheet.used) }]))))
  const main = [...covered].find(([file]) => /\/assets\/index-[\w-]+\.css$/.test(file))
  if (!main) return
  const [, { text, used }] = main
  const dumped = fs.readdirSync(out!).filter((f) => f.endsWith('.json.gz'))
  const files = await sourceFiles(text)
  const rules = styleRules(text).map((rule) => ({ ...rule, used: used[rule.start + Math.min(2, rule.end - rule.start - 1)] === 1 }))
  const fileOf = (at: number) => { let i = 0; while (i + 1 < files.length && files[i + 1]!.start <= at) i++; return i }
  const per = files.map((f) => ({ ...f, total: 0, used: 0, unused: [] as Array<{ selector: string; within: string; bytes: number }> }))
  for (const rule of rules) {
    const f = per[fileOf(rule.start)]!
    f.total++
    if (rule.used) f.used++
    else f.unused.push({ selector: rule.selector, within: rule.within, bytes: rule.end - rule.start })
  }
  // A group: the rules of one file whose subject (the last compound of the first selector) starts with the same class.
  const groups = new Map<string, { file: string; name: string; rules: number; bytes: number; examples: string[] }>()
  const states = new Map<string, number>(), conditions = new Map<string, number>()
  for (const f of per) for (const rule of f.unused) {
    const first = firstOf(rule.selector)
    const subject = first.replace(/\([^()]*\)/g, '').split(/[\s>+~]+/).at(-1) ?? first
    const name = /\.[\w-]+/.exec(subject)?.[0] ?? /^[a-z][\w-]*/.exec(subject)?.[0] ?? subject
    const key = `${f.file} ${name}`
    const g = groups.get(key) ?? { file: f.file, name, rules: 0, bytes: 0, examples: [] }
    g.rules++
    g.bytes += rule.bytes
    if (g.examples.length < 4) g.examples.push(rule.within ? `${first} (${rule.within})` : first)
    groups.set(key, g)
    for (const state of new Set(rule.selector.match(/:(hover|active|focus-visible|focus-within|focus|disabled|checked|placeholder-shown|empty)\b|\[(disabled|aria-[\w-]+|data-[\w-]+)/g) ?? ['(no state in the selector)'])) states.set(state, (states.get(state) ?? 0) + 1)
    conditions.set(rule.within || '(no condition)', (conditions.get(rule.within || '(no condition)') ?? 0) + 1)
  }
  const largest = [...groups.values()].sort((a, b) => b.rules - a.rules || b.bytes - a.bytes)
  const total = per.reduce((n, f) => n + f.total, 0), usedTotal = per.reduce((n, f) => n + f.used, 0)
  const share = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '')
  const top = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `| \`${k}\` | ${v} |`)
  const other = [...covered].filter(([file]) => file !== main[0]).map(([file, sheet]) => { const all = styleRules(sheet.text); return `| ${file.replace(/-[\w-]{8}\.css$/, '.css')} (loaded when its surface opens) | ${all.length} | ${all.filter((r) => sheet.used[r.start + 2] === 1).length} | | |` })
  fs.writeFileSync(path.join(out!, 'coverage.json'), JSON.stringify({ scenes: scenes.map((sc) => sc.name), matrix: matrix.map((m) => `${m.size.id} ${m.theme}`), files: per.map(({ file, found, rules: inSource, total: inBuild, used: exercised, unused }) => ({ file, found, inSource, inBuild, exercised, unused })) }, null, 1))
  fs.writeFileSync(path.join(out!, 'coverage.md'), [
    '# CSS rules the style snapshot exercised',
    '',
    `${new Set(dumped.map((f) => f.split('.')[0])).size} scenes in ${dumped.length} dumps (every dump in this folder). A rule counts as exercised when it matched an element in any of them (Chromium's rule usage, Playwright's CSS coverage); a rule no scene exercised is one a clean diff proves nothing about.`,
    '',
    `How a rule was traced to its file: the build is one minified sheet with no mark of its sources, so each file of stylesheets.ts was minified alone and its first block looked for in the build where the file before it ended (${per.filter((f) => f.found).length} of ${per.length} files found that way; the rest begin where the one before ended). "In the file" counts the style rules of the file minified alone: where it differs from "In the build", the build merged or dropped rules there.`,
    '',
    `**${usedTotal} of ${total} style rules exercised (${share(usedTotal, total)}).** @keyframes, @font-face and @property hold no style rule and are not counted.`,
    '',
    '| Stylesheet | In the file | In the build | Exercised | Not exercised | Share |',
    '|---|---:|---:|---:|---:|---:|',
    ...per.map((f) => `| ${f.file}${f.found ? '' : ' (start estimated)'} | ${f.rules} | ${f.total} | ${f.used} | ${f.total - f.used} | ${share(f.used, f.total)} |`),
    ...other,
    '',
    '## The 30 largest groups no scene exercised',
    '',
    'A group: the rules of one file whose subject starts with the same class. Add a scene for a group to bring it under the proof.',
    '',
    '| # | Group | Stylesheet | Rules | Bytes | For example |',
    '|---:|---|---|---:|---:|---|',
    ...largest.slice(0, 30).map((g, i) => `| ${i + 1} | \`${g.name}\` | ${g.file} | ${g.rules} | ${g.bytes} | ${g.examples.map((e) => `\`${e.replace(/\|/g, '\\|')}\``).join('; ')} |`),
    '',
    '## What the rules no scene exercised wait for',
    '',
    '| State or attribute in the selector | Rules |',
    '|---|---:|',
    ...top(states, 14),
    '',
    '| Condition around the rule | Rules |',
    '|---|---:|',
    ...top(conditions, 14),
    '',
  ].join('\n'))
}

// ---- The run ----

let folds: Array<{ f: Fold; s: Seed }> = []
const free: Array<{ f: Fold; s: Seed }> = []
const waiting: Array<(fold: { f: Fold; s: Seed }) => void> = []
const take = () => (free.length ? Promise.resolve(free.pop()!) : new Promise<{ f: Fold; s: Seed }>((resolve) => waiting.push(resolve)))
const give = (fold: { f: Fold; s: Seed }) => (waiting.length ? waiting.shift()!(fold) : free.push(fold))
const scenes = SCENES.filter((scene) => !onlyScenes || onlyScenes.test(scene.name))
const totals = { dumps: 0, elements: 0, values: 0, bytes: 0, started: 0, left: 0 }
const failed: string[] = []
const mutations = new Map<string, number>()
const covered = new Map<string, { text: string; used: Uint8Array }>()

beforeAll(async () => {
  if (!on) return
  fs.mkdirSync(out!, { recursive: true })
  totals.started = performance.now()
  process.env['TZ'] = 'UTC'
  // The hub machine's services, stood in for: healthy ones, a failed one and a timer.
  const state = path.join(fs.mkdtempSync(path.join(process.env['TMPDIR'] ?? os.tmpdir(), 'style-snapshot-')), 'systemctl.json')
  process.env['FAKE_SYSTEMCTL_STATE'] = state
  process.env['VOCORUM_SYSTEMCTL'] = path.resolve(import.meta.dirname, 'fake-systemctl.mjs')
  fs.writeFileSync(state, JSON.stringify({ units: [unit('web-api.service', { Description: 'Web API on :8787' }), unit('price-feed.service', { Description: 'Price watcher', ActiveState: 'failed', SubState: 'failed', Result: 'exit-code', MainPID: 0 }), unit('indexer.service'), unit('backfill.service', { ActiveState: 'inactive', SubState: 'dead', MainPID: 0 }), unit('nightly.timer', { Description: 'Nightly re-index', SubState: 'waiting', Triggers: 'nightly.service', next: (NOW + 2 * HOUR) * 1000 }), unit('nightly.service', { Description: 'Nightly re-index', ActiveState: 'inactive', SubState: 'dead', MainPID: 0 })] }))
  vi.useFakeTimers({ toFake: ['Date'] })
  ticking(true)
  const workers = Math.max(1, Math.min(Number(process.env['STYLE_WORKERS'] ?? 3), matrix.length))
  for (let i = 0; i < workers; i++) {
    at(26 * HOUR)
    const f = await startFold()
    // The hub's own check for a newer version, a minute after it starts: the Updates section would
    // then name this tree's commit and when it was checked.
    f.hub.updates.stop()
    folds.push({ f, s: await seed(f) })
  }
  ticking(false)
  at(0)
  free.push(...folds)
}, 600_000)

afterAll(async () => {
  if (!on) return
  for (const { f } of folds) await f.stop()
  vi.useRealTimers()
  if (withCoverage) await writeCoverage()
  const seconds = Math.round((performance.now() - totals.started) / 1000)
  // One line per run: runs into one folder add up.
  const run = { scenes: scenes.map((s) => s.name), matrix: matrix.map((m) => `${m.size.id} ${m.theme}`), left: totals.left, dumps: totals.dumps, elements: totals.elements, values: totals.values, bytes: totals.bytes, seconds, failed, writes: Object.fromEntries(mutations) }
  const file = path.join(out!, 'summary.json')
  const runs = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as { runs: unknown[] }).runs : []
  fs.writeFileSync(file, JSON.stringify({ runs: [...runs, run] }, null, 1))
  console.log(`style snapshot: ${totals.dumps} dumps${totals.left ? ` (${totals.left} left for a resumed run)` : ''}, ${totals.elements} elements, ${totals.values} values, ${(totals.bytes / 1e6).toFixed(1)} MB, ${seconds} s${failed.length ? `, ${failed.length} failed` : ''} -> ${out}`)
})

async function shoot(f: Fold, s: Seed, scene: Scene, size: Size, theme: string): Promise<string | null> {
  const name = `${scene.name}.${size.id}.${theme}`
  const p = await f.page({ width: size.width, height: size.height }, { ...(theme !== 'vocorum' && { theme }), ...scene.storage }, { touch: size.touch, windows: Boolean(scene.windows) })
  // A loaded machine is slow, not wrong: each step waits longer than the kit's ten seconds. A scene
  // that still has not finished in two and a half minutes waits on something that has no limit of
  // its own (a page that does not answer): its window is closed, which ends the wait, and it fails.
  p.setDefaultTimeout(30_000)
  let stuck = false
  const watchdog = setTimeout(() => {
    stuck = true
    void p.screenshot({ path: path.join(out!, `FAILED-${name}.png`), timeout: 5000 }).catch(() => {}).finally(() => void p.context().close().catch(() => {}))
  }, 150_000)
  try {
    const cdp = await p.context().newCDPSession(p)
    if (size.insets) await cdp.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { ...size.insets, topMax: size.insets.top, bottomMax: size.insets.bottom } } as never)
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'UTC' })
    await p.clock.setFixedTime(NOW)
    if (scene.signedOut) await p.context().clearCookies()
    for (const held of HELD_BACK) await p.route(held, (r) => (r.request().method() === 'GET' ? r.continue() : r.fulfill({ status: 204 })))
    await p.route(() => true, (r) => (r.request().method() === 'DELETE' ? r.fulfill({ status: 204 }) : r.fallback()))
    const busy = new Set<Request>()
    let quietSince = performance.now()
    p.on('request', (r) => {
      const write = `${scene.name}: ${r.method()} ${new URL(r.url()).pathname.replace(/\d{15,20}/g, 'ID')}`
      if (r.method() !== 'GET' && !HELD_BACK.some((held) => held.test(r.url()))) mutations.set(write, (mutations.get(write) ?? 0) + 1)
      if (r.resourceType() !== 'eventsource') busy.add(r)
    })
    const done = (r: Request) => { busy.delete(r); quietSince = performance.now() }
    p.on('requestfinished', done)
    p.on('requestfailed', done)
    if (withCoverage) await p.coverage.startCSSCoverage({ resetOnNavigation: false })
    await scene.run({ p, cdp, f, s, size, phone: size.kind === 'phone', touch: size.touch })
    // A computer's pointer leaves the page. A touch screen keeps a hover where it was last tapped,
    // put back by the engine a moment after the tap or not, and a pointer outside the page does not
    // always take it away: there the pointer rests in the bottom right corner, the same place in
    // every scene, and what is hovered must be what lies under it.
    const rest = size.touch ? { x: size.width - 1, y: size.height - 1 } : null
    const away = async () => {
      await p.mouse.move(rest ? rest.x - 8 : -2, rest ? rest.y - 8 : -2)
      await p.mouse.move(rest?.x ?? -1, rest?.y ?? -1)
    }
    // '' when what is hovered is what lies under the pointer, else the two.
    const unsettled = () => p.evaluate((at) => {
      const name = (el: Element) => el.localName + [...el.classList].slice(0, 2).map((c) => '.' + c).join('')
      const hovered = [...document.querySelectorAll(':hover')]
      const under: Element[] = []
      for (let el = at && document.elementFromPoint(at.x, at.y); el; el = el.parentElement) under.push(el)
      // Over a frame the page itself has nothing hovered: the hover is the frame's document's.
      const whole = hovered.length === under.length || (under[0]?.localName === 'iframe' && hovered.length === 0)
      return whole && hovered.every((el) => under.includes(el)) ? '' : `hovered ${hovered.map(name).join(' ')}; under the pointer ${under.map(name).join(' ')}`
    }, rest)
    // At rest: fonts loaded, nothing asked of the hub for a moment, nothing moving, and the same boxes twice.
    await p.evaluate(() => document.fonts.ready.then(() => undefined))
    if (!scene.pointer) {
      await p.waitForTimeout(300)
      await away()
    }
    let last = '', hover = ''
    for (const limit = performance.now() + 40_000; ;) {
      if (performance.now() > limit) throw new Error(`never came to rest (${busy.size} requests open, ${last}${hover && `, ${hover}`})`)
      if (!scene.pointer && (hover = await unsettled())) { await away(); last = ''; await p.waitForTimeout(120); continue }
      const idle = busy.size === 0 && performance.now() - quietSince > 250
      const rest = await p.evaluate(restOf)
      if (idle && rest === last) break
      last = rest
      await p.waitForTimeout(120)
    }
    const dump = await p.evaluate(dumpPage, { origin: f.origin, text: HELD.text })
    const body = await gzip(JSON.stringify({ v: 1, scene: scene.name, size: size.id, theme, viewport: [size.width, size.height], ...dump }), { level: 9 })
    // Whole or not at all: a run stopped while writing leaves no half file for a resumed run to trust.
    fs.writeFileSync(path.join(out!, `${name}.json.gz.part`), body)
    fs.renameSync(path.join(out!, `${name}.json.gz.part`), path.join(out!, `${name}.json.gz`))
    totals.dumps++
    totals.elements += dump.elements.length
    totals.bytes += body.length
    for (const el of dump.elements) totals.values += 4 + dump.props.length + dump.vars[el[3] as number]!.length / 2 + ((el[8] as unknown[] | undefined) ?? []).reduce<number>((n, x, i, all) => (i % 3 === 1 ? n + dump.props.length + dump.vars[all[i + 1] as number]!.length / 2 : n), 0)
    if (withShots) {
      fs.mkdirSync(path.join(out!, 'shots'), { recursive: true })
      await p.screenshot({ path: path.join(out!, 'shots', `${name}.png`) })
    }
    if (withCoverage) for (const sheet of await p.coverage.stopCSSCoverage()) {
      const file = new URL(sheet.url).pathname
      const entry = covered.get(file) ?? { text: sheet.text ?? '', used: new Uint8Array((sheet.text ?? '').length) }
      for (const range of sheet.ranges) entry.used.fill(1, range.start, range.end)
      covered.set(file, entry)
    }
  } catch (error) {
    if (stuck) return `${name}: still not done after 150 s (${String(error instanceof Error ? error.message : error).split('\n')[0]})`
    if (out) await p.screenshot({ path: path.join(out, `FAILED-${name}.png`) }).catch(() => {})
    return `${name}: ${String(error instanceof Error ? error.message : error).split('\n').slice(0, 2).join(' ')}`
  } finally {
    clearTimeout(watchdog)
    await p.context().close().catch(() => {})
  }
  return null
}

for (const { size, theme } of matrix)
  (on ? test.concurrent : test.skip)(`style snapshot: ${size.id}, ${theme}`, async () => {
    const fold = await take()
    const mine: string[] = []
    try {
      for (const scene of scenes) {
        if (scene.on && !scene.on(size)) continue
        if (resume && fs.existsSync(path.join(out!, `${scene.name}.${size.id}.${theme}.json.gz`))) continue
        if ((until && realNow() > until) || (minutes && performance.now() - totals.started > minutes * 60_000)) { totals.left++; continue }
        const error = await shoot(fold.f, fold.s, scene, size, theme)
        if (error) mine.push(error)
      }
    } finally {
      failed.push(...mine)
      give(fold)
    }
    expect(mine).toEqual([])
  }, 3_600_000)

