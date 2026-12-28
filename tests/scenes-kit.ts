// The app's surfaces, each opened as a person opens it, on a hub filled once with made-up content at set times:
// read by tests/style-snapshot.browser.test.ts (how each looks) and tests/leaps-walk.browser.test.ts (what leaps on it).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { AttachmentBuilder, ChannelType, type Guild, type Message, type TextChannel, type ThreadChannel } from 'discord.js'
import type { CDPSession, Locator, Page } from 'playwright-core'
import { vi } from 'vitest'
import { backToList, engine, startFold, type Fold } from './fold-kit.ts'
import { rewriteState, waitFor } from './helpers.ts'
import { drawAt, holdRow } from './hold-kit.ts'

export type Size = { id: string; width: number; height: number; touch: boolean; kind: 'desktop' | 'tablet' | 'phone'; insets?: { top: number; bottom: number } }
export const SIZES: Size[] = [
  { id: 'desktop', width: 1440, height: 900, touch: false, kind: 'desktop' },
  { id: 'tablet', width: 1376, height: 1032, touch: true, kind: 'tablet' },
  { id: 'tablet-portrait', width: 1032, height: 1376, touch: true, kind: 'tablet' },
  // An iPhone's status bar and home indicator, as the app's web view reports them.
  { id: 'phone-440', width: 440, height: 956, touch: true, kind: 'phone', insets: { top: 62, bottom: 34 } },
  { id: 'phone-390', width: 390, height: 844, touch: true, kind: 'phone' },
]

// ---- What is held still ----

// One moment for the hub's clock and every page's: a Wednesday afternoon. Everything the scenes show
// was written at a set time before it, so no age, clock or date in any box depends on when the run is.
export const NOW = Date.UTC(2026, 11, 9, 14, 7, 12)
export const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR

// What a scene would write to the hub and must not, answered in the page instead: the scenes after it
// would open on other unread marks and Workspace dots. Any other write is counted in summary.json.
export const HELD_BACK = [/\/client\/read$/, /\/workspace\/[^/]+\/seen$/]
// And what no scene may do to the hub the others share: a DELETE is answered in the page, always.

// Whether the page is at rest: what it has drawn where, what still moves, what has not loaded.
export function restOf(): string {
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

export type Seed = Awaited<ReturnType<typeof seed>>
type Stage = { p: Page; cdp: CDPSession; f: Fold; s: Seed; size: Size; phone: boolean; touch: boolean }
// `pointer`: the scene's state is where the pointer rests (a hover, a press); every other scene's pointer
// leaves the page before the dump, as a tap leaves a hover behind only for as long as the engine
// happens to keep it (styles/11-phone-stack.css drops transitions under *:hover).
export type Scene = { name: string; on?: (size: Size) => boolean; storage?: Record<string, string>; signedOut?: true; windows?: true; pointer?: true; /** What its hub tells where the tests' own has another state than it is given here (hub-gap.ts). */ says?: Record<string, unknown>; run: (stage: Stage) => Promise<unknown> }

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
  // WebKit's kit has no finger that stays down: the page is told of one.
  if (engine === 'webkit') {
    await holdRow(target, { held: () => opens.waitFor() })
    return p.waitForTimeout(500)
  }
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
  if (engine === 'webkit') {
    await drawAt(p, x, from, to)
    return p.waitForTimeout(400)
  }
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
    await backToList(stage.p)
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
  const by = { name, ...(typeof name === 'string' && { exact: true }) }
  const item = stage.p.getByRole('menuitem', by).or(stage.p.getByRole('alertdialog').getByRole('button', by)).first()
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
  const button = p.locator('.app > .chat .chat-header').getByRole('button', { name: /^Workspace/ })
  await (stage.size.kind === 'desktop' ? button.click() : button.tap())
  await p.locator('.workspace-pop .wsp-frame').waitFor()
  await p.frameLocator('.wsp-frame').locator('h1, h2').first().waitFor()
}
const desktop = (size: Size) => size.kind === 'desktop'
const touch = (size: Size) => size.touch
const routines = (stage: Stage) => stage.p.route('**/client/routines', (r) => r.fulfill({ json: { machines: [{ machine: 'workstation', updated_at: NOW - 5 * MIN, routines: [['r1', 'Post the morning summary', '0 9 * * 1-5 (UTC)', 'active'], ['r2', 'Re-index the docs', '30 2 * * * (UTC)', 'paused']].map(([id, prompt, schedule, status]) => ({ id, prompt, schedule, channel_id: stage.s.gallery.id, thread_id: null, agent: 'build', model: null, next_run: new Date(NOW + 19 * HOUR).toISOString(), status })) }] } }))

// A new hub: the start of its #general with the first steps, nobody there to answer, and this computer's setup as far as `at` says. Connect,
// Try again and Cancel go through as with a real one.
async function newHub(stage: Stage, at: Record<string, unknown> | null) {
  const { p, f } = stage
  const home = (await f.hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: f.hub.options.config.guildId, name: 'general', type: 0 } })).id
  let local: Record<string, unknown> = { computer: 'studio-pc', needs: { downloadMb: 190, diskMb: 600 }, gotMb: null, saved: null, ofMb: 190, here: true, machine: null, state: 'none', byHand: false, general: home, stage: null, failed: null, ...at }
  await p.route('**/client/setup/machine', (r) => {
    const method = r.request().method()
    if (method === 'POST') local = { ...local, state: 'setup', stage: 'install', failed: null, machine: 'studio-pc' }
    if (method === 'DELETE') local = { ...local, state: 'none', stage: null, failed: null, machine: null, gotMb: null, saved: null }
    return r.fulfill({ status: method === 'POST' ? 202 : 200, json: local })
  })
  await rewriteState(p, (state) => ({ ...state, first_steps: true, ...(at ? { machines: [], agent: 'none', general_agent: null, local_machine: local } : { general_agent: { channel_id: home, machine: state.machines[0] } }) }))
  await open(stage, `#/c/${home}`)
  await p.locator(at ? '.welcome-connect' : '.welcome-step').first().waitFor()
}
const NO_AGENT = { HOME_AGENT: { agent: 'none' }, MACHINES_UPDATE: [] }
// Computers of his: none added yet, a line of his that stands open, or one that came with it.
async function computers(stage: Stage, line: 'open' | null = null, came = false) {
  const { p, s } = stage
  const now = { line: line && { id: 'l1', made_on: 'my-phone', expires_at: NOW + 30 * MIN, asking: null }, added: came ? [{ name: 'laptop', system: 'Windows', at: NOW - MIN, connected: true, news: true }] : [] }
  await rewriteState(p, (state) => ({ ...state, features: [...new Set([...(state.features ?? []), 'full-access-v1', 'add-computer-v1'])], full_access: [], computers: now, hub_owner: true }))
  await p.route('**/client/computers**', (r) => {
    const at = new URL(r.request().url()).pathname, method = r.request().method()
    if (method === 'GET') return r.fulfill({ json: { ...now, reach: true, tailscale: true, again: ['tower'], confirm: false } })
    if (method === 'POST' && at.endsWith('/line')) return r.fulfill({ json: { id: 'l1', code: 'K7MPQ4', expires_at: NOW + 30 * MIN, unix: 'sh install.sh --join 100.64.0.9:47080/3f9a07c2', windows: 'install.ps1 -Join 100.64.0.9:47080/3f9a07c2' } })
    return r.fulfill({ status: 204 })
  })
  await list(stage, s.work.id)
}

// Passes: one a friend uses, one of a friend's. The hub of the tests has nothing to lock the small program in with.
async function passes({ p, s }: Stage) {
  await rewriteState(p, (state) => ({ ...state, features: [...new Set([...(state.features ?? []), 'passes-v1'])] }))
  const times = { made_at: NOW - 60 * MIN, unused_until: NOW + 600 * MIN, ends_at: NOW + 600 * MIN, used_at: NOW - MIN, ended_at: null, why: null }
  await p.route('**/client/passes', (r) => r.fulfill({ json: {
    on: true, switched: true, able: true, why: null, lends: null,
    passes: [{ id: 'p1', thread: s.work.id, name: 'Pier', calls: 'Robin', from: null, log: [], questions: [], ...times }],
    friends: [{ id: 'f1', name: 'Garden page', owner: 'Robin', state: 'open', why: null, chats: [], made_at: NOW - 60 * MIN, ends_at: NOW + 600 * MIN, ended_at: null, open: null }],
  } }))
}

const SETTINGS = ['My Account', 'Devices', 'Privacy', 'Secrets', 'Passes', 'Backup', 'Setup and health', 'Appearance', 'Accessibility', 'Notifications', 'Advanced', 'Updates']
const SERVER_SETTINGS = ['Overview', 'Channels', 'Roles', 'Members', 'Permissions']
const slug = (name: string) => name.toLowerCase().replace(/[^a-z]+/g, '-')

export const SCENES: Scene[] = [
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
    // The hub lost after the app drew: its live connection is cut and not taken again, and nothing answers. A hub that still
    // answers is near, and for half a minute nobody says otherwise.
    const live: Array<{ close(): Promise<void> }> = []
    let cut = false
    await st.p.routeWebSocket(/\/client\/events/, (ws) => { if (cut) return void ws.close(); live.push(ws); ws.connectToServer() })
    await chat(st, st.s.gallery.id)
    cut = true
    await st.p.route('**/client/**', (r) => r.abort())
    for (const ws of live) await ws.close()
    await st.p.locator('.offline-notice').waitFor()
  } },
  { name: 'focus-visible', on: desktop, run: async (st) => { await chat(st, st.s.gallery.id); for (let i = 0; i < 4; i++) await st.p.keyboard.press('Tab'); await st.p.locator(':focus-visible').first().waitFor() } },
  { name: 'pressed', on: desktop, pointer: true, run: async (st) => { await chat(st, st.s.gallery.id); const button = st.p.locator('.app > .chat .action-row .button', { hasText: 'Approve' }).first(); await centre(button); await button.hover(); await st.p.mouse.down() } },
  { name: 'chat-jobs', run: async (st) => { await chat(st, st.s.jobs.id); await st.p.locator('.job-card').first().waitFor() } },
  { name: 'message-hover', on: desktop, pointer: true, run: async (st) => { await chat(st, st.s.gallery.id); const m = st.p.locator('.app > .chat .message', { hasText: 'A longer answer' }).last(); await m.hover(); await m.locator('.message-actions').waitFor() } },
  { name: 'message-menu', run: (st) => messageMenu(st, 'A longer answer') },
  { name: 'message-delete', run: async (st) => { await messageMenu(st, 'so the second one sits'); await pick(st, /^Delete( Message)?$/); await st.p.getByText('Delete message?').first().waitFor() } },
  { name: 'message-edit', run: async (st) => { await messageMenu(st, 'so the second one sits'); await pick(st, 'Edit Message'); await st.p.locator('.message textarea, .message [contenteditable], .editing').or(st.p.getByText('Editing message', { exact: true })).first().waitFor() } },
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
  { name: 'slash-theme', run: async (st) => { await chat(st, st.s.gallery.id); await box(st).fill('/theme'); await st.p.locator('.slash-item', { hasText: 'theme' }).first().waitFor(); await box(st).press('Enter'); await st.p.locator('.vcard .panel-tabs').first().waitFor() } },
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
  { name: 'create-channel', run: async (st) => { await list(st); await press(st, st.p.locator('.side-title')); await press(st, st.p.locator('.sheet-item', { hasText: /^Create Channel$/i }).first()); await st.p.getByRole('dialog').waitFor() } },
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
  { name: 'pins', on: desktop, run: (st) => headerPanel(st, 'Pinned Messages', '.pin') },
  { name: 'notifications-menu', on: desktop, run: (st) => headerPanel(st, 'Notification Settings', '.sheet-layer .sheet') },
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
  // A new hub, its first agent, the sign-in to an AI plan, and more computers.
  { name: 'first-steps', run: (st) => newHub(st, null) },
  { name: 'connect-agent', says: NO_AGENT, run: (st) => newHub(st, {}) },
  { name: 'connect-agent-loading', says: NO_AGENT, run: async (st) => { await newHub(st, { state: 'setup', stage: 'install', machine: 'studio-pc', gotMb: 84 }); await st.p.locator('.connect-progress').waitFor() } },
  { name: 'connect-agent-failed', says: NO_AGENT, run: async (st) => { await newHub(st, { state: 'setup', stage: 'failed', failed: 'start', machine: 'studio-pc' }); await st.p.getByRole('button', { name: 'Try again' }).first().waitFor() } },
  { name: 'ai-plan', run: async (st) => {
    // The demo's agent has no /login; with one the way out is a button.
    await rewriteState(st.p, (state) => ({ ...state, guildCommands: Object.fromEntries(Object.entries(state.guildCommands).map(([id, all]) => [id, all.length ? [...all, { ...all[0]!, id: `${all[0]!.id}9`, name: 'login', description: 'Sign in to an AI plan', options: [] }] : all])) }))
    await st.p.route(`**/client/channels/${st.s.rollout.id}/messages*`, async (r) => {
      const response = await r.fetch(), body = await response.json() as Array<{ id: string; content: string }> | { messages: Array<{ id: string; content: string }> }
      const last = (Array.isArray(body) ? body : body.messages).reduce((a, b) => (BigInt(a.id) > BigInt(b.id) ? a : b))
      last.content = '-# ✗ Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.'
      await r.fulfill({ response, json: body })
    })
    await chat(st, st.s.rollout.id)
    await st.p.locator('.resume-row').getByRole('button', { name: 'Sign in to your AI plan' }).waitFor()
  } },
  { name: 'add-computer', run: async (st) => { await computers(st); await press(st, st.p.locator('.machines-button')); await press(st, st.p.locator('.machines-panel').getByRole('tab', { name: /^Stats/ })); await press(st, st.p.getByRole('button', { name: 'Add a computer' })); await st.p.getByRole('dialog', { name: 'Add a computer' }).getByRole('button', { name: 'Get a code' }).waitFor() } },
  { name: 'add-computer-line', run: async (st) => { await computers(st, 'open'); await st.p.locator('.access-line').waitFor() } },
  { name: 'add-computer-came', run: async (st) => { await computers(st, null, true); await press(st, st.p.locator('.access-line').getByRole('button', { name: 'Show' })); await st.p.getByRole('dialog', { name: 'New computer' }).waitFor() } },
  { name: 'settings', run: (st) => settings(st) },
  ...SETTINGS.map((section): Scene => ({ name: `settings-${slug(section)}`, run: async (st) => { if (section === 'Passes') await passes(st); await settings(st, section) } })),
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
    // Who took it as its own clock while it moved asks here ever after: from then on it only reads.
    fake.now = () => { if (!fake.held) return Date.now(); vi.setSystemTime(++clock); return clock }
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
  await job('models', { label: 'Model downloads', value: 33.2, max: 304.5, unit: 'GB', detail: '8 files', message_id: (await jobs.send('**Model downloads** · 33.2 of 304.5 GB · 11% ▰▱▱▱▱▱▱▱▱▱')).id })
  await job('build', { label: 'Release build', detail: 'linking', message_id: (await jobs.send('**Release build** · running')).id })
  await job('index', { label: 'Index rebuild', value: 40, max: 100, unit: '%', message_id: (await jobs.send('**Index rebuild** · 40 of 100 % · 40% ▰▰▰▰▱▱▱▱▱▱')).id })
  await job('index', { state: 'stalled' })
  await job('tests', { label: 'Test run', value: 10, max: 10, unit: 'files', message_id: (await jobs.send('**Test run** · 10 of 10 files · 100% ▰▰▰▰▰▰▰▰▰▰')).id })
  await job('tests', { state: 'done' })
  await job('deploy', { label: 'Deploy', detail: 'uploading', message_id: (await jobs.send('✗ **Deploy** · failed: out of disk space')).id })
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

/** `count` hubs with that content, their clock held at NOW. The caller stops them, and gives the clock back (vi.useRealTimers). */
export async function foldsWithScenes(count: number) {
  process.env['TZ'] = 'UTC'
  // The hub machine's services, stood in for: healthy ones, a failed one and a timer.
  const state = path.join(fs.mkdtempSync(path.join(process.env['TMPDIR'] ?? os.tmpdir(), 'style-snapshot-')), 'systemctl.json')
  process.env['FAKE_SYSTEMCTL_STATE'] = state
  process.env['VOCORUM_SYSTEMCTL'] = path.resolve(import.meta.dirname, 'fake-systemctl.mjs')
  fs.writeFileSync(state, JSON.stringify({ units: [unit('web-api.service', { Description: 'Web API on :8787' }), unit('price-feed.service', { Description: 'Price watcher', ActiveState: 'failed', SubState: 'failed', Result: 'exit-code', MainPID: 0 }), unit('indexer.service'), unit('backfill.service', { ActiveState: 'inactive', SubState: 'dead', MainPID: 0 }), unit('nightly.timer', { Description: 'Nightly re-index', SubState: 'waiting', Triggers: 'nightly.service', next: (NOW + 2 * HOUR) * 1000 }), unit('nightly.service', { Description: 'Nightly re-index', ActiveState: 'inactive', SubState: 'dead', MainPID: 0 })] }))
  vi.useFakeTimers({ toFake: ['Date'] })
  ticking(true)
  const folds: Array<{ f: Fold; s: Seed }> = []
  for (let i = 0; i < count; i++) {
    at(26 * HOUR)
    const f = await startFold()
    // The hub's own check for a newer version, a minute after it starts: the Updates section would
    // then name this tree's commit and when it was checked.
    f.hub.updates.stop()
    folds.push({ f, s: await seed(f) })
  }
  ticking(false)
  at(0)
  return folds
}
