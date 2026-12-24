// Messages to a busy agent, in headless Chromium: the send choice on the working line, the
// agent's queue, the tags on queued messages, the sleep, and the request ledger on the board.
//
// The hub here has none of the new fields. What it will send (web/src/busy-contract.ts) is played
// by `HubFields` below, which only edits the hub's answers and events on their way to the page
// (routes and the event socket); everything else is the real hub and the real app.
//
// BUSY_SHOTS=before  the same data drawn by another build (BUSY_DIST: its web/dist), for pairs
// BUSY_SHOTS=two     a build with FORK off (BUSY_DIST), for the two-segment control
// Without BUSY_SHOTS it checks this tree's app. With HUB_SCREENSHOTS set it keeps stills there as
// <stage>-<name>.png; with a `before` set beside them it also checks that where nothing is offered
// the app draws exactly as the other build does. Clocks are held at one moment.
// BUSY_OLDER=1 with BUSY_DIST: that build is from before the newest answers (why a control is off,
// a merged item's parts), for its stills beside this tree's; what it cannot show is not asked of it.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ChannelType, Client, GatewayIntentBits, type TextChannel, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core'
import sharp from 'sharp'
import { LOGIN, pairedDevice, rewriteState, startTestHub, visit, vocorumLook, type TestDevice, shownText, shownTexts } from './helpers.ts'
import { Hub } from '../src/hub.ts'
import { BLOCK_BYTES, CAPS, parseBlock } from '../src/board-blocks.ts'
import type { Route } from 'playwright-core'
import { holdRow } from './hold-in-view.ts'

const stage = (process.env['BUSY_SHOTS'] ?? 'after') as 'before' | 'after' | 'two'
const dist = process.env['BUSY_DIST'] || path.resolve(import.meta.dirname, '../web/dist')
const older = process.env['BUSY_OLDER'] === '1'
const shots = process.env['HUB_SCREENSHOTS']
const menu = (page: Page) => page.locator('.sheet[role=menu]')

function findChromium(): string | undefined {
  if (process.env['PLAYWRIGHT_CHROMIUM']) return process.env['PLAYWRIGHT_CHROMIUM']
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])) : []
  return dirs.map((dir) => path.join(cache, dir, 'chrome-linux64/chrome')).find((bin) => fs.existsSync(bin))
}
const executablePath = findChromium()
const on = Boolean(executablePath && fs.existsSync(path.join(dist, 'index.html')))
const after = on && stage === 'after'
const full = on && stage !== 'two'

const SEC = 1000
const MIN = 60 * SEC
const HOUR = 60 * MIN
// One moment for everything: today at 14:07:12 UTC. Pages read it in UTC.
const NOW = new Date().setUTCHours(14, 7, 12, 0)
const FOOTER = '-# *website ⋅ main ⋅ 1m 12s ⋅ 9% ⋅ studio-large*'
// A hundred lines in one message: taller than the chat at 3840 by 2160.
const LONG_ANSWER = Array.from({ length: 100 }, (_, i) => `${i + 1}. Moved module ${i + 1}`).join('\n')
const LONG = ['calm', 'working', 'asleep', 'retrying', 'queue', 'leftover', 'legacy', 'idle']

type QueueItem = { id: string; add?: true; messageId?: string; from?: { kind: 'person' | 'agent' | 'routine' | 'button'; name: string }; text?: string; queuedAt: number; undelivered?: string; parts?: Array<{ id: string; messageId?: string; from?: { kind: 'person' | 'agent' | 'routine' | 'button'; name: string }; text?: string; queuedAt: number }> }
type Queue = { items: QueueItem[]; total: number; reportedAt: number; vouched: boolean; why?: 'offline' | 'restarted' }
type Sleep = { until: number; reason: string }

// The hub's side (docs/agent-queues.md), as the page will see it, without a bot to say hello or
// report: `sendChoice`, `queued` and `sleep` on session summaries, the queue read and its event,
// the action answers and refusals, and `delivery`, `delivery_outcome` and `fork_thread` on
// messages. It edits the real hub's answers and events on their way to the page, and takes a
// send with a delivery the hub would refuse without a bot (409) as the hub would with one.
// `tests/busy-agents-hub.browser.test.ts` runs the same app against the hub with a real bot.
class HubFields {
  readonly supported = new Set<string>()
  // Threads whose bot can hand over a message without stopping the run, and so whose hub joins quick ones.
  readonly adding = new Set<string>()
  readonly queues = new Map<string, Queue>()
  readonly sleeps = new Map<string, Sleep>()
  // Whether a thread's queued messages merge by themselves, as its machine said; absent: not said.
  readonly mergeAuto = new Map<string, boolean>()
  readonly scripted = new Map<string, 'started' | 'unanswered' | 'gone' | 'not-current'>()
  readonly onMessages = new Map<string, Record<string, unknown>>()
  readonly sending = new Map<string, string>()
  readonly sockets = new Set<(t: string, d: unknown) => void>()
  readonly sent: Array<Record<string, unknown>> = []
  // Threads whose session summaries are held back on the way to the page, as a hub slow to send them.
  readonly held = new Set<string>()
  readonly schedules: Array<Record<string, unknown>> = []
  // Keeps what the hub would keep on a message (its delivery, then its outcome) in the hub's own
  // store, so its session state reads the message as it will (a fork never starts a turn here).
  keep: (channelId: string, messageId: string, extra: Record<string, unknown>) => Promise<void> = async () => {}

  summary(s: Record<string, unknown>) {
    const id = String(s['id'])
    if (!this.supported.has(id)) return s
    const q = this.queues.get(id), sleep = this.sleeps.get(id)
    return { ...s, sendChoice: true, ...(this.adding.has(id) && { sendAdd: true }), ...(q?.vouched && q.total > 0 && { queued: q.total }), ...(q?.vouched !== false && sleep && { sleep }) }
  }
  message(m: Record<string, unknown>) {
    let extra = this.onMessages.get(String(m['id']))
    const pending = this.sending.get(String(m['content']))
    if (!extra && pending) {
      this.sending.delete(String(m['content']))
      this.onMessages.set(String(m['id']), (extra = { delivery: pending, ...(pending === 'add' && { inbox: { state: 'accepted', revision: 1, at: NOW, machine: 'Studio' } }) }))
      void this.keep(String(m['channel_id']), String(m['id']), extra)
    }
    return extra ? { ...m, ...extra } : m
  }
  // The bot's next report with a message it was sent to queue: a person's before what agents and routines queued.
  async queued(threadId: string, messageId: string) {
    const items = [...(this.queues.get(threadId)?.items ?? [])]
    const others = items.findIndex((i) => !i.messageId && i.from?.kind !== 'person')
    items.splice(others < 0 ? items.length : others, 0, { id: `q${messageId}`, messageId, queuedAt: Date.now() })
    await this.report(threadId, items)
  }

  async install(context: BrowserContext, { flag = true } = {}) {
    const json = async (route: Route, edit: (body: any) => unknown) => {
      try {
        const response = await route.fetch()
        await route.fulfill({ response, json: edit(await response.json()) })
      } catch (e) { if (!/disposed|closed/i.test(String(e))) throw e /* The page has gone meanwhile. */ }
    }
    if (flag) await rewriteState(context, state => ({ ...state, features: ['delivery', 'message-nonce', ...(this.adding.size ? ['delivery-add', 'delivery-state'] : [])] }))
    if (!flag) {
      // A hub without the feature keeps nothing of it on its messages.
      const bare = (m: Record<string, unknown>) => { const { delivery: _, delivery_outcome: __, fork_thread: ___, ...rest } = m; return rest }
      await context.route(/\/client\/channels\/\d+\/messages(\?.*)?$/, (route) => (route.request().method() === 'GET' ? json(route, (body) => ({ ...body, messages: body.messages.map(bare) })) : route.fallback()))
      await context.routeWebSocket('**/client/events', (ws) => {
        const server = ws.connectToServer()
        server.onMessage((raw) => {
          const frame = JSON.parse(String(raw)) as { t: string; d: Record<string, unknown> }
          if (frame.t === 'MESSAGE_CREATE' || frame.t === 'MESSAGE_UPDATE') frame.d = bare(frame.d)
          ws.send(JSON.stringify(frame))
        })
      })
      return
    }
    await context.route('**/client/overview', (route) => json(route, (body) => ({ ...body, sessions: body.sessions.map((s: Record<string, unknown>) => this.summary(s)) })))
    await context.route(/\/client\/channels\/\d+\/messages(\?.*)?$/, async (route) => {
      const request = route.request()
      if (request.method() === 'POST') {
        const { delivery, join, join_after, ...body } = request.postDataJSON() as Record<string, unknown>
        this.sent.push({ ...body, ...(delivery !== undefined && { delivery }), ...(join !== undefined && { join, join_after }) })
        const way = delivery ?? (join === true && Number(join_after) <= 15_000 ? 'add' : undefined)
        if (way === 'queue' || way === 'fork' || way === 'add') this.sending.set(String(body['content']), way)
        const response = await route.fetch({ postData: JSON.stringify(body) })
        return route.fulfill({ response, json: this.message(await response.json()) })
      }
      if (request.method() !== 'GET') return route.fallback()
      return json(route, (body) => ({ ...body, messages: body.messages.map((m: Record<string, unknown>) => this.message(m)) }))
    })
    await context.route(/\/client\/threads\/\d+\/queue$/, (route) => {
      const id = /threads\/(\d+)\/queue/.exec(route.request().url())![1]!
      return route.fulfill({ json: this.wire(id) })
    })
    await context.route(/\/client\/threads\/\d+\/queue\/actions$/, async (route) => {
      const id = /threads\/(\d+)\/queue/.exec(route.request().url())![1]!
      const { item, action } = route.request().postDataJSON() as { item: string; action: 'remove' | 'first' | 'retry' | 'merge' }
      const result = action === 'merge' ? await this.merge(id, item as 'all' | 'auto-on' | 'auto-off') : await this.act(id, item, action)
      if (result === 'not-current') return route.fulfill({ status: 409, json: { error: 'The list has changed', reason: 'not-current' } })
      await route.fulfill({ json: { custom_id: `queue:${action}:${item}`, result } })
    })
    await context.route('**/client/schedules', (route) => {
      if (route.request().method() === 'POST') this.schedules.push(route.request().postDataJSON() as Record<string, unknown>)
      return route.fallback()
    })
    await context.routeWebSocket('**/client/events', (ws) => {
      const server = ws.connectToServer()
      // This fixture acts as the hub: held summaries were never published,
      // and scripted events are part of the same per-window sequence. A hole
      // would make the app resync against the fixture's frozen typing clock.
      let sequence = 0
      const send = (t: string, d: unknown) => {
        const s = t === 'HELLO' ? 0 : t === 'HUB_RESTARTING' || t === 'NOTIFY' ? undefined : ++sequence
        ws.send(JSON.stringify({ t, d, s }))
      }
      this.sockets.add(send)
      ws.onClose(() => void this.sockets.delete(send))
      server.onMessage((raw) => {
        const frame = JSON.parse(String(raw)) as { t: string; d: Record<string, unknown> }
        if (frame.t === 'SESSION_STATE' && this.held.has(String(frame.d['id']))) return
        if (frame.t === 'SESSION_STATE' && !frame.d['removed']) frame.d = this.summary(frame.d)
        if (frame.t === 'MESSAGE_CREATE' || frame.t === 'MESSAGE_UPDATE') frame.d = this.message(frame.d)
        send(frame.t, frame.d)
      })
    })
  }
  // The read and the event, as the hub sends them.
  wire(threadId: string) {
    const q = this.queues.get(threadId) ?? { items: [], total: 0, reportedAt: 0, vouched: true }
    return { channel_id: threadId, machine: 'studio', items: q.items.slice(0, 50), total: q.total, sleep: this.sleeps.get(threadId) ?? null, reportedAt: q.reportedAt, vouched: q.vouched, ...(q.why && { why: q.why }), merge_auto: this.mergeAuto.get(threadId) ?? null }
  }
  push(t: string, d: unknown) {
    for (const send of this.sockets) send(t, d)
  }
  async session(threadId: string) {
    const s = (await device.json<{ sessions: Array<Record<string, unknown>> }>('/client/overview')).sessions.find((x) => x['id'] === threadId)
    if (s) this.push('SESSION_STATE', { ...this.summary(s), server_time_ms: Date.now() })
  }

  // What a bot's report and the hub's own answers do, as the contract has them.
  support(threadId: string) {
    this.supported.add(threadId)
  }
  async report(threadId: string, items: QueueItem[], about: { reportedAt?: number; total?: number; unvouched?: 'offline' | 'restarted' | true } = {}) {
    // When the hub got it: later than any report before it.
    const at = about.reportedAt ?? Math.max(Date.now(), (this.queues.get(threadId)?.reportedAt ?? 0) + 1)
    const q: Queue = { items, total: about.total ?? items.length, reportedAt: at, vouched: !about.unvouched, ...(typeof about.unvouched === 'string' && { why: about.unvouched }) }
    this.queues.set(threadId, q)
    this.push('THREAD_QUEUE', this.wire(threadId))
    if (device) await this.session(threadId)
  }
  async sleep(threadId: string, sleep: Sleep | null) {
    if (sleep) this.sleeps.set(threadId, sleep)
    else this.sleeps.delete(threadId)
    if (device) await this.session(threadId)
  }
  script(_threadId: string, itemId: string, answer: 'started' | 'unanswered' | 'gone' | 'not-current') {
    this.scripted.set(itemId, answer)
  }
  read(threadId: string) {
    return this.queues.get(threadId)
  }
  async leave(threadId: string, itemId: string, outcome?: 'delivered' | 'removed' | 'dropped', fork?: string, merged?: boolean) {
    const q = this.queues.get(threadId)
    const item = q?.items.find((i) => i.id === itemId)
    if (!q || !item) return
    if (item.messageId && outcome) {
      this.onMessages.set(item.messageId, { ...this.onMessages.get(item.messageId), delivery_outcome: outcome, ...(fork && { fork_thread: fork }), ...(merged && { delivery_merged: true }) })
      await this.keep(threadId, item.messageId, this.onMessages.get(item.messageId)!)
      const m = (await device.json<{ messages: Array<Record<string, unknown>> }>(`/client/channels/${threadId}/messages?limit=50`)).messages.find((x) => x['id'] === item.messageId)
      if (m) this.push('MESSAGE_UPDATE', this.message(m))
    }
    await this.report(threadId, q.items.filter((i) => i !== item))
  }
  // The bot's queue:merge:<what>: every waiting item leaves as delivered and one new item, with no
  // message of its own, takes their place; or the thread merges by itself from now on, or not.
  readonly merged: string[] = []
  async merge(threadId: string, what: 'all' | 'auto-on' | 'auto-off') {
    this.merged.push(what)
    const scripted = this.scripted.get(`merge:${what}`)
    this.scripted.delete(`merge:${what}`)
    if (scripted === 'unanswered') {
      await new Promise((resolve) => setTimeout(resolve, 3000))
      return 'unanswered'
    }
    if (scripted) return scripted
    if (what !== 'all') {
      this.mergeAuto.set(threadId, what === 'auto-on')
      await this.report(threadId, this.queues.get(threadId)?.items ?? [])
      return 'done'
    }
    const q = this.queues.get(threadId)!
    // As the bot: what never reached the agent is not in its queue, so it is not merged and stays.
    const go = q.items.filter((i) => !i.undelivered), stay = q.items.filter((i) => i.undelivered)
    for (const item of go) if (item.messageId) await this.leave(threadId, item.id, 'delivered', undefined, true)
    // The merged item lists its parts, in order (the bot's report, docs/agent-queues.md).
    await this.report(threadId, [{ id: 'merged-1', from: { kind: 'person', name: 'You' }, text: go.map((i) => i.text ?? '').filter(Boolean).join('\n\n') || 'Your messages, merged', queuedAt: Date.now(), parts: go.map((i) => ({ id: i.id, ...(i.messageId && { messageId: i.messageId }), from: i.from ?? { kind: 'person', name: 'You' }, text: i.text ?? 'Your message', queuedAt: i.queuedAt })) } as QueueItem, ...stay])
    return 'done'
  }
  async act(threadId: string, itemId: string, action: 'remove' | 'first' | 'retry') {
    const q = this.queues.get(threadId)!
    const item = q.items.find((i) => i.id === itemId)
    if (!item) return 'gone'
    const scripted = this.scripted.get(itemId)
    this.scripted.delete(itemId)
    if (scripted === 'unanswered') {
      await new Promise((resolve) => setTimeout(resolve, 3000))
      return 'unanswered'
    }
    if (scripted === 'gone' || scripted === 'not-current') {
      if (scripted === 'gone') await this.report(threadId, q.items.filter((i) => i !== item))
      return scripted
    }
    if (scripted === 'started') {
      await this.leave(threadId, itemId, 'delivered')
      return 'started'
    }
    if (action === 'remove') await this.leave(threadId, itemId, 'removed')
    else {
      const { undelivered: _, ...again } = item
      await this.report(threadId, action === 'first' ? [item, ...q.items.filter((i) => i !== item)] : q.items.map((i) => (i === item ? again : i)))
    }
    return 'done'
  }
}

let t: Awaited<ReturnType<typeof startTestHub>>
let fields: HubFields
let hub: Hub
let bot: Client
let browser: Browser
let device: TestDevice
let origin: string
let alice: string
let project: TextChannel
type Key = 'idle' | 'working' | 'queue' | 'asleep' | 'legacy' | 'tags' | 'fork' | 'leftover' | 'ledger' | 'long' | 'scratch' | 'calm' | 'calm2' | 'waking' | 'forked' | 'spoken' | 'retrying'
const ids = {} as Record<Key, string>
const sent: Record<string, string> = {}

// A run that started `ago` before now, as the recorder's journal says it.
function run(kimakiDir: string, threadId: string, ago: number) {
  const session = `session_fixture_${threadId}`
  const db = new DatabaseSync(path.join(kimakiDir, 'kimaki.db'))
  db.exec('CREATE TABLE IF NOT EXISTS thread_sessions (thread_id TEXT PRIMARY KEY, session_id TEXT)')
  db.prepare('INSERT OR REPLACE INTO thread_sessions VALUES (?,?)').run(threadId, session)
  db.close()
  const started = NOW - ago
  fs.appendFileSync(path.join(kimakiDir, 'session-events', `${threadId}.jsonl`), JSON.stringify({ at: started, event: { id: `evt_${threadId}`, type: 'session.execution.started', created: started, durable: { aggregateID: session, seq: 1, version: 1 }, data: { sessionID: session } } }) + '\n')
}

// The owner's asks, as the ledger holds them: four messages, every state.
const LEDGER = [
  { id: 'm4', at: NOW - 6 * MIN, words: 'Before you ship: get the cold start under two seconds, and tell me which plugins you had to defer to do it. Also, can the splash screen go? It only hides the wait and I would rather see the window.', asks: [
    { id: 'm4-start', text: 'Get the cold start under two seconds', state: 'doing', note: 'At 2.6 s, down from 4.1 s. Deferring the plugin scan now.' },
    { id: 'm4-plugins', text: 'Say which plugins were deferred', state: 'waiting-agent', note: 'Waits on Laptop: it is measuring the scan on battery.' },
    { id: 'm4-splash', text: 'Remove the splash screen', state: 'waiting-you', note: 'Your pick: remove it, or keep it under 300 ms.' },
  ] },
  { id: 'm3', at: NOW - 27 * MIN, words: 'Use the new settings store for the window size, not the JSON file. And do not touch the keybindings format.', asks: [
    { id: 'm3-size', text: 'Read the window size from the settings store', state: 'done', note: 'Commit 4e1c9a2. settings.test.ts passes.' },
    { id: 'm3-keys', text: 'Leave the keybindings format alone', state: 'done', note: 'No keybinding file changed.' },
  ] },
  { id: 'm2', at: NOW - 112 * MIN, words: 'Can you also make the installer smaller and sign the Mac build?', asks: [
    { id: 'm2-size', text: 'Make the installer smaller', state: 'open' },
    { id: 'm2-sign', text: 'Sign the Mac build', state: 'waiting-you', note: 'Needs the signing certificate on this machine.' },
  ] },
  { id: 'm1', at: NOW - 20 * HOUR - 35 * MIN, words: 'Add a --profile flag that prints the start timeline. Skip Windows for now.', asks: [
    { id: 'm1-flag', text: 'Add a `--profile` flag that prints the start timeline', state: 'done', note: 'Merged. docs/cli.md lists it.' },
    { id: 'm1-win', text: 'The same flag on Windows', state: 'not-doing', note: 'You said to skip Windows for now.' },
  ] },
] as const
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')
const clockOf = (ms: number) => new Date(ms).toISOString().slice(11, 16)
const STATE_WORD: Record<string, string> = { open: 'Open', doing: 'Doing', done: 'Done', 'waiting-you': 'Waiting on you', 'waiting-agent': 'Waiting on the agent', 'not-doing': 'Not doing' }
const board = (title: string, body: string) => ({ name: 'board.panel.md', attachment: Buffer.from(`---\npanel: board\ntitle: ${title}\nv: 1\n---\n${body}\n`) })
const fence = (kind: string, value: unknown) => '```board:' + kind + '\n' + JSON.stringify(value) + '\n```'
// The ledger with the blocks every hub has today: a heading and a table for each message.
const ledgerToday = () => ['## Requests', '9 asks: 3 done, 1 doing, 2 waiting on you, 1 waiting on the agent, 1 open, 1 not doing.',
  ...LEDGER.flatMap((m) => ['', `## ${m.at < NOW - 12 * HOUR ? 'Yesterday ' : ''}${clockOf(m.at)}`, `> ${m.words}`, fence('table', { columns: ['Ask', 'State', 'Note'], rows: m.asks.map((a) => [a.text, STATE_WORD[a.state]!, 'note' in a ? a.note : null]) })])].join('\n')
const ledgerBlock = (message: string) => ['## Requests', fence('requests', { id: 'ledger', items: LEDGER.map((m) => ({ ...m, at: iso(m.at), ...(m.id === 'm4' && { message }), ...(m.id === 'm2' && { message: '1234567890123456789' }) })) })].join('\n')
// At the caps: 40 messages, the first with 12 asks, words of 200 characters and notes of 160,
// trimmed as it was to fit the old 24 KiB block; one block now holds 256 KiB.
function ledgerAtCaps() {
  const words = 'Please look at the export again: it drops the archived rows when the filter is on, the totals no longer match the report, and the file name should carry the date range the person picked in the dialog.'.slice(0, CAPS.words)
  const note = 'Waits on the nightly import to finish on the other machine, which holds the only copy of the archived rows; it will report the count here once the run has ended.'.slice(0, CAPS.note)
  const states = ['done', 'doing', 'waiting-you', 'waiting-agent', 'open', 'not-doing'] as const
  const items = Array.from({ length: CAPS.requests }, (_, i) => ({
    id: `m${i}`, at: iso(NOW - i * 37 * MIN), words: i % 3 === 0 ? words : words.slice(0, 90),
    asks: Array.from({ length: i === 0 ? CAPS.asks : i % 5 === 1 ? 3 : 2 }, (_, j) => {
      const state = i === 0 ? states[j % states.length]! : i % 5 === 1 ? states[(i + j) % states.length]! : j ? 'not-doing' : 'done'
      const waits = state === 'waiting-you' || state === 'waiting-agent'
      return { id: `m${i}-${j}`, text: `Keep the archived rows in the export, part ${j + 1}`, state, ...((waits || (i === 0 && j < 3)) && { note: i < 4 ? note : note.slice(0, 44) }) }
    }),
  }))
  const body = JSON.stringify({ id: 'ledger', items })
  expect(Buffer.byteLength(body)).toBeLessThan(BLOCK_BYTES)
  expect(parseBlock('requests', body)).toHaveProperty('block')
  return ['## Requests', '```board:requests', body, '```'].join('\n')
}

beforeAll(async () => {
  if (!on) return
  if (shots) fs.mkdirSync(shots, { recursive: true })
  fields = new HubFields()
  fields.keep = async (channelId, messageId, extra) => {
    const row = await hub.twin.prisma.message.findUnique({ where: { id: messageId } })
    if (!row) return
    await hub.twin.prisma.message.update({ where: { id: messageId }, data: { extra: JSON.stringify({ ...(row.extra ? JSON.parse(row.extra) : {}), ...extra }) } })
    await hub.sessions.recompute(channelId)
  }
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW - 2 * 24 * HOUR)
  t = await startTestHub()
  await t.hub.stop()
  const kimakiDir = path.join(t.paths.root, 'kimaki-test')
  fs.mkdirSync(path.join(kimakiDir, 'session-events'), { recursive: true })
  process.env['VOCORUM_KIMAKI_DIRS'] = kimakiDir
  process.env['VOCORUM_SYSTEMCTL'] = '/bin/false'
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: dist })
  await hub.start()
  const { guildId } = hub.options.config
  alice = hub.options.config.ownerUserId
  await hub.twin.mirrorUser({ id: alice, username: 'alice', globalName: 'alice' })
  const minted = await hub.store.addBot('studio')
  await hub.reload()
  // The clock is held at one moment, and discord.js counts its 50 requests a second by the clock:
  // without this the bot's 51st request at that moment (a typing, a message) would wait for ever.
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${hub.localUrl}/api`, version: '10', globalRequestsPerSecond: Infinity } })
  const up = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await up
  const guild = await bot.guilds.fetch(guildId)
  const studio = await guild.channels.create({ name: 'studio', type: ChannelType.GuildCategory })
  project = (await guild.channels.create({ name: 'website', type: ChannelType.GuildText, parent: studio.id, topic: '~/code/website' })) as TextChannel

  const at = (ago: number) => vi.setSystemTime(NOW - ago)
  // His message; `extra` is what the hub will send on it (delivery, outcome, fork thread).
  const say = async (threadId: string, content: string, extra?: Record<string, unknown>) => {
    const m = await hub.twin.simulateUserMessage({ channelId: threadId, userId: alice, content })
    if (extra) {
      fields.onMessages.set(m.id, extra)
      await fields.keep(threadId, m.id, extra)
    }
    return m
  }
  const thread = async (key: Key, ago: number, title: string, prompt: string, then: (th: ThreadChannel) => Promise<unknown>) => {
    at(ago)
    const starter = await hub.twin.simulateUserMessage({ channelId: project.id, userId: alice, content: prompt })
    const made = await project.threads.create({ name: title, startMessage: starter.id })
    ids[key] = made.id
    at(ago - 40 * SEC)
    // The row test's threads start with a long answer, so the chat runs on under the line at 3840 too.
    if (LONG.includes(key)) await made.send(LONG_ANSWER)
    await then(made)
    return made
  }
  // A turn that ended, then a new ask and the steps of the run it started.
  const working = async (th: ThreadChannel, answer: string, ask: string, steps: Array<[ago: number, line: string]>, runAgo: number) => {
    await th.send(`${answer}\n${FOOTER}`)
    at(runAgo + 6 * SEC)
    await say(th.id, ask)
    run(kimakiDir, th.id, runAgo)
    for (const [ago, line] of steps) { at(ago); await th.send(`-# ┣ ${line}`) }
  }

  await thread('idle', 26 * HOUR, 'Tidy the README', 'Tidy the README and fix the two broken badge links at the top', (th) => th.send(`Both badges point at the new pipeline now.\n${FOOTER}`))
  // Idle threads whose bot takes the choice: one to send and fork from, one that starts working.
  await thread('calm', 3 * HOUR, 'Tidy the changelog', 'Tidy the changelog and group the entries by area', (th) => th.send(`Grouped under five areas. Nothing else changed.\n${FOOTER}`))
  await thread('calm2', 150 * MIN, 'Tidy the changelog, part two', 'Tidy the release notes the same way', (th) => th.send(`Grouped the same way.\n${FOOTER}`))
  await thread('waking', 2 * HOUR, 'Check the icon sizes', 'Check the app icon at every size the stores ask for', (th) => th.send(`All seven sizes are there and sharp.\n${FOOTER}`))
  await thread('forked', 90 * SEC, 'Fork: which badge is stale', 'Which of the two badges is stale?', (th) => th.send(`The coverage badge: it still points at the old pipeline.\n${FOOTER}`))
  await thread('asleep', 5 * HOUR, 'Review the nightly dependency bumps', 'Go through the dependency bumps every morning and tell me which ones are safe to merge', async (th) => {
    await th.send(`Three of last night's five bumps are safe. The other two change a public type.\n${FOOTER}`)
  })
  // A run waiting to retry: the bot's waiting line, with Retry now and Switch model on it.
  await thread('retrying', 12 * MIN, 'Write the release notes', 'Write the release notes from the hub commits', async (th) => {
    await th.send('-# ┣ shell _List the hub commits since the last tag_')
    at(9 * MIN)
    const retryAt = Math.round((NOW + 23 * MIN) / MIN) * 60
    await th.send({
      content: `-# retrying <t:${retryAt}:R>, at <t:${retryAt}:f> (attempt 2): This request would exceed your account's rate limit. Please try again later.\n-# It retries by itself at that time. Retry now, or carry on with another model.`,
      components: [
        { type: 1, components: [{ type: 2, style: 1, label: 'Retry now', custom_id: 'run-resume:w1:wait' }] },
        { type: 1, components: [{ type: 3, custom_id: 'run-resume:w1:wait', placeholder: 'Switch model', options: [{ label: 'GPT-5.2', value: 'openai/gpt-5.2' }, { label: 'Gemini 3 Pro', value: 'google/gemini-3-pro' }] }] },
      ],
    })
  })
  await thread('legacy', 50 * MIN, 'Rename the workspace panel', 'Rename the workspace panel to Board everywhere it is shown', (th) =>
    working(th, 'Renamed in the header and the tooltip.', 'Now the shortcut sheet and the docs too.', [[3 * MIN, 'grep -rn "Workspace" docs'], [35 * SEC, 'edit docs/shortcuts.md']], 4 * MIN + 51 * SEC))
  await thread('working', 14 * MIN, 'Speed up cold start', 'Cold start takes four seconds on the laptop. Find out where the time goes and cut it down.', (th) =>
    working(th, 'Most of it is the plugin scan: 2.3 s of the 4.1 s, before the window is even made.', 'Good. Defer the plugin scan until the first command needs it.', [[2 * MIN, 'read src/startup.ts'], [70 * SEC, 'edit src/plugins/scan.ts'], [20 * SEC, 'bash pnpm vitest run tests/startup.test.ts']], 2 * MIN + 14 * SEC + 200))
  await thread('queue', 55 * MIN, 'Move settings into the database', 'Move the settings store from JSON files to the hub database, keeping a one-time import', async (th) => {
    await working(th, 'The schema and the one-time import are written. Nothing reads from the database yet.', 'Switch the readers over, one module at a time, and run the suite after each.', [[5 * MIN, 'edit src/settings/store.ts'], [4 * MIN, 'bash pnpm vitest run tests/settings.test.ts']], 6 * MIN + 2 * SEC + 200)
    at(3 * MIN)
    sent['queued'] = (await say(th.id, 'When the migration passes, delete the old JSON loader', { delivery: 'queue' })).id
    at(2 * MIN)
    sent['undelivered'] = (await say(th.id, 'Post the before and after timings in this thread', { delivery: 'queue' })).id
    at(25 * SEC)
    await th.send('-# ┣ edit src/settings/window.ts')
  })
  // Every tag a queued or fork message can carry, in one chat.
  await thread('fork', 4 * MIN, 'Fork: which lockfile is right', 'Which of the two lockfiles is the right one?', (th) => th.send(`pnpm-lock.yaml. The other one is left over from before the switch.\n${FOOTER}`))
  await thread('tags', 40 * MIN, 'Cut the bundle size', 'The bundle grew by a third last week. Find what did it and cut it back.', async (th) => {
    await th.send('-# ┣ bash pnpm build --report')
    const lines: Array<[ago: number, key: string, text: string, extra: Record<string, unknown>]> = [
      [31 * MIN, 'delivered', 'Also check whether the lockfile changed', { delivery: 'queue', delivery_outcome: 'delivered' }],
      [26 * MIN, 'removed', 'Skip the Windows build for now', { delivery: 'queue', delivery_outcome: 'removed' }],
      [22 * MIN, 'dropped', 'Run the full suite once more before you stop', { delivery: 'queue', delivery_outcome: 'dropped' }],
      [18 * MIN, 'unknown', 'Bump the changelog too', { delivery: 'queue' }],
      [12 * MIN, 'forkDone', 'Which of the two lockfiles is the right one?', { delivery: 'fork', delivery_outcome: 'delivered', fork_thread: ids.fork }],
      [6 * MIN, 'tagUndelivered', 'Post the bundle size when the build ends', { delivery: 'queue' }],
      [3 * MIN, 'starting', 'Is the flaky test the one in startup.test.ts?', { delivery: 'fork' }],
      [1 * MIN, 'tagQueued', 'Then open a pull request', { delivery: 'queue' }],
    ]
    for (const [ago, key, text, extra] of lines) { at(ago); sent[key] = (await say(th.id, text, extra)).id }
    at(15 * SEC)
    await th.send('-# ┣ edit vite.config.ts')
  })
  await thread('leftover', 30 * MIN, 'Update the changelog', 'Update the changelog for the release', (th) => th.send(`Done: three entries added.\n${FOOTER}`))
    await thread('scratch', 9 * MIN, 'Fix footer on short turns', 'Fix the footer that goes missing after short turns', async (th) => {
    at(8 * MIN)
    await th.send('-# ┣ read src/thread-reducer.ts')
  })
  await thread('spoken', 7 * MIN, 'Check the onboarding copy', 'Check the onboarding copy for the old product name', async (th) => {
    at(6 * MIN)
    await th.send('-# ┣ grep -rn "Studio" src/onboarding')
  })
  // The ledger's thread: his newest ask is a message here, so the ledger can open it.
  await thread('ledger', 25 * HOUR, 'Ship the desktop app', 'Get the desktop app ready to ship this week.', async (th) => {
    await th.send(`Here is where it stands.\n${FOOTER}`)
    at(6 * MIN)
    sent['ask'] = (await say(th.id, LEDGER[0].words)).id
    at(5 * MIN)
    await th.send(`On it. The ledger on the board has every ask.\n${FOOTER}`)
    await th.send({ content: 'Board updated', files: [board('What you asked for', stage === 'before' ? ledgerToday() : ledgerBlock(sent['ask']))] })
  })
  await thread('long', 26 * HOUR, 'Fix the report export', 'The report export is wrong in three ways.', (th) => (stage === 'before' ? th.send(`Looking at it.\n${FOOTER}`) : th.send({ content: 'Board updated', files: [board('What you asked for', ledgerAtCaps())] })))

  vi.setSystemTime(NOW)
  // Which threads take a queued send, what waits in them, and who sleeps.
  for (const key of ['asleep', 'working', 'queue', 'tags', 'scratch', 'calm', 'calm2', 'waking', 'spoken', 'retrying'] as const) fields.support(ids[key])
  await fields.report(ids.queue, queueItems())
  await fields.report(ids.tags, [
    { id: 'r-41c', messageId: sent['tagUndelivered']!, queuedAt: NOW - 6 * MIN, undelivered: 'the machine was offline' },
    { id: 'r-41d', messageId: sent['starting']!, queuedAt: NOW - 3 * MIN },
    { id: 'r-41e', messageId: sent['tagQueued']!, queuedAt: NOW - 1 * MIN },
  ])
  fields.support(ids.leftover)
  await fields.report(ids.leftover, [
    { id: 'l-1', from: { kind: 'agent', name: 'Laptop' }, text: 'Tag the release once the changelog is merged', queuedAt: NOW - 12 * MIN },
    { id: 'l-2', from: { kind: 'routine', name: 'Nightly tests' }, text: 'Run the full test suite and post what fails', queuedAt: NOW - 8 * MIN },
  ])
    await fields.sleep(ids.asleep, { until: NOW + 18 * HOUR + 52 * MIN + 48 * SEC, reason: 'Waiting for the nightly build' })
  for (const id of Object.values(ids)) await hub.sessions.recompute(id)
  const read = await hub.twin.prisma.channel.findMany({ where: { id: { in: [project.id, ...Object.values(ids)] } }, select: { id: true, lastMessageId: true } })
  await hub.store.markRead(alice, read.flatMap((c): Array<[string, string]> => (c.lastMessageId ? [[c.id, c.lastMessageId]] : [])))

  device = await pairedDevice(hub, 'chromium')
  browser = await chromium.launch({ executablePath, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  origin = `http://localhost:${hub.port}`
}, 180_000)

afterAll(async () => {
  if (!on) return
  await browser?.close()
  await bot?.destroy()
  await hub?.stop()
  vi.useRealTimers()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

function queueItems(): QueueItem[] {
  return [
    { id: 'k7f3a9', messageId: sent['queued']!, queuedAt: NOW - 3 * MIN },
    { id: 'k7f3b2', messageId: sent['undelivered']!, queuedAt: NOW - 2 * MIN, undelivered: 'the machine was offline' },
    { id: 'k7f3c4', from: { kind: 'agent', name: 'Laptop' }, text: 'Rebase onto main once the settings migration lands, then run the import benchmark again', queuedAt: NOW - 9 * MIN },
    { id: 'k7f3d1', from: { kind: 'routine', name: 'Nightly tests' }, text: 'Run the full test suite and post what fails', queuedAt: NOW - 41 * MIN },
  ]
}

type View = 'desktop' | 'wide' | 'uhd' | 'phone'
async function open(view: View, width?: number, features = true, { motion = false, video }: { motion?: boolean; video?: string } = {}): Promise<{ context: BrowserContext; page: Page }> {
  const size = view === 'phone' ? { width: width ?? 390, height: 844 } : view === 'wide' ? { width: 2560, height: 1300 } : view === 'uhd' ? { width: 3840, height: 2160 } : { width: 1440, height: 900 }
  const context = await browser.newContext({ viewport: size, deviceScaleFactor: view === 'phone' ? 2 : 1, ...(view === 'phone' && { hasTouch: true, isMobile: true }), serviceWorkers: 'block', reducedMotion: motion ? 'no-preference' : 'reduce', ...(video && { recordVideo: { dir: video, size } }), timezoneId: 'UTC', locale: 'en-GB', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  const split = device.cookie!.indexOf('=')
  await context.addCookies([{ name: device.cookie!.slice(0, split), value: device.cookie!.slice(split + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  await fields.install(context, { flag: features })
  await vocorumLook(context)
  vi.setSystemTime(NOW)
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  await page.clock.setFixedTime(NOW)
  return { context, page }
}
// Threads whose agent is working: it types, as a running agent does, so the app's own working
// line shows above the message box (it stays up while the page's clock is held).
const TYPING: Key[] = ['working', 'queue', 'tags', 'scratch', 'legacy', 'spoken']
// The agent types, as a running one does every few seconds while it works, until the page shows
// `shows`. Typing reaches a page only as it happens: one sent before a page just opened or
// reloaded has its live connection is not seen there, as on Discord.
async function types(page: Page, channelId: string, shows: Locator = working(page)) {
  const th = (await bot.channels.fetch(channelId)) as ThreadChannel
  for (const until = Date.now() + 15_000; ;) {
    await th.sendTyping()
    if (await shows.waitFor({ timeout: 1500 }).then(() => true, () => false)) return
    if (Date.now() > until) return shows.waitFor({ timeout: 1 })
  }
}
async function go(page: Page, key: Key, query = '') {
  await visit(page, `${origin}/#/c/${ids[key]}${query}`)
  await page.locator('.composer textarea').waitFor()
  await page.locator('.app .chat .message, .chat .message').last().waitFor()
  if (!TYPING.includes(key)) return
  await types(page, ids[key])
}
// The working line as main has it: the dots and "<agent> is working", above the box.
const working = (page: Page) => page.locator('.footer .footer-line', { has: page.locator('.working-dots') })
// The run clocks, sampled again at the held moment: a clock then reads what it read last time.
function resample() {
  for (const s of hub.sessions.list()) if (s.state === 'busy') hub.events.send('SESSION_STATE', { ...s, server_time_ms: Date.now() }, { channelId: s.id })
}
// A still, with the run clocks sampled again at the held moment. Animations are stopped where
// they start, so the working dots are the same in every still.
async function still(page: Page, name: string, _clock?: string, target: Page | Locator = page) {
  if (!shots) return
  resample()
  await page.waitForTimeout(150)
  await target.screenshot({ path: path.join(shots!, `${stage}-${name}.png`), animations: 'disabled' })
}
const strip = (page: Page) => page.locator('.send-strip')
// The hub's id of a message. Its row is this device's own at first, with an id of its own, until the hub has answered.
const hubId = async (page: Page, text: string) => (await page.locator('.message[data-reply]', { hasText: text }).last().getAttribute('data-reply'))!
// The go way (what Enter does) against the theme's accent, as Send, in the Vocorum theme and in Dark.
async function expectAccent(page: Page, l: Locator, prop: 'color' | 'backgroundColor') {
  for (const theme of ['vocorum', 'dark']) {
    await page.evaluate((th) => { if (th === 'dark') document.documentElement.dataset['theme'] = 'dark'; else delete document.documentElement.dataset['theme'] }, theme)
    await expect.poll(() => l.evaluate((el, prop) => {
      const probe = document.createElement('i')
      probe.style.color = 'var(--accent)'
      el.parentElement!.append(probe)
      const [got, want] = [getComputedStyle(el)[prop], getComputedStyle(probe).color]
      probe.remove()
      return got === want ? 'same' : `${got} vs ${want}`
    }, prop), { message: theme }).toBe('same')
  }
  await page.evaluate(() => delete document.documentElement.dataset['theme'])
}
const box = (l: Locator) => l.evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height } })
// Nothing in the strip is cut off or pushed past its edges, and the page does not scroll sideways.
// On a desktop the count's end padding reaches over the line's inset to the box's edge (send-way.css).
const fits = (page: Page) => page.evaluate(() => {
  const line = document.querySelector('.send-strip')
  if (!line) return 'no strip'
  const edge = line.getBoundingClientRect(), box = line.closest('.footer')?.getBoundingClientRect() ?? edge
  const out = [...line.querySelectorAll<HTMLElement>('.line-part .num, .strip-status, .strip-count')].filter((el) => el.offsetParent && (el.getBoundingClientRect().right > (el.matches('.strip-count') ? box : edge).right + 0.5 || el.getBoundingClientRect().left < edge.left - 0.5 || el.scrollWidth > el.clientWidth + 1))
  return document.documentElement.scrollWidth <= innerWidth && out.length === 0 ? true : out.map((el) => el.className).join(', ') || 'page scrolls sideways'
})
const WORKING = '2m 14s'
const QUEUE = '6m 2s'

// On a desktop the line is above the message box in every thread, as on a phone: who works or
// sleeps at its left, what waits at its right, and the box under it level with the user panel at its foot.
// The ways to send are in the box (SendChoices.tsx), so a thread that takes them draws its line as
// one that does not: the same line in the same place, only with something to say. The chat keeps
// the line's room, so neither the chat nor the box changes height from one state to the next. With
// stills it also takes the other placements the line was built with (ROW_PLACE in SendWay.tsx),
// set here by its attribute on the page as it stands.
const ROW: Array<[key: Key, name: string, choice: boolean, says: RegExp | null, count: boolean]> = [
  ['calm', 'idle', true, null, false],
  ['working', 'working', true, /^Studio is working · (\d+m )?\d+s$/, false],
  ['asleep', 'asleep', true, /^Asleep until 09:00 · Waiting for the nightly build$/, false],
  ['retrying', 'retrying', true, null, false],
  ['queue', 'queue', true, /^Studio is working · (\d+m )?\d+s$/, true],
  ['leftover', 'idle-count', true, null, true],
  ['legacy', 'no-choice-typing', false, /^Studio is working · (\d+m )?\d+s$/, false],
  ['idle', 'no-choice-idle', false, null, false],
]
const PLACES = ['beside', 'capped', 'centred'] as const
test.skipIf(!full)('row: on a desktop the line is above the message box in every thread, and the box ends level with the user panel', async () => {
  for (const view of ['desktop', 'uhd'] as const) {
    const { context, page } = await open(view)
    const set = (name: 'place', to: string) => page.locator('.footer > .status-line').evaluate((el, [name, to]) => el.setAttribute(`data-${name}`, to!), [name, to])
    const variants = after && Boolean(shots)
    const list = page.locator('.queue-list')
    const openList = async () => {
      await strip(page).locator('.strip-count').click()
      await list.waitFor()
      await page.waitForTimeout(350)
      await page.mouse.move(0, 0)
    }
    // Nothing keeps the focus, so the next still shows the box at rest.
    const rest = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    const closeList = async () => {
      await page.keyboard.press('Escape')
      await list.waitFor({ state: 'detached' })
      await rest()
    }
    try {
      const seen: Array<{ chat: number; top: number; height: number }> = []
      for (const [key, name, choice, says, count] of ROW) {
        await go(page, key)
        // The session's summary comes after the chat: the ways in the box, the count and the sleep with it.
        if (choice) await page.locator('.composer .inline-ways').waitFor()
        else expect(await page.locator('.composer .inline-ways').count(), name).toBe(0)
        if (count) await strip(page).locator('.strip-count').waitFor()
        if (name === 'asleep') await strip(page).locator('.strip-moon').waitFor()
        await page.mouse.move(0, 0)
        await still(page, `row-${name}-${view}`)
        if (after) {
          const at = await page.evaluate(() => {
            const r = (sel: string) => document.querySelector(sel)?.getBoundingClientRect()
            const [panel, footer, chat, line, tally, first] = [r('.user-panel')!, r('.app > .chat .footer')!, r('.app > .chat .messages')!, r('.footer > .status-line > .footer-line'), r('.send-strip .strip-count > span'), r('.footer > .status-line > .footer-line > :first-child')]
            return {
              panel: [panel.y, panel.height], footer: [footer.y, footer.height], chat: chat.height, room: r('.app > .chat .status-room')!.height,
              line: line ? { top: footer.y - line.top, bottom: line.bottom - footer.y } : null,
              left: first ? first.left - footer.left : null,
              tally: tally && line ? { right: footer.right - tally.right, below: line.bottom - tally.bottom, height: tally.height } : null,
              text: [...document.querySelectorAll<HTMLElement>('.footer > .status-line > .footer-line .line-part :is(.num, .strip-step)')].map((el) => el.innerText).join(' ').replace(/\s+/g, ' ').trim(),
              wide: document.documentElement.scrollWidth <= innerWidth,
            }
          })
          // A pair: the box and the user panel beside it end level and equally tall (58).
          expect([at.footer[0]! + at.footer[1]!, at.footer[1]], name).toEqual([at.panel[0]! + at.panel[1]!, 58])
          expect(at.panel[1], name).toBe(58)
          expect(at.room, name).toBe(24)
          seen.push({ chat: at.chat, top: at.footer[0]!, height: at.footer[1]! })
          // The line lies over the chat's kept room: above the box, no taller than the room, and ending
          // on the box's rule, never on it (the fade under it once hid the rule's top edge), with or
          // without the choice. With nothing to say there is no line.
          if (says || count) expect(at.line, name).toEqual({ top: 24, bottom: 0 })
          else expect(at.line, name).toBeNull()
          // The count's words end as far in from the box's right edge as the text starts from its
          // left, on the line's foot (the button's padding fills the rest, to the box's edge); what
          // the line says starts where the working line always has, on the box's + glyph.
          if (count) expect(at.tally, name).toEqual({ right: 17, below: 3, height: 16 })
          else expect(at.tally, name).toBeNull()
          if (says) expect([at.left, at.text], name).toEqual([17, expect.stringMatching(says)])
          // The strip (a count or a sleep) fits its line.
          if (count || name === 'asleep') expect(await fits(page), name).toBe(true)
          expect(at.wide, name).toBe(true)
        }

        // The chat runs on under the line and fades out there, as Discord's: at the end nothing is
        // under it and the newest message is clear of the fade; scrolled up, the ramp covers the
        // chat's last 78px with no fill or edge of the line's own, and the chat keeps its height.
        const fade = () => page.evaluate(() => {
          const line = document.querySelector<HTMLElement>('.app > .chat .footer > .status-line')!
          const ramp = getComputedStyle(line, '::before'), footer = document.querySelector('.app > .chat .footer')!.getBoundingClientRect()
          const last = [...document.querySelectorAll('.app > .chat .messages .message')].at(-1)!.getBoundingClientRect()
          return { under: getComputedStyle(line).getPropertyValue('--under'), opacity: ramp.opacity, height: ramp.height, image: ramp.backgroundImage, fill: getComputedStyle(line).backgroundColor, lastClear: footer.y - 24 - last.bottom, chat: document.querySelector('.app > .chat .messages')!.getBoundingClientRect().height }
        })
        const atEnd = after ? await fade() : null
        if (atEnd) {
          expect([atEnd.under, atEnd.opacity, atEnd.fill], name).toEqual(['0', '0', 'rgba(0, 0, 0, 0)'])
          expect(atEnd.lastClear, name).toBeGreaterThanOrEqual(-1)
        }
        await page.locator('.app > .chat .messages').evaluate((el) => { el.scrollTop -= 160 })
        await page.waitForTimeout(150)
        await page.mouse.move(0, 0)
        await still(page, `row-${name}-under-${view}`)
        if (atEnd) {
          const under = await fade()
          expect([under.under, under.opacity, under.height], name).toEqual(['1', '1', '78px'])
          expect(under.image, name).toMatch(/^linear-gradient\(rgba\(0, 0, 0, 0\), rgb\(\d+, \d+, \d+\) 68px\)$/)
          expect(under.chat, name).toBe(atEnd.chat)
        }
        await page.locator('.app > .chat .messages').evaluate((el) => { el.scrollTop = el.scrollHeight })
        await page.waitForTimeout(150)

        // What opens above the box opens above the line: the queue, its right edge on the box's,
        // as wide as the box up to 560px.
        if (name === 'queue') {
          await openList()
          await still(page, `row-queue-list-${view}`)
          if (after) {
            // One container grown out of the count: it wraps the count, its right edge on the box's, never over the box.
            const [card, label, footer] = [await box(page.locator('.wait-panel')), await box(strip(page).locator('.strip-count')), await box(page.locator('.footer'))]
            expect(card.x <= label.x && card.right >= label.right && card.y <= label.y && card.bottom >= label.bottom - 1).toBe(true)
            expect(card.right).toBeGreaterThanOrEqual(footer.right - 1)
            expect(card.bottom).toBeLessThanOrEqual(footer.y)
            expect(Math.abs(card.width - Math.min(560, footer.width))).toBeLessThanOrEqual(1)
          }
          await closeList()
        }
        // And the @ suggestions, the line still in view under them.
        if (name === 'working') {
          await page.locator('.composer textarea').fill('@al')
          await page.locator('.palette.suggest').waitFor()
          await page.mouse.move(0, 0)
          await still(page, `row-suggest-${view}`)
          // As in a thread without the choice: above the box, over the line.
          if (after) expect((await box(page.locator('.palette.suggest'))).bottom).toBeLessThanOrEqual((await box(page.locator('.footer'))).y - 7)
          await page.locator('.composer textarea').fill('')
          await page.locator('.palette.suggest').waitFor({ state: 'detached' })
          await rest()
        }
        if (!variants) continue

        // The other placements across the lane, on the same page.
        if (['idle', 'working', 'asleep', 'queue', 'no-choice-typing'].includes(name)) {
          for (const to of PLACES) {
            await set('place', to)
            await page.mouse.move(0, 0)
            await still(page, `row-${name}-${to}-${view}`)
            if (count) expect(await fits(page), `${name} ${to}`).toBe(true)
            if (name !== 'queue') continue
            await openList()
            await still(page, `row-queue-list-${to}-${view}`)
            // The list keeps inside the box's sides wherever the choice is.
            const [card, label, footer] = [await box(page.locator('.wait-panel')), await box(strip(page).locator('.strip-count')), await box(page.locator('.footer'))]
            expect(card.x).toBeGreaterThanOrEqual(footer.x - 1)
            expect(card.x <= label.x && card.right >= label.right).toBe(true)
            await closeList()
          }
          await set('place', 'lane')
        }
      }
      // Idle, working, asleep, waiting to retry, with a queue, without the choice: the same chat and the same box.
      if (after) expect(new Set(seen.map((s) => JSON.stringify(s))).size).toBe(1)
    } finally {
      await context.close()
    }
  }
}, 300_000)

// The ways in the message box on a desktop, three icons after the emoji with the keys in their
// tooltips; on a phone the send button's (its hold: the `hold` test below), with the other ways as
// buttons of their own for screen readers. The line above the box is the app's own working line.
const inline = (page: Page) => page.locator('.composer .inline-ways')
const ways = (page: Page) => inline(page).getByRole('button').evaluateAll((all) => all.map((b) => [b.getAttribute('aria-label'), b.getAttribute('aria-disabled')]))
test.skipIf(!on)('V1: the send choice on the message box while the agent works', async () => {
  const text = 'When that passes, write the numbers into docs/performance.md'
  const views = [{ view: 'desktop' as const, phone: false, ...(await open('desktop')) }, { view: 'phone' as const, phone: true, ...(await open('phone')) }]
  try {
    for (const { view, phone, page } of views) {
      if (stage === 'two') {
        await go(page, 'working')
        await page.locator('.composer textarea').fill(text)
        if (phone) expect(await page.locator('.composer .spoken-way').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))).toEqual(['Send, queued until this run ends'])
        else expect(await ways(page)).toEqual([['Interrupt', null], ['Queue', null]])
        await page.mouse.move(0, 0)
        await still(page, `v1-two-ways-${view}`, WORKING)
        continue
      }
      // Not working: no strip, the message box as it always was.
      await go(page, 'idle')
      await page.mouse.move(0, 0)
      await still(page, `v1-idle-${view}`)
      const idleBox = await box(page.locator(phone ? '.composer-box' : '.footer'))
      let legacyBox = idleBox, legacyLine = idleBox
      // Working, in a thread that cannot queue: the same.
      await go(page, 'legacy')
      await page.mouse.move(0, 0)
      await still(page, `v1-unsupported-${view}`)
      if (after) {
        expect(await page.locator('.send-strip').count()).toBe(0)
        expect(await inline(page).count()).toBe(0)
        expect(await page.locator('.composer textarea').getAttribute('placeholder')).toMatch(/^Message /)
        // Its sides and bottom stay; the working line lies over the chat's kept room, as on main.
        legacyBox = await box(page.locator(phone ? '.composer-box' : '.footer'))
        legacyLine = await box(working(page))
        expect([legacyBox.x, legacyBox.right, legacyBox.bottom]).toEqual([idleBox.x, idleBox.right, idleBox.bottom])
        // A phone's send button as it always was; a computer has none (Enter sends), as Discord's.
        await page.locator('.composer textarea').fill(text)
        if (phone) expect(await page.locator('.composer .send').getAttribute('title')).toBe('Send (right-click to schedule)')
        else expect(await page.locator('.composer .send').count()).toBe(0)
        expect(await page.locator('.composer .spoken-way').count()).toBe(0)
        await page.locator('.composer textarea').fill('')
      }

      await go(page, 'working')
      await page.mouse.move(0, 0)
      await still(page, `v1-busy-interrupt-${view}`, WORKING)
      if (phone) {
        await page.setViewportSize({ width: 320, height: 844 })
        await page.waitForTimeout(200)
        await still(page, 'v1-busy-interrupt-phone-320', WORKING)
        await page.setViewportSize({ width: 390, height: 844 })
        await page.waitForTimeout(200)
      }
      if (!after) {
        // The same words typed in the same chat, for the other build to draw.
        await page.locator('.composer textarea').fill('@al')
        await page.locator('.palette.suggest').waitFor()
        await still(page, `v1-suggest-${view}`)
        await page.locator('.composer textarea').fill(text)
        await still(page, `v1-busy-queue-${view}`)
        await page.locator('.composer textarea').fill('')
        continue
      }
      // The line is the app's own working line: it says who is working and for how long, no
      // taller than in a thread that cannot queue, and the box is that thread's box: the same
      // sides, top and bottom. Nothing of the choice is on the line.
      const line = working(page)
      expect((await line.locator('.line-part .num').innerText()).replace(/\s+/g, ' ').trim()).toMatch(/^Studio is working · (\d+m )?\d+s$/)
      expect(await page.locator('.send-strip, .segmented, [role=radiogroup]').count()).toBe(0)
      const [offer, busyBox] = [await box(line), await box(page.locator(phone ? '.composer-box' : '.footer'))]
      expect({ line: [offer.x, offer.y, offer.height], box: [busyBox.x, busyBox.y, busyBox.right, busyBox.bottom] }).toEqual({ line: [legacyLine.x, legacyLine.y, legacyLine.height], box: [legacyBox.x, legacyBox.y, legacyBox.right, legacyBox.bottom] })
      expect(offer.bottom).toBeLessThanOrEqual(busyBox.y + 1)

      if (phone) {
        // No ways in the box; the send button holds them, and screen readers have them as buttons.
        expect(await inline(page).count()).toBe(0)
        await page.locator('.composer textarea').fill(text)
        expect(await page.locator('.composer .send').getAttribute('title')).toBe('Send (hold for more ways)')
        await expectAccent(page, page.locator('.composer .send'), 'backgroundColor')
        expect(await page.locator('.composer .spoken-way').evaluateAll((all) => all.map((b) => [b.getAttribute('aria-label'), b.getBoundingClientRect().width]))).toEqual([['Send, queued until this run ends', 1], ['Send to a fork', 1]])
        await page.locator('.composer textarea').fill('')
      } else {
        // Three ways after the emoji, inside the box at its right end, the emoji's size and on its
        // line. With nothing to send the first is muted; Queue and Fork can be chosen for the next
        // Enter. No send button.
        expect(await ways(page)).toEqual([['Interrupt', 'true'], ['Queue', null], ['Fork', null]])
        await page.locator('.composer textarea').fill(text)
        const [emoji, group, footer] = [await box(page.locator('.composer .emoji-button')), await box(inline(page)), await box(page.locator('.footer'))]
        expect(group.x).toBeGreaterThan(emoji.right - 1)
        expect(group.right).toBeLessThanOrEqual(footer.right)
        expect(footer.right - group.right).toBeLessThan(16)
        expect(Math.abs(group.y + group.height / 2 - (emoji.y + emoji.height / 2))).toBeLessThanOrEqual(1)
        expect(await inline(page).getByRole('button').evaluateAll((all) => all.map((b) => b.getBoundingClientRect().width))).toEqual([emoji.width, emoji.width, emoji.width])
        expect(await ways(page)).toEqual([['Interrupt', null], ['Queue', null], ['Fork', null]])
        expect(await page.locator('.composer .send').count()).toBe(0)
        // The way Enter takes is the go colour, green; the others stay grey.
        await expectAccent(page, inline(page).getByRole('button', { name: 'Interrupt' }), 'color')
        expect(await inline(page).getByRole('button', { name: 'Queue' }).evaluate((el) => getComputedStyle(el).color)).not.toBe(await inline(page).getByRole('button', { name: 'Interrupt' }).evaluate((el) => getComputedStyle(el).color))
        await page.mouse.move(0, 0)
        await still(page, `v1-busy-ways-${view}`, WORKING)
        await inline(page).getByRole('button', { name: 'Queue' }).hover()
        await page.locator('.tip').waitFor()
        expect(await shownText(page.locator('.tip'))).toBe('Queue (Alt+Enter): Waits until this run ends')
        await still(page, 'v1-tooltip-queue-desktop', WORKING)
        await inline(page).getByRole('button', { name: 'Fork' }).hover()
        await expect.poll(() => shownText(page.locator('.tip'))).toBe('Fork (Ctrl+Shift+Enter): A new thread answers; this run goes on')
        await page.mouse.move(0, 0)
        await page.locator('.composer textarea').fill('')
      }
      // Things that open above the box open above the line: the @ suggestions.
      await page.locator('.composer textarea').fill('@al')
      await page.locator('.palette.suggest').waitFor()
      await still(page, `v1-suggest-${view}`, WORKING)
      expect((await box(page.locator('.palette.suggest'))).bottom).toBeLessThanOrEqual((await box(page.locator(phone ? '.composer-box' : '.footer'))).y - 7)
      await page.locator('.composer textarea').fill('')
      if (phone) {
        // 320 wide: still one line, the box where it was.
        await page.setViewportSize({ width: 320, height: 844 })
        await page.waitForTimeout(200)
        expect((await box(working(page))).height).toBe(legacyLine.height)
        await page.setViewportSize({ width: 390, height: 844 })
      }
    }
    if (stage === 'two') return
    // His message is sent queued while the run goes on. On the desktop of this build it is sent
    // with the Queue in the box; for the other build the same message is posted for it to draw.
    const desktop = views[0]!.page
    if (after) {
      await desktop.locator('.composer textarea').fill(text)
      const posted = desktop.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`/channels/${ids.working}/messages`))
      await inline(desktop).getByRole('button', { name: 'Queue' }).click()
      expect((await posted).postDataJSON()).toMatchObject({ content: text, delivery: 'queue' })
      // The chat says "Queued", the box is empty and keeps the caret, and the ways are muted again.
      await desktop.locator('.message .queue-tag', { hasText: 'Queued' }).waitFor()
      expect(await desktop.locator('.composer textarea').inputValue()).toBe('')
      expect(await desktop.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA')
      expect(await ways(desktop)).toEqual([['Interrupt', 'true'], ['Queue', null], ['Fork', null]])
      // The bot's next report has it: the line counts it.
      const id = await hubId(desktop, text)
      await fields.queued(ids.working, id)
      await strip(desktop).getByRole('button', { name: '1 waiting' }).waitFor()
    } else {
      // The same message for the other build, as the hub keeps it.
      const m = await device.json<{ id: string }>(`/client/channels/${ids.working}/messages`, { method: 'POST', json: { content: text } })
      fields.onMessages.set(m.id, { delivery: 'queue' })
      await fields.queued(ids.working, m.id)
    }
    await ((await bot.channels.fetch(ids.working)) as ThreadChannel).send('-# ┣ bash pnpm vitest run tests/startup.test.ts')
    for (const { view, phone, page } of views) {
      await go(page, 'working')
      await page.locator('.message', { hasText: text }).waitFor()
      await page.mouse.move(0, 0)
      await still(page, `v1-queued-tag-${view}`, WORKING)
      if (!after || !phone) continue
      // With a count the line keeps to one line, at 390 and at 320.
      await strip(page).getByRole('button', { name: '1 waiting' }).waitFor()
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 })
        await page.waitForTimeout(200)
        expect(await fits(page), `fits at ${width}`).toBe(true)
        expect((await box(strip(page))).height).toBeLessThanOrEqual(24)
      }
      await still(page, 'v1-queued-tag-phone-320', WORKING)
    }
  } finally {
    for (const { context } of views) await context.close()
  }
}, 240_000)

// With the hub not offering the feature, nothing of it shows anywhere: no choice, no count, no
// tags, no Delivery field. (Pixels, against the other build's stills: the `unchanged` test.)
test.skipIf(!full)('flag off: the app is as it was', async () => {
  for (const view of ['desktop', 'phone'] as const) {
    const { context, page } = await open(view, undefined, false)
    try {
      for (const [key, name] of [['working', 'working'], ['queue', 'queue'], ['tags', 'tags']] as const) {
        await go(page, key)
        await page.mouse.move(0, 0)
        await still(page, `off-${name}-${view}`)
        if (!after) continue
        expect(await page.locator('.send-strip, .queue-tag, .segmented').count()).toBe(0)
        expect(await page.locator('.composer textarea').getAttribute('placeholder')).toMatch(/^Message /)
      }
      if (view === 'phone' || !after) continue
      await go(page, 'working')
      await page.locator('.composer textarea').fill('Rerun it')
      await page.getByRole('button', { name: 'Add to message' }).click()
      await page.getByRole('menuitem', { name: 'Schedule message' }).click()
      await page.getByRole('menuitem', { name: 'Pick a time' }).click()
      const dialog = page.getByRole('dialog', { name: 'Schedule message' })
      await dialog.waitFor()
      expect(await dialog.getByLabel('Delivery').count()).toBe(0)
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      // Alt+Enter sends as Enter does, with nothing about delivery.
      await go(page, 'idle')
      await page.locator('.composer textarea').fill('Thanks')
      const posted = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`/channels/${ids.idle}/messages`))
      await page.locator('.composer textarea').press('Alt+Enter')
      expect((await posted).postDataJSON()).not.toHaveProperty('delivery')
    } finally {
      await context.close()
    }
  }
}, 120_000)

test.skipIf(!full)('V2: the queue, the row actions, what is not delivered, the sleeping agent and a queue that is only the last report', async () => {
  for (const view of ['desktop', 'phone'] as const) {
    const phone = view === 'phone'
    const { context, page } = await open(view)
    const list = page.locator('.queue-list')
    const row = (text: string) => list.locator('.queue-row', { hasText: text })
    const openList = async () => { const b = strip(page).locator('.strip-count'); await (phone ? b.tap() : b.click()); await list.waitFor() }
    try {
      await fields.report(ids.queue, queueItems())
      await go(page, 'queue')
      await page.mouse.move(0, 0)
      await still(page, `v2-strip-${view}`, QUEUE)
      if (after) expect(await working(page).isVisible()).toBe(true)
      // Not working, with items still waiting: only the count.
      await go(page, 'leftover')
      await page.mouse.move(0, 0)
      await still(page, `v2-idle-count-${view}`)
      // Asleep: a moon, until when and why; no choice to make.
      await go(page, 'asleep')
      await page.mouse.move(0, 0)
      await still(page, `v2-asleep-${view}`)
      if (!after) continue
      expect((await strip(page).innerText()).replace(/\s+/g, ' ')).toContain(phone ? 'Asleep until 09:00' : 'Asleep until 09:00 · Waiting for the nightly build')
      expect(await strip(page).innerText()).not.toContain('Your next message wakes it')
      // A long reason is not cut by a count of characters: it runs to the end of the room the line has, and
      // the whole of it is one hover away, or one tap where there is no hover.
      const LONG_REASON = 'Phone overnight runs; the two layouts of the summary page to pick from; then the owners work their lists top to bottom and report at six'
      await fields.sleep(ids.asleep, { until: NOW + 18 * HOUR + 52 * MIN + 48 * SEC, reason: LONG_REASON })
      const whole = `Asleep until 09:00 · ${LONG_REASON}`
      if (phone) {
        await expect.poll(() => strip(page).locator('.strip-status').getAttribute('title').then((t) => t ?? strip(page).locator('.strip-status').getAttribute('data-tip'))).toBe(whole)
        await strip(page).locator('.strip-status').tap()
      } else {
        await expect.poll(() => strip(page).locator('.strip-step').evaluate((el) => el.textContent)).toBe(`· ${LONG_REASON}`)
        const room = await strip(page).evaluate((line) => {
          const step = line.querySelector<HTMLElement>('.strip-step')!
          const end = line.querySelector('.strip-count')?.getBoundingClientRect().left ?? line.getBoundingClientRect().right
          return { remaining: Math.round(end - step.getBoundingClientRect().right), cut: step.scrollWidth > step.clientWidth }
        })
        expect(room.remaining).toBeGreaterThanOrEqual(0)
        if (room.cut) expect(room.remaining).toBeLessThanOrEqual(12)
        await strip(page).locator('.strip-step').hover()
      }
      await expect.poll(() => page.locator('.tip.wide').innerText().catch(() => '')).toBe(whole)
      const tip = (await page.locator('.tip.wide').boundingBox())!
      expect(tip.x).toBeGreaterThanOrEqual(0)
      expect(tip.x + tip.width).toBeLessThanOrEqual(page.viewportSize()!.width)
      await page.mouse.move(0, 0)
      await fields.sleep(ids.asleep, { until: NOW + 18 * HOUR + 52 * MIN + 48 * SEC, reason: 'Waiting for the nightly build' })
      await expect.poll(() => strip(page).innerText()).toContain('Asleep until 09:00')
      // Three days away, "until 09:00" would read as tomorrow's.
      const far = NOW + 66 * HOUR + 52 * MIN + 48 * SEC
      await fields.sleep(ids.asleep, { until: far, reason: 'Waiting for the nightly build' })
      const day = await page.evaluate((t) => new Date(t).toLocaleDateString(undefined, { weekday: 'short' }), far)
      await expect.poll(() => strip(page).locator('.strip-status').innerText()).toBe(`Asleep until ${day} 09:00`)
      await still(page, `v2-asleep-far-${view}`)
      await fields.sleep(ids.asleep, { until: NOW + 18 * HOUR + 52 * MIN + 48 * SEC, reason: 'Waiting for the nightly build' })
      await expect.poll(() => strip(page).innerText()).toContain('Asleep until 09:00')
      // No run: the box offers Send and Fork, as in any idle thread that takes it.
      if (!phone) expect(await ways(page)).toEqual([['Send', 'true'], ['Queue', 'true'], ['Fork', null]])
      expect(await fits(page)).toBe(true)

      await go(page, 'queue')
      expect((await strip(page).locator('.strip-count').innerText()).replace(/\s+/g, ' ').trim()).toBe('4 waiting')
      expect(await fits(page)).toBe(true)
      await openList()
      await page.waitForTimeout(350)
      // In delivery order: his first, then a divider, then the agent's and the routine's.
      expect(await shownTexts(list.locator('.queue-who'))).toEqual(['You', 'You', 'Laptop', 'Routine: Nightly tests'])
      expect(await shownTexts(list.locator('.queue-text'))).toEqual(['When the migration passes, delete the old JSON loader', 'Post the before and after timings in this thread', 'Rebase onto main once the settings migration lands, then run the import benchmark again', 'Run the full test suite and post what fails'])
      expect(await shownText(list.locator('.queue-divider'))).toBe('From agents · after yours')
      expect(await list.locator('.queue-item').nth(2).locator('.queue-divider').count()).toBe(1)
      expect(await shownText(row('Post the before').locator('.queue-why'))).toBe('Not delivered: the machine was offline')
      expect(await row('Post the before').evaluate((el) => getComputedStyle(el, '::before').backgroundColor)).toBe('rgb(255, 77, 94)')
      const [listBox, footer, label] = [await box(page.locator('.wait-panel')), await box(page.locator(phone ? '.composer-box' : '.footer')), await box(strip(page).locator('.strip-count'))]
      // One container out of the count, wrapping it, its right edge on the box's, never over the box.
      expect(listBox.x <= label.x && listBox.right >= label.right && listBox.y <= label.y).toBe(true)
      expect(listBox.bottom).toBeLessThanOrEqual(footer.y)
      expect(listBox.right).toBeGreaterThanOrEqual(footer.right - 1)
      if (phone) {
        // The box's own edges, as every layer docked above it (it stood 4pt right of them).
        expect([listBox.x, listBox.right]).toEqual([footer.x, footer.right])
        // A hold on the row opens its actions in the menu. Of them the row draws Delete alone, its quick button (the
        // most used action stands on the row), and it is a finger's height or more.
        expect(await row('When the migration').locator('.queue-actions button').count()).toBe(0)
        expect(await row('When the migration').getByRole('button', { name: /^(Move first|Remove|Retry|Delete)$/i }).evaluateAll(all => all.map(b => b.getAttribute('aria-label')))).toEqual(['Delete'])
        expect((await box(row('When the migration').locator('.hold-row'))).height).toBeGreaterThanOrEqual(44)
      } else {
        expect(listBox.width).toBe(Math.min(560, footer.width))
        expect(await row('Rebase onto').locator('.queue-actions').evaluate((el) => getComputedStyle(el).opacity)).toBe('0')
      }
      await page.mouse.move(0, 0)
      await still(page, `v2-list-${view}`)
      if (!phone) {
        await row('Rebase onto').hover()
        expect(await row('Rebase onto').locator('.queue-actions button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))).toEqual(['Move first', 'Remove'])
        await page.waitForTimeout(250)
        await still(page, 'v2-row-hover-desktop')
        await row('Post the before').hover()
        expect(await row('Post the before').locator('.queue-actions button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))).toEqual(['Retry', 'Remove'])
        await page.waitForTimeout(250)
        await still(page, 'v2-undelivered-desktop')
        // The keyboard reaches the same actions, with a ring.
        await page.mouse.move(0, 0)
        await row('When the migration').locator('.queue-main').focus()
        await page.keyboard.press('Tab')
        await still(page, 'v2-row-focus-desktop')

        // Every action goes to the hub with the item's id, and the row says what came back.
        const acted = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`/threads/${ids.queue}/queue/actions`))
        await row('Run the full').hover()
        await row('Run the full').getByRole('button', { name: 'Move first' }).click()
        // The item and the action; the hub makes the bot's interaction of them.
        expect((await acted).postDataJSON()).toEqual({ item: 'k7f3d1', action: 'first' })
        await expect.poll(() => shownTexts(list.locator('.queue-who'))).toEqual(['Routine: Nightly tests', 'You', 'You', 'Laptop'])
        // No answer in three seconds.
        fields.script(ids.queue, 'k7f3c4', 'unanswered')
        await row('Rebase onto').hover()
        await row('Rebase onto').getByRole('button', { name: 'Remove' }).click()
        await row('Rebase onto').locator('.queue-note', { hasText: 'Waiting for the agent' }).waitFor()
        await row('Rebase onto').locator('.queue-note', { hasText: "The agent didn't answer. Try again." }).waitFor({ timeout: 6000 })
        // It had already started: said on the row, which then leaves.
        fields.script(ids.queue, 'k7f3a9', 'started')
        await row('When the migration').hover()
        await row('When the migration').getByRole('button', { name: 'Remove' }).click()
        await row('When the migration').locator('.queue-note', { hasText: 'Already started: it could not be removed' }).waitFor()
        await page.mouse.move(0, 0)
        await still(page, 'v2-row-outcomes-desktop')
        await row('When the migration').waitFor({ state: 'detached', timeout: 8000 })
        // The list changed under it: said on the row, and the list read again.
        fields.script(ids.queue, 'k7f3c4', 'not-current')
        const reread = page.waitForRequest((r) => r.method() === 'GET' && r.url().endsWith(`/threads/${ids.queue}/queue`))
        await row('Rebase onto').hover()
        await row('Rebase onto').getByRole('button', { name: 'Remove' }).click()
        await row('Rebase onto').locator('.queue-note', { hasText: 'Could not: the list changed' }).waitFor()
        await reread
        await row('Rebase onto').locator('.queue-note').waitFor({ state: 'detached', timeout: 8000 })
        // Gone from the bot's list already: the row leaves quietly.
        fields.script(ids.queue, 'k7f3c4', 'gone')
        await row('Rebase onto').hover()
        await row('Rebase onto').getByRole('button', { name: 'Remove' }).click()
        await row('Rebase onto').waitFor({ state: 'detached' })
        expect(await list.getByText('Could not').count()).toBe(0)
        // Retry clears what was not delivered; Remove takes a row away and says so on its message.
        await row('Post the before').hover()
        await row('Post the before').getByRole('button', { name: 'Retry' }).click()
        await row('Post the before').locator('.queue-why').waitFor({ state: 'detached' })
        await row('Post the before').hover()
        await row('Post the before').getByRole('button', { name: 'Remove' }).click()
        await row('Post the before').waitFor({ state: 'detached' })
        await page.keyboard.press('Escape')
        await list.waitFor({ state: 'detached' })
        await page.locator(`#m-${sent['undelivered']} .queue-tag`, { hasText: 'Removed from the queue' }).waitFor()
        // A row of his own message jumps to it.
        await fields.report(ids.queue, queueItems())
        await openList()
        await row('Post the before').locator('.queue-main').click()
        await page.locator(`#m-${sent['undelivered']}.highlight`).waitFor()
        await page.mouse.move(0, 0)
        await still(page, 'v2-row-jump-desktop')
        await list.waitFor({ state: 'detached' })
      }
      await page.keyboard.press('Escape')

      // Fifty items: the list scrolls inside six tenths of the window.
      // Fifty shown of 63: the count is all of them, and the list ends saying how many more.
      await fields.report(ids.queue, [...queueItems(), ...Array.from({ length: 46 }, (_, i): QueueItem => ({ id: `bulk-${i}`, from: { kind: i % 2 ? 'routine' : 'agent', name: i % 2 ? 'Hourly sync' : 'Laptop' }, text: `Check the import for batch ${i + 1} and report the rows it skipped`, queuedAt: NOW - (45 + i) * MIN }))], { total: 63 })
      await page.reload()
      await strip(page).locator('.strip-count', { hasText: '63 waiting' }).waitFor()
      await types(page, ids.queue)
      await openList()
      await page.waitForTimeout(350)
      const rows = await list.locator('.queue-rows').evaluate((el) => ({ shown: el.clientHeight, all: el.scrollHeight, window: innerHeight, count: el.querySelectorAll('.queue-row').length }))
      expect(rows.count).toBe(50)
      expect(await shownText(list.locator('.queue-more'))).toBe('and 13 more')
      expect(rows.shown).toBeLessThanOrEqual(Math.ceil(rows.window * 0.6))
      expect(rows.all).toBeGreaterThan(rows.shown)
      expect((await box(page.locator('.wait-panel'))).y).toBeGreaterThanOrEqual(0)
      await page.mouse.move(0, 0)
      await still(page, `v2-fifty-${view}`)
      await page.keyboard.press('Escape')

      // The machine went offline: the list is the last report, said so, and nothing in it can be changed.
      fields.mergeAuto.set(ids.queue, false)
      await fields.report(ids.queue, queueItems(), { reportedAt: NOW - 5 * MIN - 12 * SEC, unvouched: 'offline' })
      await page.reload()
      await strip(page).locator('.strip-count', { hasText: '4 waiting' }).waitFor()
      await types(page, ids.queue)
      if (!phone) expect((await strip(page).locator('.strip-count').innerText()).replace(/\s+/g, ' ').trim()).toBe('4 waiting · as of 14:02')
      await openList()
      await page.waitForTimeout(350)
      expect(await shownText(list.locator('.queue-stale'))).toBe('Last reported 14:02. The machine is offline.')
      if (!phone) await row('Rebase onto').hover()
      else if (!older) await holdRow(row('Rebase onto').locator('.hold-row'))
      // On touch Delete is in the menu a hold opens, and asks nothing first: its press is answered on the row.
      const remove = phone && !older ? menu(page).getByRole('menuitem', { name: 'Delete', exact: true }) : row('Rebase onto').getByRole('button', { name: 'Remove', exact: true })
      if (phone && !older) await remove.waitFor()
      else {
        expect(await remove.getAttribute('aria-disabled')).toBe('true')
        expect((await remove.getAttribute('title')) ?? (await remove.getAttribute('data-tip'))).toBe('Last reported 14:02. The machine is offline.')
      }
      // Not vouched for, with no reason given: one neutral sentence.
      await fields.report(ids.queue, queueItems(), { reportedAt: NOW - 5 * MIN - 12 * SEC, unvouched: true })
      await expect.poll(() => shownText(list.locator('.queue-stale'))).toBe('Last reported 14:02. The machine is not reporting now.')
      await fields.report(ids.queue, queueItems(), { reportedAt: NOW - 5 * MIN - 12 * SEC, unvouched: 'offline' })
      let asked = 0
      page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/queue/')) asked++ })
      await remove.dispatchEvent('click')
      await page.waitForTimeout(300)
      expect(asked).toBe(0)
      if (phone && !older) expect(await page.locator('.sheet.confirm').count()).toBe(0)
      expect(await list.locator('.queue-row').count()).toBe(4)
      // The press is answered on its row: why not now (item 25). A build from before has no answer.
      if (!older) expect(await shownText(row('Rebase onto').locator('.queue-note'))).toBe('Not now. Last reported 14:02. The machine is offline.')
      // The switch says why too: its line, its tooltip, what a screen reader hears; a press changes nothing.
      const auto = list.getByRole('switch', { name: 'Merge by themselves' })
      if (!older) {
        expect(await shownText(list.locator('.queue-auto-sub'))).toBe("Can't change now. Last reported 14:02. The machine is offline.")
        expect([await auto.getAttribute('aria-disabled'), await auto.getAttribute('aria-description')]).toEqual(['true', "Can't change now. Last reported 14:02. The machine is offline."])
        const checked = await auto.getAttribute('aria-checked')
        await auto.dispatchEvent('click')
        await page.waitForTimeout(200)
        expect([asked, await auto.getAttribute('aria-checked')]).toEqual([0, checked])
      }
      await still(page, `v2-unvouched-${view}`)
      if (shots) {
        await page.evaluate(() => { document.documentElement.dataset['theme'] = 'dark' })
        await still(page, `v2-unvouched-${view}-dark`)
        await page.evaluate(() => { delete document.documentElement.dataset['theme'] })
      }
      await page.keyboard.press('Escape')
      fields.mergeAuto.delete(ids.queue)
      await fields.report(ids.queue, queueItems())
    } finally {
      await context.close()
    }
  }
}, 240_000)

test.skipIf(!after)('merge: Merge with its count with two or more waiting, a switch to merge by themselves, and the merged item like the others', async () => {
  for (const view of ['desktop', 'phone'] as const) {
    const phone = view === 'phone'
    const { context, page } = await open(view)
    const list = page.locator('.queue-list')
    const openList = async () => { const b = strip(page).locator('.strip-count'); await (phone ? b.tap() : b.click()); await list.waitFor() }
    const press = (b: ReturnType<Page['locator']>) => (phone ? b.tap() : b.click())
    try {
      // The machine has not said whether it merges: no switch. One item: no Merge.
      fields.mergeAuto.delete(ids.queue)
      await fields.report(ids.queue, queueItems().slice(2, 3))
      await go(page, 'queue')
      await openList()
      expect(await list.locator('.queue-merge').count()).toBe(0)
      expect(await list.getByRole('switch').count()).toBe(0)
      await page.keyboard.press('Escape')
      await list.waitFor({ state: 'detached' })

      // Four waiting, the machine merges by hand: Merge at the head's right edge, the switch off.
      fields.mergeAuto.set(ids.queue, false)
      await fields.report(ids.queue, queueItems())
      await openList()
      await page.waitForTimeout(350)
      const merge = list.locator('.queue-merge')
      // It says how many it takes: three, for the one that was not delivered never reached the agent.
      if (!older) {
        expect((await merge.innerText()).trim()).toBe('Merge 3')
        expect(await shownText(list.locator('.queue-merge-says'))).toBe('3 will go as one. Left out: 1 not delivered.')
      }
      const head = list.locator('.queue-head')
      const [m, h] = [await box(merge), await box(head)]
      // A compact row button on both, still a 44pt touch area on phones.
      expect(m.height).toBe(32)
      expect(Math.abs(h.right - m.right - (phone ? 16 : 8))).toBeLessThanOrEqual(1)
      if (phone) expect(await merge.evaluate((el) => getComputedStyle(el, '::after').height)).toBe('44px')
      const toggle = list.getByRole('switch', { name: 'Merge by themselves' })
      expect(await toggle.getAttribute('aria-checked')).toBe('false')
      expect(await shownText(list.locator('.queue-auto-label'))).toBe('Merge by themselves')
      // The switch at the row's right edge, under the list.
      const [t, row] = [await box(toggle), await box(list.locator('.queue-auto'))]
      expect([t.width, t.height]).toEqual([40, 24])
      expect(Math.abs(row.right - t.right - 8)).toBeLessThanOrEqual(1)
      expect(t.y).toBeGreaterThan((await box(list.locator('.queue-rows'))).bottom - 1)
      await page.mouse.move(0, 0)
      await still(page, `merge-list-${view}`)
      // The Dark theme draws it with its own colours (theme tokens only).
      if (shots) {
        await page.evaluate(() => { document.documentElement.dataset['theme'] = 'dark' })
        await still(page, `merge-list-${view}-dark`)
        await page.evaluate(() => { delete document.documentElement.dataset['theme'] })
      }

      // Merge: the press goes as the bot's queue:merge:all; the three leave and one merged item waits, before the one not delivered.
      const acted = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`/threads/${ids.queue}/queue/actions`))
      await press(merge)
      expect((await acted).postDataJSON()).toEqual({ item: 'all', action: 'merge' })
      await expect.poll(() => list.locator('.queue-row').count()).toBe(2)
      const merged = list.locator('.queue-row').first()
      if (!older) {
        // The merged item says what it holds, and lists its parts in order, who and what (item 11).
        expect(await shownText(merged.locator('.queue-line .queue-who'))).toBe('You')
        expect(await merged.locator('.queue-line .queue-label').textContent()).toBe('merged')
        expect(await shownText(merged.locator('.queue-line .queue-text'))).toBe('3 messages as one')
        // (The stand-in bot sends its parts as the hub would after reading their messages.)
        expect(await merged.locator('.queue-part').count()).toBe(3)
        expect((await merged.locator('.queue-part .queue-text').allInnerTexts()).every((t) => t.length > 0)).toBe(true)
        // A message that went in says so where it was sent: Merged.
        await page.locator(`#m-${sent['queued']} .queue-tag`, { hasText: 'Merged' }).waitFor()
      }
      // Two are listed and one can go: Merge is off and says why. The merged item has no message to
      // jump to, and Remove still works on it.
      if (!older) {
        expect([(await merge.innerText()).trim(), await merge.getAttribute('aria-disabled')]).toEqual(['Merge', 'true'])
        expect(await shownText(list.locator('.queue-merge-says'))).toBe('Nothing to merge: only 1 can go. Left out: 1 not delivered.')
      }
      expect(await merged.locator('.queue-main[role="button"]').count()).toBe(0)
      if (!phone) await merged.hover()
      else if (!older) await holdRow(merged.locator('.hold-row').first())
      // A hold offers Delete in the menu, which asks first (jobs-queue-phone), and the row has it once as its quick
      // button (the most used action stands on the row); a desktop row keeps its Remove icon.
      if (phone && !older) {
        expect(await menu(page).getByRole('menuitem', { name: 'Delete', exact: true }).count()).toBe(1)
        expect(await merged.getByRole('button', { name: /^(Delete|Remove)$/ }).evaluateAll(all => all.map(b => b.getAttribute('aria-label')))).toEqual(['Delete'])
        await page.keyboard.press('Escape')
        await expect.poll(() => menu(page).count()).toBe(0)
      } else expect(await merged.getByRole('button', { name: 'Remove', exact: true }).count()).toBe(1)
      await page.mouse.move(0, 0)
      await still(page, `merge-merged-${view}`)
      if (shots) {
        await page.evaluate(() => { document.documentElement.dataset['theme'] = 'dark' })
        await still(page, `merge-merged-${view}-dark`)
        await page.evaluate(() => { delete document.documentElement.dataset['theme'] })
      }

      // The switch: on, as the bot's queue:merge:auto-on, and the machine's word sets it; then off again.
      await press(toggle)
      await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('true')
      expect(fields.merged.slice(-1)).toEqual(['auto-on'])
      await press(toggle)
      await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('false')
      expect(fields.merged.slice(-1)).toEqual(['auto-off'])

      // No answer: the line under the switch says so, in its own line's place, and the switch is as
      // the machine last said.
      if (!phone) {
        fields.script(ids.queue, 'merge:auto-on', 'unanswered')
        await press(toggle)
        await list.locator('.queue-auto-sub', { hasText: 'Waiting for the agent' }).waitFor()
        await list.locator('.queue-auto-sub', { hasText: "The agent didn't answer. Try again." }).waitFor({ timeout: 6000 })
        expect(await list.locator('.queue-merge-note').count()).toBe(0)
        expect(await toggle.getAttribute('aria-checked')).toBe('false')
      }
      await page.keyboard.press('Escape')
    } finally {
      fields.mergeAuto.delete(ids.queue)
      await fields.report(ids.queue, queueItems())
      await context.close()
    }
  }
}, 120_000)
// "N waiting": text only (hover brightens the words, no fill, never over the box), a chevron that
// points left before the count and turns up, and one container that grows upward and wraps it.
// With motion on: the open and close run on the container's own clock, and pressing it ten times
// fast ends where it should with no jump on the way. WAIT_VIDEO keeps a webm of the presses.
test.skipIf(!full)('waiting: the count is text, its chevron turns, the list grows out of it and back, ten fast presses flow', async () => {
  for (const view of ['desktop', 'phone'] as const) {
    const phone = view === 'phone'
    const video = process.env['WAIT_VIDEO'] ? path.join(process.env['WAIT_VIDEO'], `${stage}-${view}`) : undefined
    const { context, page } = await open(view, undefined, true, { motion: true, video })
    const label = () => strip(page).locator('.strip-count')
    const press = () => (phone ? label().tap() : label().click())
    try {
      await fields.report(ids.queue, queueItems())
      await go(page, 'queue')
      await label().waitFor()
      await page.mouse.move(0, 0)
      await page.waitForTimeout(300)
      await still(page, `wait-closed-${view}`)
      if (!phone) {
        await label().hover()
        await page.waitForTimeout(300)
        await still(page, `wait-hover-${view}`)
      }
      if (after) {
        const look = await label().evaluate((el) => { const s = getComputedStyle(el), svg = getComputedStyle(el.querySelector('svg')!); return { fill: s.backgroundColor, color: s.color, turn: svg.rotate } })
        expect(look.fill).toBe('rgba(0, 0, 0, 0)')
        expect(look.turn).toBe('90deg')
        expect((await box(label().locator('svg'))).right).toBeLessThanOrEqual((await box(label().locator('span').first())).x)
        // The count never reaches over the box.
        expect((await box(label())).bottom).toBeLessThanOrEqual((await box(page.locator(phone ? '.composer-box' : '.footer'))).y)
      }
      await press()
      await page.mouse.move(0, 0)
      await page.waitForTimeout(600)
      await still(page, `wait-open-${view}`)
      if (!after) {
        await page.keyboard.press('Escape')
        continue
      }
      const panel = page.locator('.wait-panel')
      const shape = () => panel.evaluate((el) => ({ clip: getComputedStyle(el).clipPath, opacity: getComputedStyle(el).opacity }))
      expect(await shape()).toEqual({ clip: 'inset(0px round 10px)', opacity: '1' })
      // Its rule is the panel itself, a pixel around its ground: both are cut to the growing shape,
      // so the rule and the corners travel with the edge instead of waiting at the full size.
      const ground = page.locator('.wait-panel > .wait-body')
      expect(await ground.evaluate((el) => getComputedStyle(el).clipPath)).toBe('inset(0px round 9px)')
      const [rim, inner] = [await box(panel), await box(ground)]
      expect([inner.x - rim.x, inner.y - rim.y, rim.right - inner.right, rim.bottom - inner.bottom].map(Math.round)).toEqual([1, 1, 1, 1])
      const cuts = await panel.evaluate((el) => [el.style.getPropertyValue('--from'), el.style.getPropertyValue('--from-in')].map((c) => c.replace(/ round .*/, '')))
      expect(cuts[0]).toBe(cuts[1])
      expect(await label().evaluate((el) => getComputedStyle(el.querySelector('svg')!).rotate)).toBe('180deg')
      expect(await label().getAttribute('aria-expanded')).toBe('true')
      // The container wraps the count.
      const [card, count] = [await box(panel), await box(label())]
      expect(card.x <= count.x && card.right >= count.right && card.y <= count.y && card.bottom >= count.bottom - 1).toBe(true)
      // Escape puts it away, back into the count.
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
      expect(await label().getAttribute('aria-expanded')).toBe('false')

      // Ten fast presses. Each turn starts the container's new motion from where it was at the press
      // (read from the transition the browser makes, against the edge at the pointer going down),
      // never from either end, and the tenth leaves it closed and gone.
      await page.evaluate(() => {
        const w = window as unknown as { flips: Array<[number | null, number]> }
        const edge = (clip: string, el: Element) => parseFloat(/inset\(([\d.-]+)px/.exec(clip)?.[1] ?? '0') / el.getBoundingClientRect().height
        let down: number | null = null
        w.flips = []
        document.addEventListener('pointerdown', () => { const el = document.querySelector('.wait-panel'); down = el ? edge(getComputedStyle(el).clipPath, el) : null }, true)
        new MutationObserver((list) => {
          for (const m of list) {
            const el = m.target as HTMLElement
            const run = el.getAnimations().find((a) => (a as CSSTransition).transitionProperty === 'clip-path') as CSSTransition | undefined
            const from = run ? String((run.effect as KeyframeEffect).getKeyframes()[0]!['clipPath']) : getComputedStyle(el).clipPath
            w.flips.push([down, edge(from, el)])
          }
        }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['data-open'] })
      })
      for (let i = 0; i < 10; i++) { await press(); await page.waitForTimeout(45) }
      await panel.waitFor({ state: 'detached' })
      const flips = await page.evaluate(() => (window as unknown as { flips: Array<[number | null, number]> }).flips)
      expect(flips.length).toBeGreaterThanOrEqual(10)
      for (const [down, from] of flips) if (down !== null) expect(Math.abs(from - down)).toBeLessThan(0.3)
      expect(await label().getAttribute('aria-expanded')).toBe('false')
      // Pressed an odd number of times it stays open, its rows there as before.
      for (let i = 0; i < 9; i++) { await press(); await page.waitForTimeout(45) }
      await expect.poll(() => shape(), { timeout: 3000 }).toEqual({ clip: 'inset(0px round 10px)', opacity: '1' })
      expect(await page.locator('.wait-panel .queue-row').count()).toBe(4)
      // A press elsewhere puts it away.
      await page.mouse.click(phone ? 200 : 700, 300)
      await panel.waitFor({ state: 'detached' })
      // With motion reduced it is there or not there, at once: nothing grows or turns.
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await press()
      expect(await shape()).toEqual({ clip: 'inset(0px round 10px)', opacity: '1' })
      expect(await panel.evaluate((el) => el.getAnimations({ subtree: true }).length + (el.closest('.send-strip')!.querySelector('.strip-count svg')!.getAnimations().length))).toBe(0)
      expect(await panel.evaluate((el) => parseFloat(getComputedStyle(el).transitionDuration))).toBe(0)
      await press()
      await panel.waitFor({ state: 'detached' })
    } finally {
      await context.close()
    }
  }
}, 240_000)

test.skipIf(!full)('tags: where each queued and fork message stands, after its time', async () => {
  // The phone first: the desktop walk goes on to change what the tags say.
  for (const view of ['phone', 'desktop'] as const) {
    const { context, page } = await open(view)
    try {
      await go(page, 'tags')
      await page.mouse.move(0, 0)
      await still(page, `tags-${view}`)
      // Each of those messages alone, for the pairs.
      if (shots) for (const key of ['delivered', 'removed', 'dropped', 'unknown', 'forkDone', 'tagUndelivered', 'starting', 'tagQueued']) await page.locator(`#m-${sent[key]}`).screenshot({ path: path.join(shots!, `${stage}-tagrow-${key}-${view}.png`), animations: 'disabled' })
      if (after) expect(await working(page).isVisible()).toBe(true)
      if (!after) continue
      const tag = (key: string) => page.locator(`#m-${sent[key]} .queue-tag`)
      expect(await tag('delivered').count()).toBe(0)
      expect(await shownText(tag('removed'))).toBe('Removed from the queue')
      expect((await tag('dropped').innerText()).replace(/\s+/g, ' ')).toBe('Not run: the queue was lost in a restart Send again')
      expect(await shownText(tag('unknown'))).toBe('Not known whether this ran')
      expect(await shownText(tag('forkDone'))).toBe('Fork')
      expect(await shownText(tag('tagUndelivered'))).toBe('Not delivered: the machine was offline')
      expect(await shownText(tag('starting'))).toBe('Starting a fork')
      expect(await shownText(tag('tagQueued'))).toBe('Queued')
      const danger = 'rgb(255, 138, 150)'
      expect(await Promise.all(['dropped', 'tagUndelivered', 'tagQueued'].map((key) => tag(key).evaluate((el) => getComputedStyle(el).color)))).toEqual([danger, danger, 'rgb(142, 142, 154)'])
      if (view === 'phone') continue
      // "Send again" puts the words back in the message box and sends nothing.
      let posts = 0
      page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/messages')) posts++ })
      await tag('dropped').getByRole('button', { name: 'Send again' }).click()
      await expect.poll(() => page.locator('.composer textarea').inputValue()).toBe('Run the full suite once more before you stop')
      expect(posts).toBe(0)
      await page.locator('.composer textarea').fill('')
      // The runner reports the fork: the message links to it, and a notice says so once.
      await fields.leave(ids.tags, 'r-41d', 'delivered', ids.fork)
      await tag('starting').filter({ hasText: 'Fork' }).and(page.locator('button')).waitFor()
      await page.locator('.snackbar', { hasText: 'Fork started' }).getByRole('button', { name: 'Open' }).waitFor()
      await page.mouse.move(0, 0)
      await still(page, 'tags-fork-started-desktop')
      // Open shows it the way the app opens any thread from here: beside the run it left.
      await page.locator('.snackbar').getByRole('button', { name: 'Open' }).click()
      await page.locator('.chat-header', { hasText: 'Fork: which lockfile is right' }).waitFor()
      await page.mouse.move(0, 0)
      await page.waitForTimeout(300)
      await still(page, 'tags-fork-open-desktop')
    } finally {
      await context.close()
    }
  }
}, 120_000)

test.skipIf(!full)('the schedule dialog asks the same for a message scheduled into an agent thread', async () => {
  const { context, page } = await open('desktop')
  try {
    await go(page, 'working')
    await page.locator('.composer textarea').fill('Rerun the start benchmark and post the numbers')
    await page.getByRole('button', { name: 'Add to message' }).click()
    await page.getByRole('menuitem', { name: 'Schedule message' }).click()
    await page.getByRole('menuitem', { name: 'Pick a time' }).click()
    const dialog = page.getByRole('dialog', { name: 'Schedule message' })
    await dialog.waitFor()
    await page.mouse.move(0, 0)
    await page.waitForTimeout(300)
    await still(page, 'schedule-desktop')
    if (!after) return
    const choice = dialog.getByLabel('Delivery')
    expect(await shownTexts(choice.locator('option'))).toEqual(['Interrupt if the agent is working', 'Queue if the agent is working'])
    expect(await choice.inputValue()).toBe('interrupt')
    await choice.selectOption('queue')
    const posted = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/client/schedules'))
    await dialog.getByRole('button', { name: 'Schedule' }).click()
    expect((await posted).postDataJSON()).toMatchObject({ kind: 'message', delivery: 'queue' })
    // The dialog goes once the hub has answered and takes its history entry back with it, a step that
    // lands a moment later: an address sent from outside while it is on its way is undone by it.
    await dialog.waitFor({ state: 'detached' })
    await page.waitForFunction(() => !history.state?.layers?.length)
    // A thread that cannot queue is not asked.
    await go(page, 'legacy')
    await page.locator('.composer textarea').fill('Rerun it')
    await page.getByRole('button', { name: 'Add to message' }).click()
    await page.getByRole('menuitem', { name: 'Schedule message' }).click()
    await page.getByRole('menuitem', { name: 'Pick a time' }).click()
    await dialog.waitFor()
    expect(await dialog.getByLabel('Delivery').count()).toBe(0)
  } finally {
    await context.close()
  }
}, 60_000)

// With no run going, a thread that takes the choice still offers it in the same place: Send (the
// default), Queue greyed with nothing to wait behind, and Fork. The box does not move when the agent
// starts, and the ways become Interrupt, Queue and Fork. A fork sent from here opens its thread
// when it is made, if he waited in this thread.
// The phone's ways, as screen readers have them beside Send (the hold draws them: the `hold` test).
const spoken = (page: Page) => page.locator('.composer .spoken-way').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))
test.skipIf(!full)('idle: Send, Queue greyed and Fork; the box keeps its place as the agent starts; a fork opens its thread', async () => {
  // The phone first: the desktop goes on to send in these threads, which starts their agents.
  for (const view of ['phone', 'desktop'] as const) {
    const phone = view === 'phone'
    const { context, page } = await open(view)
    try {
      await go(page, 'calm')
      await page.mouse.move(0, 0)
      await still(page, `idle-${view}`)
      const input = page.locator('.composer textarea')
      if (after) {
        // Nothing on the line: no strip, no working dots, no text.
        if (!phone) await inline(page).waitFor()
        expect(await strip(page).count()).toBe(0)
        expect(await working(page).count()).toBe(0)
        expect(await input.getAttribute('placeholder')).toMatch(/^Message /)
        if (!phone) {
          expect(await ways(page)).toEqual([['Send', 'true'], ['Queue', 'true'], ['Fork', null]])
          await input.fill('Which of the two badges is stale?')
          expect(await ways(page)).toEqual([['Send', null], ['Queue', 'true'], ['Fork', null]])
          // Send, what Enter does, is the go colour: green in both themes.
          await expectAccent(page, inline(page).getByRole('button', { name: 'Send' }), 'color')
          // Queue cannot be used: a click sends nothing, and its tooltip says why.
          const sent = fields.sent.length
          await inline(page).getByRole('button', { name: 'Queue' }).dispatchEvent('click')
          await inline(page).getByRole('button', { name: 'Queue' }).hover()
          await page.locator('.tip', { hasText: 'Queue (Alt+Enter): Nothing to wait behind: the agent is not working' }).waitFor()
          await still(page, 'idle-queue-tip-desktop')
          expect(fields.sent.length).toBe(sent)
          expect(await input.inputValue()).toBe('Which of the two badges is stale?')
          await page.mouse.move(0, 0)
        } else {
          await input.fill('Which of the two badges is stale?')
          expect(await spoken(page)).toEqual(['Send to a fork'])
        }
      } else await input.fill('Which of the two badges is stale?')
      await page.mouse.move(0, 0)
      await still(page, `idle-fork-${view}`)
      await input.fill('')

      // The agent starts: the box keeps its place, the working line comes in above it, the ways change.
      await go(page, 'waking')
      await page.mouse.move(0, 0)
      if (after) await input.fill('Also the 16px one')
      await still(page, `switch-idle-${view}`)
      const boxOf = () => box(page.locator(phone ? '.composer-box' : '.footer'))
      const idleBox = after ? await boxOf() : null
      const th = (await bot.channels.fetch(ids.waking)) as ThreadChannel
      await th.send('-# ┣ read assets/icons')
      await types(page, ids.waking)
      await page.mouse.move(0, 0)
      await still(page, `switch-working-${view}`)
      if (after) {
        if (phone) await expect.poll(() => spoken(page)).toEqual(['Send, queued until this run ends', 'Send to a fork'])
        else await expect.poll(() => ways(page)).toEqual([['Interrupt', null], ['Queue', null], ['Fork', null]])
        expect(await boxOf()).toEqual(idleBox)
        // The line is above the message box.
        expect((await box(working(page))).bottom).toBeLessThanOrEqual(idleBox!.y + 1)
        await input.fill('')
      }
      // The run ends again, for the next view.
      await th.send(`Done: the 1024 icon was soft, now redrawn.\n${FOOTER}`)
      await working(page).waitFor({ state: 'detached', timeout: 15_000 })
      if (!after) continue

      // A fork sent from an idle thread: when its thread is made, the app moves to it. On a phone
      // through its button for screen readers, on a desktop with the Fork in the box.
      const from = phone ? 'calm2' : 'calm'
      await go(page, from)
      await input.fill('Which of the two badges is stale?')
      const posted = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(`/channels/${ids[from]}/messages`))
      await (phone ? page.getByRole('button', { name: 'Send to a fork' }).dispatchEvent('click') : inline(page).getByRole('button', { name: 'Fork' }).click())
      const sentId = ((await (await posted).json()) as { id: string }).id
      expect(fields.sent.at(-1)).toMatchObject({ content: 'Which of the two badges is stale?', delivery: 'fork' })
      await page.locator(`#m-${sentId} .queue-tag`, { hasText: 'Starting a fork' }).waitFor()
      // A fork never starts a turn here: the ways stay Send, Queue greyed and Fork.
      if (!phone) await expect.poll(() => ways(page)).toEqual([['Send', 'true'], ['Queue', 'true'], ['Fork', null]])
      expect(await working(page).count()).toBe(0)
      await page.mouse.move(0, 0)
      await still(page, `fork-open-before-${view}`)
      await fields.queued(ids[from], sentId)
      await fields.leave(ids[from], `q${sentId}`, 'delivered', ids.forked)
      await page.waitForURL(new RegExp(`#/c/${ids.forked}$`))
      await page.locator('.chat-header', { hasText: 'Fork: which badge is stale' }).waitFor()
      expect(await page.locator('.snackbar', { hasText: 'Fork started' }).count()).toBe(0)
      await page.mouse.move(0, 0)
      await page.waitForTimeout(300)
      await still(page, `fork-open-after-${view}`)
      if (phone) continue
      // Typed since sending: no move, the notice with Open instead. Sent with Ctrl+Shift+Enter.
      await go(page, 'calm')
      await input.fill('And the other badge?')
      const again = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(`/channels/${ids.calm}/messages`))
      await input.press('Control+Shift+Enter')
      const second = ((await (await again).json()) as { id: string }).id
      expect(fields.sent.at(-1)).toMatchObject({ content: 'And the other badge?', delivery: 'fork' })
      await input.fill('meanwhile')
      await fields.queued(ids.calm, second)
      await fields.leave(ids.calm, `q${second}`, 'delivered', ids.forked)
      await page.locator('.snackbar', { hasText: 'Fork started' }).getByRole('button', { name: 'Open' }).waitFor()
      expect(page.url()).toMatch(new RegExp(`#/c/${ids.calm}$`))
    } finally {
      await context.close()
    }
  }
}, 180_000)

test.skipIf(!after)('behaviour: the keyboard, one queued message with Alt+Enter, a plain send, and what is left when the run ends', async () => {
  const { context, page } = await open('desktop')
  try {
    await go(page, 'scratch')
    const input = page.locator('.composer textarea')
    const bodies: Array<Record<string, unknown>> = []
    page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith(`/channels/${ids.scratch}/messages`)) bodies.push(r.postDataJSON() as Record<string, unknown>) })
    expect(await working(page).isVisible()).toBe(true)
    // The ways are Tab stops after the emoji, each with its ring, and Enter on one sends that way.
    await input.fill('Then check the lockfile')
    await input.focus()
    const tabs: Array<string | null> = []
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Tab')
      tabs.push(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? null))
    }
    expect(tabs).toEqual(['Emoji', 'Interrupt', 'Queue', 'Fork'])
    await page.keyboard.press('Shift+Tab')
    expect(await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)).toBe('solid')
    await still(page, 'v1-focus-ring-desktop')
    await page.keyboard.press('Enter')
    await expect.poll(() => bodies.length).toBe(1)
    expect(bodies[0]).toMatchObject({ content: 'Then check the lockfile', delivery: 'queue' })
    await page.locator('.message', { hasText: 'Then check the lockfile' }).locator('.queue-tag', { hasText: 'Queued' }).waitFor()
    bodies.length = 0
    // Shift+Enter is a new line, never a send.
    await input.focus()
    await input.fill('One')
    await input.press('Shift+Enter')
    await page.waitForTimeout(200)
    expect(bodies.length).toBe(0)
    expect(await input.inputValue()).toBe('One\n')

    // A plain Enter interrupts, as always: nothing about delivery is sent.
    await input.fill('Stop, use the other branch')
    await input.press('Enter')
    await expect.poll(() => bodies.length).toBe(1)
    expect(bodies[0]).not.toHaveProperty('delivery')
    // Alt+Enter queues this one message; the next Enter interrupts again.
    await input.fill('Then run the tests')
    await input.press('Alt+Enter')
    await expect.poll(() => bodies.length).toBe(2)
    expect(bodies[1]).toMatchObject({ content: 'Then run the tests', delivery: 'queue' })
    const queuedTag = page.locator('.message', { hasText: 'Then run the tests' }).locator('.queue-tag')
    await queuedTag.filter({ hasText: 'Queued' }).waitFor()
    expect(await page.locator('.message', { hasText: 'Stop, use the other branch' }).locator('.queue-tag').count()).toBe(0)
    // Not in the list yet, and no outcome: a report from before it was sent changes nothing.
    await fields.report(ids.scratch, [], { reportedAt: NOW - SEC })
    await page.waitForTimeout(300)
    expect(await shownText(queuedTag)).toBe('Queued')
    // A fork (Ctrl+Shift+Enter) is an item until the runner has made its thread.
    await input.fill('Why is the footer a separate message?')
    await input.press('Control+Shift+Enter')
    await expect.poll(() => bodies.length).toBe(3)
    expect(bodies[2]).toMatchObject({ delivery: 'fork' })
    await page.locator('.message', { hasText: 'Why is the footer' }).locator('.queue-tag', { hasText: 'Starting a fork' }).waitFor()
    // The bot's next report lists both.
    const [queuedId, forkId] = [await hubId(page, 'Then run the tests'), await hubId(page, 'Why is the footer')]
    await fields.report(ids.scratch, [{ id: 'q-a', messageId: queuedId, queuedAt: NOW }, { id: 'q-b', messageId: forkId, queuedAt: NOW }])
    await strip(page).getByRole('button', { name: '2 waiting' }).waitFor()
    expect(await shownText(queuedTag)).toBe('Queued')
    // A queued message that a report made after it does not list, with no outcome: not known.
    await input.fill('Also bump the version')
    await input.press('Alt+Enter')
    const unknown = page.locator('.message', { hasText: 'Also bump the version' }).locator('.queue-tag')
    await unknown.filter({ hasText: 'Queued' }).waitFor()
    await fields.report(ids.scratch, fields.read(ids.scratch)!.items, { reportedAt: NOW + 5 * SEC })
    await unknown.filter({ hasText: 'Not known whether this ran' }).waitFor()

    // The run ends with messages still waiting: the ways are Send and Fork again, the count stays.
    await ((await bot.channels.fetch(ids.scratch)) as ThreadChannel).send(`Stopped and switched branches.\n${FOOTER}`)
    await working(page).waitFor({ state: 'detached' })
    await inline(page).getByRole('button', { name: 'Send' }).waitFor()
    // With no run to wait behind, Alt+Enter is a plain send.
    await input.fill('Carry on')
    await input.press('Alt+Enter')
    await expect.poll(() => bodies.length).toBe(5)
    expect(bodies[4]).not.toHaveProperty('delivery')
    expect(await input.getAttribute('placeholder')).toMatch(/^Message /)
    await strip(page).getByRole('button', { name: '2 waiting' }).waitFor()
    await page.mouse.move(0, 0)
    await still(page, 'v2-run-ended-desktop')
    // They leave: the queued one was delivered, the fork was made. The count goes; the choice stays.
    const queue = fields.read(ids.scratch)!.items
    await fields.leave(ids.scratch, queue[0]!.id, 'delivered')
    await fields.leave(ids.scratch, queue[1]!.id, 'delivered', ids.fork)
    await strip(page).locator('.strip-count').waitFor({ state: 'detached' })
    expect(await page.locator('.message', { hasText: 'Then run the tests' }).locator('.queue-tag').count()).toBe(0)
    await page.locator('.message', { hasText: 'Why is the footer' }).getByRole('button', { name: 'Fork' }).waitFor()
    // A sleep goes by this device's clock: shown until its time, gone once that has passed.
    await fields.sleep(ids.asleep, { until: NOW + 2 * SEC, reason: 'Waiting for the nightly build' })
    await go(page, 'asleep')
    await strip(page).getByText('Asleep', { exact: true }).waitFor()
    await page.clock.setFixedTime(NOW + 3 * SEC)
    await strip(page).getByText('Asleep', { exact: true }).waitFor({ state: 'detached' })
    expect(await strip(page).locator('.strip-moon').count()).toBe(0)
    await page.clock.setFixedTime(NOW)
    await fields.sleep(ids.asleep, { until: NOW + 18 * HOUR + 52 * MIN + 48 * SEC, reason: 'Waiting for the nightly build' })
  } finally {
    await context.close()
  }
}, 120_000)

// Where nothing is offered, nothing changed: an idle thread, and a working one that cannot queue,
// are the same picture from both builds, pixel for pixel.
test.skipIf(!after || !shots)('unchanged: where nothing is offered the app draws as the other build does', async () => {
  // Idle and a thread whose bot does not take it, with the feature on; and with the hub not
  // offering the feature at all, a working thread, a thread with queued messages and the tags thread.
  // A desktop's working line no longer has a fill of its own (the row test checks it): only a
  // phone's, and a desktop with no line, are compared.
  const same: Array<[before: string, after: string]> = [
    ...['v1-idle-desktop', 'v1-idle-phone', 'v1-unsupported-phone'].map((n): [string, string] => [n, n]),
    ...(['phone'] as const).flatMap((v): Array<[string, string]> => [`off-working-${v}`, `off-queue-${v}`, `off-tags-${v}`].map((n): [string, string] => [n, n])),
  ]
  for (const [beforeName, name] of same) {
    const before = path.join(shots!, `before-${beforeName}.png`)
    if (!fs.existsSync(before)) return
    const [a, b] = await Promise.all([before, path.join(shots!, `after-${name}.png`)].map((file) => sharp(file).raw().toBuffer()))
    // Same layout and styles; Chromium now and then rasterises a few edge pixels of the header
    // glyphs a shade apart between runs of the same build, so a handful of faint ones may differ.
    let off = 0
    // A step of one or two in a channel is the compositor's rounding, not a drawn difference.
    for (let i = 0; i < a!.length; i++) if (Math.abs(a![i]! - b![i]!) > 40) off = Infinity; else if (Math.abs(a![i]! - b![i]!) > 2) off++
    expect(off, name).toBeLessThanOrEqual(3 * 64)
  }
})

// `before | after`, one picture for each part and size, small enough to read in a chat.
test.skipIf(!after || !shots)('pairs: before and after side by side', async () => {
  const pairs: Array<[out: string, name: string, each: number]> = [
    ['v1-desktop', 'v1-busy-queue-desktop', 990], ['v1-phone', 'v1-busy-queue-phone', 780],
    ['v2-desktop', 'v2-list-desktop', 990], ['v2-phone', 'v2-list-phone', 780],
    ['v3-desktop', 'v3-ledger-desktop', 990], ['v3-phone', 'v3-ledger-phone', 780],
  ]
  for (const [out, name, each] of pairs) {
    const before = path.join(shots!, `before-${name.replace('v2-list', 'v2-strip')}.png`)
    if (!fs.existsSync(before)) return
    const label = (text: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${each}" height="36"><rect width="100%" height="100%" fill="#060608"/><text x="12" y="24" font-family="sans-serif" font-size="15" font-weight="600" fill="#a3a3ae">${text}</text></svg>`)
    const side = async (file: string) => sharp(file).resize({ width: each }).png().toBuffer()
    const [a, b] = [await side(before), await side(path.join(shots!, `after-${name}.png`))]
    const height = Math.max((await sharp(a).metadata()).height!, (await sharp(b).metadata()).height!)
    const gap = 16
    await sharp({ create: { width: each * 2 + gap, height: height + 36, channels: 3, background: '#060608' } })
      .composite([{ input: label('Before'), left: 0, top: 0 }, { input: label('After'), left: each + gap, top: 0 }, { input: a, left: 0, top: 36 }, { input: b, left: each + gap, top: 36 }])
      .png().toFile(path.join(shots!, `${out}.png`))
    expect((await sharp(path.join(shots!, `${out}.png`)).metadata()).width).toBeLessThanOrEqual(2000)
  }
})

// Last, as it sends into a thread the pictures above show. A voice note goes the way a typed
// message would: the way chosen as it is sent, and a note kept unsent keeps that way.
test.skipIf(!after)('an empty fork recording cannot change the next interrupted note into a fork', async () => {
  const { context, page } = await open('desktop')
  try {
    await go(page, 'spoken')
    await page.evaluate(() => {
      let first = true
      window.MediaRecorder = class extends MediaRecorder {
        override start(slice?: number) {
          if (first) {
            first = false
            this.ondataavailable = null
          } else {
            this.addEventListener('dataavailable', (e) => {
              if (e.data.size > 1024) this.stream.getTracks()[0]!.dispatchEvent(new Event('ended'))
            })
          }
          super.start(slice)
        }
      }
    })
    const mic = page.getByRole('button', { name: 'Record a voice message' })
    await mic.click()
    // The bar acknowledges touch before the stream opens. Only a locked
    // recorder can accept Enter; exercise a real empty take, not a pending mic.
    await page.locator('.recording-label[aria-busy="false"]').waitFor()
    await page.keyboard.press('Control+Shift+Enter')
    await page.locator('.recording-label').waitFor({ state: 'detached' })
    await mic.click()
    const retry = page.getByRole('group', { name: 'Voice recording' }).getByRole('button', { name: 'Retry' })
    await retry.waitFor()
    const post = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`/channels/${ids.spoken}/messages`))
    await retry.click()
    expect((await post).postDataJSON()).not.toHaveProperty('delivery')
  } finally { await context.close() }
}, 60_000)

for (const theme of ['vocorum', 'dark']) for (const way of ['Queue', 'Interrupt', 'Fork']) test.skipIf(!after)(`staged way ${way} preserves subsequent edits ${theme}`, async () => {
  const { context, page } = await open('desktop')
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  try {
    await page.addInitScript(v => localStorage.setItem('theme',v), theme)
    const agent = await bot.channels.fetch(ids.scratch) as ThreadChannel
    const sent = await agent.send(`Question ${way} ${theme}`)
    await go(page, 'scratch')
    const box = page.locator('.composer textarea'), pick = page.locator('.composer input[type=file]')
    const posts: Record<string, unknown>[] = [], uploads = new Map<string,string>()
    await page.route('**/client/uploads', async route => {
      const res = await route.fetch()
      uploads.set((await res.json()).id,route.request().postDataBuffer()!.toString())
      if (route.request().postDataBuffer()!.toString() === 'initial bytes') await hold
      await route.fulfill({response:res})
    })
    await page.route('**/client/channels/*/messages', route => {
      if (route.request().method() === 'POST') posts.push(route.request().postDataJSON())
      return route.fallback()
    })
    await types(page,ids.scratch)
    const message = page.locator(`#m-${sent.id}`)
    const ref = (await message.getAttribute('id'))!.slice(2)
    await message.locator('.markdown').first().click({ button: 'right' })
    await page.getByRole('menuitem',{name:'Reply',exact:true}).click()
    const text = `Follow up ${way}`
    await box.fill(text)
    await pick.setInputFiles({name:'report.txt', mimeType:'text/plain',buffer:Buffer.from('initial bytes')})
    await expect.poll(() => uploads.size).toBe(1)
    await inline(page).getByRole('button',{name:way,exact:true}).click()
    // Words, file and reply are the message's; the box is free for the next, here the same words and a reply too.
    await expect.poll(() => page.locator('.reply-ping').count()).toBe(0)
    expect(await box.inputValue()).toBe('')
    await box.fill('new draft')
    await box.fill(text)
    await message.locator('.markdown').first().click({ button: 'right' })
    await page.getByRole('menuitem',{name:'Reply',exact:true}).click()
    await page.locator('.reply-ping').click()
    await pick.setInputFiles({name:'next.txt',mimeType:'text/plain',buffer:Buffer.from('next bytes')})
    await expect.poll(() => uploads.size).toBe(2)
    const peer = await context.newPage()
    await visit(peer, page.url())
    await peer.locator('.composer textarea').waitFor()
    await peer.evaluate(() => window.dispatchEvent(new Event('online')))
    await page.clock.setFixedTime(NOW + MIN)
    await (await bot.channels.fetch(ids.scratch) as ThreadChannel).send('Run complete.')
    await page.getByText('Run complete.',{exact:true}).last().waitFor()
    await inline(page).getByRole('button',{name:'Send',exact:true}).waitFor()
    release()
    await expect.poll(() => posts.length).toBe(1)
    await expect.poll(() => page.locator('.upload-tile').count()).toBe(1)
    if (shots && way === 'Queue') await page.locator('.footer').screenshot({ path: path.join(shots,`reply-${theme}.png`) })
    expect(posts[0]).toMatchObject({content:text, message_reference:{message_id:ref},allowed_mentions:{replied_user:true}})
    expect(posts[0]!['delivery']).toBe(way === 'Interrupt' ? undefined : way.toLowerCase())
    expect((posts[0]!['attachmentIds'] as string[]).map(id => uploads.get(id))).toEqual(['initial bytes'])
    expect(await page.locator('.upload-tile').getAttribute('aria-label')).toBe('next.txt')
    expect([await box.inputValue(),await page.locator('.reply-ping.on').count(), await page.locator('.reply-ping').count()]).toEqual([text,0,1])
    // Replace the appended attachment under the same filename. A new reply
    // and fresh bytes must only go with the next explicit choice.
    await page.getByRole('button',{name:'Remove Attachment'}).click()
    await pick.setInputFiles({name:'next.txt',mimeType:'text/plain',buffer:Buffer.from('replacement bytes')})
    const next = await agent.send('Replacement question')
    await page.locator(`#m-${next.id} .markdown`).first().click({button:'right'})
    await page.getByRole('menuitem',{name:'Reply',exact:true}).click()
    await types(page,ids.scratch)
    expect(posts.length).toBe(1)
    await inline(page).getByRole('button',{name:way,exact:true}).click()
    await expect.poll(() => posts.length).toBe(2)
    expect(posts[1]).toMatchObject({content:text,message_reference:{message_id:next.id}})
    expect(posts[1]!['delivery']).toBe(way === 'Interrupt' ? undefined : way.toLowerCase())
    expect((posts[1]!['attachmentIds'] as string[]).map(id => uploads.get(id))).toEqual(['replacement bytes'])
    await expect.poll(() => box.inputValue()).toBe('')
  } finally { release(); await context.unrouteAll({behavior:'wait'}); await context.close() }
})

for (const way of ['Queue','Interrupt','Fork']) test.skipIf(!after)(`recover waiting voice with its original ${way} reply`, async () => {
  const {context,page} = await open('desktop')
  try {
    await rewriteState(context, state => ({ ...state, features: ['delivery', 'message-nonce'] }))
    await go(page,'spoken')
    const agent = await bot.channels.fetch(ids.spoken) as ThreadChannel
    const question = await agent.send(`Voice question ${way}`)
    await types(page,ids.spoken)
    await page.locator(`#m-${question.id} .markdown`).first().click({button:'right'})
    await page.getByRole('menuitem',{name:'Reply',exact:true}).click()
    const posts: Record<string,unknown>[] = []
    let blocked = true
    await context.route(`**/client/channels/${ids.spoken}/messages`, route => {
      if (route.request().method() !== 'POST') return route.fallback()
      posts.push(route.request().postDataJSON())
      return blocked ? route.abort('connectionreset') : route.fallback()
    })
    await page.getByRole('button',{name:'Record a voice message'}).click()
    await page.locator('.recording-label').waitFor()
    await page.waitForTimeout(2000)
    await inline(page).getByRole('button',{name:way,exact:true}).click()
    await page.locator('.message.waiting').first().waitFor()
    await page.locator('.reply-ping').click()
    await page.locator('.composer textarea').fill('next voice draft')
    // A second hub has the very same user and thread ids. Its startup and
    // reconnect must never recover or upload the first hub's waiting note.
    const foreign = await context.newPage()
    await rewriteState(foreign, state => ({ ...state, bot: { ...state.bot, id: '1234567' }, features: ['delivery', 'message-nonce'] }))
    const foreignPosts: string[] = []
    await foreign.route('**/client/**', route => {
      if (route.request().method() === 'POST' && /\/(uploads|messages)$/.test(route.request().url())) {
        foreignPosts.push(route.request().url())
        return route.abort()
      }
      return route.fallback()
    })
    await visit(foreign,page.url())
    await foreign.locator('.composer textarea').waitFor()
    await foreign.evaluate(() => window.dispatchEvent(new Event('online')))
    await foreign.locator('.messages .message').first().waitFor()
    expect(await foreign.locator('.composer textarea').inputValue()).toBe('')
    expect(await foreign.locator('.message.waiting').count()).toBe(0)
    expect(foreignPosts).toEqual([])
    await foreign.close()
    const peer = await context.newPage()
    await visit(peer,page.url())
    await peer.locator('.composer textarea').waitFor()
    blocked = false
    await Promise.all([peer,page].map(p => p.evaluate(() => window.dispatchEvent(new Event('online')))))
    await page.locator('.message.waiting').waitFor({ state:'detached' })
    expect(posts.length).toBeGreaterThan(1)
    expect(new Set(posts.map(p => p['nonce'])).size).toBe(1)
    for (const post of posts) {
      expect(post).toMatchObject({voice:true,message_reference:{message_id:question.id},allowed_mentions:{replied_user:true},attachmentIds:posts[0]!['attachmentIds']})
      expect(post['delivery']).toBe(way === 'Interrupt' ? undefined : way.toLowerCase())
    }
    expect(await page.locator('.composer textarea').inputValue()).toBe('next voice draft')
    expect(await page.locator('.reply-ping').count()).toBe(1)
  } finally { await context.unrouteAll({behavior:'wait'}); await context.close() }
})

test.skipIf(!after)('voice notes: queued and forked by the keys and the ways in the box, a retried note keeps its way, none where it is not offered', async () => {
  const { context, page } = await open('desktop')
  try {
    const bodies: Array<Record<string, unknown>> = []
    page.on('request', (r) => { if (r.method() === 'POST' && /\/channels\/\d+\/messages$/.test(r.url())) bodies.push(r.postDataJSON() as Record<string, unknown>) })
    // A second and a half of the fake microphone, then a key or a way in the box sends it; the
    // hub's answer to the send.
    const record = async () => {
      await page.getByRole('button', { name: 'Record a voice message' }).click()
      await page.locator('.recording-label').waitFor()
      await page.waitForTimeout(2500)
    }
    const speak = async (key: Key, how: string | (() => Promise<void>) = 'Enter') => {
      const posted = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(`/channels/${ids[key]}/messages`))
      await record()
      await (typeof how === 'string' ? page.keyboard.press(how) : how())
      return ((await (await posted).json()) as { id: string }).id
    }
    await go(page, 'spoken')
    // Recording, the ways stay in the box in place of Send, each ready.
    await record()
    expect(await ways(page)).toEqual([['Interrupt', null], ['Queue', null], ['Fork', null]])
    expect(await page.getByRole('button', { name: 'Send voice message' }).count()).toBe(0)
    await page.keyboard.press('Escape')
    await page.locator('.recording-label').waitFor({ state: 'detached' })
    // Queue (Alt+Enter): sent to wait, tagged as a typed one is.
    const queued = await speak('spoken', 'Alt+Enter')
    expect(bodies.at(-1)).toMatchObject({ voice: true, delivery: 'queue' })
    await page.locator(`#m-${queued} .queue-tag`, { hasText: 'Queued' }).waitFor()
    // Enter: an interrupt, as always.
    await speak('spoken')
    expect(bodies.at(-1)).toMatchObject({ voice: true })
    expect(bodies.at(-1)).not.toHaveProperty('delivery')
    // Fork, the way in the box: starting, then its thread opens once it is made.
    const forked = await speak('spoken', () => inline(page).getByRole('button', { name: 'Fork' }).click())
    expect(bodies.at(-1)).toMatchObject({ voice: true, delivery: 'fork' })
    await page.locator(`#m-${forked} .queue-tag`, { hasText: 'Starting a fork' }).waitFor()
    await fields.queued(ids.spoken, forked)
    await fields.leave(ids.spoken, `q${forked}`, 'delivered', ids.forked)
    await page.waitForURL(new RegExp(`#/c/${ids.forked}$`))

    // The upload fails, sent queued: it stays in the chat, failed, and after a reload Retry still queues it.
    await go(page, 'spoken')
    await page.route('**/client/uploads', (r) => r.fulfill({ status: 400, body: 'Bad multipart body' }))
    await record()
    await page.keyboard.press('Alt+Enter')
    const unsent = page.locator('.message.unsent')
    await unsent.getByText('Message not sent.').waitFor()
    await page.reload()
    await page.locator('.composer textarea').waitFor()
    await unsent.getByText('Message not sent.').waitFor()
    await page.unroute('**/client/uploads')
    const again = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(`/channels/${ids.spoken}/messages`))
    await unsent.getByRole('button', { name: 'Retry', exact: true }).click()
    const retried = ((await (await again).json()) as { id: string }).id
    expect(bodies.at(-1)).toMatchObject({ voice: true, delivery: 'queue' })
    // Reports have come since the clock was held: the bot's next one lists it.
    await page.locator(`#m-${retried} .queue-tag`).waitFor()
    await fields.queued(ids.spoken, retried)
    await page.locator(`#m-${retried} .queue-tag`, { hasText: 'Queued' }).waitFor()
    await unsent.waitFor({ state: 'detached' })

    // A thread whose bot does not take it: no choice, and no delivery on the note.
    await go(page, 'legacy')
    expect(await strip(page).count()).toBe(0)
    expect(await inline(page).count()).toBe(0)
    const plainNote = await speak('legacy', 'Alt+Enter')
    expect(bodies.at(-1)).toMatchObject({ voice: true })
    expect(bodies.at(-1)).not.toHaveProperty('delivery')
    await page.locator(`#m-${plainNote}`).waitFor()
    expect(await page.locator(`#m-${plainNote} .queue-tag`).count()).toBe(0)
  } finally {
    await context.close()
  }
}, 120_000)

// They came in and were gone in one frame. A choice stays lit while they go; a touch goes through them to the chat.
for (const reduced of [false, true]) test.skipIf(!after)(`hold: the ways and their dim ${reduced ? 'go at once with reduced motion' : 'fade as they go, the chosen one lit'}`, async () => {
  const { context, page } = await open('phone')
  try {
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
    const cdp = await context.newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
    const centre = async (l: Locator) => { const b = await box(l); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
    await go(page, 'working')
    await page.locator('.composer textarea').fill('Then the tests')
    const send = await centre(page.locator('.composer .send'))
    await touch('touchStart', send.x, send.y)
    const queue = page.locator('.hold-way[data-way=queue]')
    await queue.waitFor()
    await page.waitForTimeout(500)
    const to = await centre(queue)
    await touch('touchMove', to.x, to.y)
    await page.locator('.hold-way[data-way=queue][data-over]').waitFor()
    const film = page.evaluate(() => new Promise<Array<{ ways: number; dim: number; lit: string | undefined; takes: boolean }>>((done) => {
      const seen: Array<{ ways: number; dim: number; lit: string | undefined; takes: boolean }> = [], t0 = performance.now()
      const tick = () => {
        const ways = document.querySelector<HTMLElement>('.hold-ways'), dim = document.querySelector('.hold-scrim')
        if (!ways || !dim) return done(seen)
        const at = ways.getBoundingClientRect(), over = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2)
        if (ways.hasAttribute('data-gone')) seen.push({ ways: Number(getComputedStyle(ways).opacity), dim: Number(getComputedStyle(dim).opacity), lit: ways.querySelector<HTMLElement>('[data-over]')?.dataset['way'], takes: Boolean(over && ways.contains(over)) })
        if (performance.now() - t0 > 4000) done(seen); else requestAnimationFrame(tick)
      }
      tick()
    }))
    await page.waitForTimeout(100)
    const answered = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/messages'))
    await touch('touchEnd')
    const seen = await film
    await answered
    expect(await page.locator('.hold-ways, .hold-scrim').count()).toBe(0)
    if (reduced) return expect(seen).toEqual([])
    expect(seen.some((s) => s.ways > 0 && s.ways < 1 && s.dim > 0 && s.dim < 1), JSON.stringify(seen)).toBe(true)
    expect(seen.every((s) => s.lit === 'queue' && !s.takes)).toBe(true)
  } finally { await context.close() }
}, 60_000)

// A phone: a tap on Send sends the usual way; a hold (420 ms) pops the ways up from it, a slide to
// one and letting go sends that way, letting go anywhere else sends nothing. The box keeps the caret
// (and so the keyboard) all the while. A tip says so, until he has done it (tips.browser.test.ts). Where the thread
// does not take the choice, a hold still schedules.
test.skipIf(!after)('hold: on a phone the ways pop up from Send; slide and let go to send that way', async () => {
  const { context, page } = await open('phone')
  try {
    const input = page.locator('.composer textarea')
    const cdp = await context.newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
    const centre = async (l: Locator) => { const b = await box(l); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
    const posts = () => fields.sent.length
    // Shown to nobody yet, whatever the tests before did.
    await device.json('/client/tips', { method: 'PUT', json: { on: true } })
    await go(page, 'working')
    await input.fill('Then delete the old JSON loader')
    // The tip, on the line over the box, gone after its time.
    const hint = page.locator('.tip-line.over-box')
    await hint.waitFor()
    expect(await shownText(hint)).toBe('Hold Send for more ways')
    const [tip, send] = [await box(hint), await box(page.locator('.composer .send'))]
    expect(tip.bottom).toBeLessThanOrEqual((await box(page.locator('.composer-box'))).y)
    await page.mouse.move(0, 0)
    await still(page, 'hold-hint-phone', WORKING)
    await page.clock.runFor(4500).catch(() => {})
    await hint.waitFor({ state: 'detached', timeout: 8000 })

    // Press: nothing yet. Held: the ways, Interrupt nearest the thumb, Queue, then Fork.
    const at = await centre(page.locator('.composer .send'))
    await input.focus()
    await touch('touchStart', at.x, at.y)
    await page.waitForTimeout(200)
    expect(await page.locator('.hold-ways').count()).toBe(0)
    const menu = page.locator('.hold-ways')
    await menu.waitFor()
    expect(await menu.locator('.hold-way').evaluateAll((all) => all.map((w) => [w.querySelector('.hold-way-label')!.textContent, w.querySelector('.hold-way-sub')!.textContent]))).toEqual([
      ['Fork', 'A new thread answers; this run goes on'], ['Queue', 'Waits until this run ends'], ['Interrupt', 'Stops the agent and reads it now'],
    ])
    // Stacked upward from Send, their right edges on its right edge.
    const rows = await menu.locator('.hold-way').evaluateAll((all) => all.map((w) => { const r = w.getBoundingClientRect(); return { right: r.right, bottom: r.bottom } }))
    for (const r of rows) expect(Math.abs(r.right - send.right)).toBeLessThanOrEqual(1)
    expect(rows[2]!.bottom).toBeLessThanOrEqual(send.y)
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA')
    await page.mouse.move(0, 0)
    await still(page, 'hold-open-phone', WORKING)
    // Slide onto Queue: it lights up; let go: sent queued.
    const queue = await centre(menu.locator('.hold-way[data-way=queue]'))
    for (let i = 1; i <= 5; i++) await touch('touchMove', at.x + ((queue.x + 60 - at.x) * i) / 5, at.y + ((queue.y - at.y) * i) / 5)
    await menu.locator('.hold-way[data-way=queue][data-over]').waitFor()
    expect(await shownText(menu.locator('.tip-line'))).toBe('Slide to choose, let go to send')
    await still(page, 'hold-over-phone', WORKING)
    const before = posts()
    await touch('touchEnd')
    await expect.poll(posts).toBe(before + 1)
    expect(fields.sent.at(-1)).toMatchObject({ content: 'Then delete the old JSON loader', delivery: 'queue' })
    await menu.waitFor({ state: 'detached' })
    await page.locator('.message', { hasText: 'Then delete the old JSON loader' }).locator('.queue-tag', { hasText: 'Queued' }).waitFor()
    expect(await input.inputValue()).toBe('')
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA')

    // Let go off the ways: nothing is sent, the words stay.
    await input.fill('Not this one')
    const at2 = await centre(page.locator('.composer .send'))
    await touch('touchStart', at2.x, at2.y)
    await menu.waitFor()
    await touch('touchMove', 40, 300)
    await touch('touchEnd')
    await menu.waitFor({ state: 'detached' })
    await page.waitForTimeout(300)
    expect(posts()).toBe(before + 1)
    expect(await input.inputValue()).toBe('Not this one')

    // A tap: the usual way, an interrupt.
    await page.locator('.composer .send').tap()
    await expect.poll(posts).toBe(before + 2)
    expect(fields.sent.at(-1)).not.toHaveProperty('delivery')

    // Idle: Send, Queue greyed (a slide onto it does nothing), Fork.
    await go(page, 'calm2')
    await input.fill('Which badge links the old pipeline?')
    expect(await hint.count()).toBe(0)
    const at3 = await centre(page.locator('.composer .send'))
    await touch('touchStart', at3.x, at3.y)
    await menu.waitFor()
    expect(await menu.locator('.hold-way').evaluateAll((all) => all.map((w) => [w.querySelector('.hold-way-label')!.textContent, w.getAttribute('aria-disabled')]))).toEqual([['Fork', null], ['Queue', 'true'], ['Send', null]])
    const off = await centre(menu.locator('.hold-way[data-way=queue]'))
    await touch('touchMove', off.x, off.y)
    await page.waitForTimeout(100)
    expect(await menu.locator('[data-over]').count()).toBe(0)
    await still(page, 'hold-idle-phone')
    // The way that is not to be had is faint, and still hides the chat behind its words.
    const faint = (part: string) => menu.locator(`.hold-way[data-way=queue]${part}`).evaluate((el) => Number(getComputedStyle(el).opacity))
    expect(await faint('')).toBe(1)
    expect(await faint(' .hold-way-text')).toBeLessThan(1)
    await touch('touchEnd')
    await page.waitForTimeout(300)
    expect(posts()).toBe(before + 2)

    // A thread whose bot does not take it: a hold on Send schedules, as it always has.
    await go(page, 'legacy')
    await input.fill('Later, the release notes')
    const at4 = await centre(page.locator('.composer .send'))
    await touch('touchStart', at4.x, at4.y)
    await page.waitForTimeout(700)
    await touch('touchEnd')
    await page.getByText('Schedule message').first().waitFor()
    expect(await menu.count()).toBe(0)
    expect(posts()).toBe(before + 2)
  } finally {
    await context.close()
  }
}, 120_000)

// The ways to send read the same live state as the line above the box: the moment the line says
// the agent is working, Queue and Fork can be used, with a waiting count too, even while the hub's
// session summary still says idle (held back here).
test.skipIf(!after)('busy at once: Queue and Fork are there in the same frame as "is working", before the summary says busy', async () => {
  for (const view of ['desktop', 'phone'] as const) {
    const { context, page } = await open(view)
    const th = (await bot.channels.fetch(ids.waking)) as ThreadChannel
    try {
      await go(page, 'waking')
      await page.locator('.composer textarea').fill('Then the 16px one')
      const state = () => page.evaluate(() => ({
        line: Boolean(document.querySelector('.footer .footer-line .working-dots')),
        ways: [...document.querySelectorAll('.composer .inline-way')].map((b) => [b.getAttribute('aria-label'), b.getAttribute('aria-disabled')]),
        spoken: [...document.querySelectorAll('.composer .spoken-way')].map((b) => b.getAttribute('aria-label')),
      }))
      const idle = await state()
      expect(idle.line).toBe(false)
      if (view === 'desktop') expect(idle.ways).toEqual([['Send', null], ['Queue', 'true'], ['Fork', null]])
      else expect(idle.spoken).toEqual(['Send to a fork'])
      fields.held.add(ids.waking)
      // Every frame from now on, until the line says working: what the box offers in that frame.
      const seen = page.evaluate(() => new Promise<{ ways: string[][]; spoken: string[]; tip: string | null }>((done) => {
        const look = () => {
          if (!document.querySelector('.footer .footer-line .working-dots')) return requestAnimationFrame(look)
          done({
            ways: [...document.querySelectorAll('.composer .inline-way')].map((b) => [b.getAttribute('aria-label')!, String(b.getAttribute('aria-disabled'))]),
            spoken: [...document.querySelectorAll('.composer .spoken-way')].map((b) => b.getAttribute('aria-label')!),
            tip: document.querySelector('.composer .inline-way[data-way=queue]')?.getAttribute('data-tip') ?? document.querySelector('.composer .inline-way[data-way=queue]')?.getAttribute('title') ?? null,
          })
        }
        look()
      }))
      await th.sendTyping()
      const first = await seen
      if (view === 'desktop') {
        expect(first.ways).toEqual([['Interrupt', 'null'], ['Queue', 'null'], ['Fork', 'null']])
        expect(first.tip).toBe('Queue (Alt+Enter): Waits until this run ends')
      } else expect(first.spoken).toEqual(['Send, queued until this run ends', 'Send to a fork'])
      // A waiting count comes; still before any summary: the ways stay, and a queued send goes queued.
      await fields.report(ids.waking, [{ id: 'w-1', from: { kind: 'routine', name: 'Nightly tests' }, text: 'Run the slow tests', queuedAt: NOW }])
      await th.sendTyping()
      await strip(page).getByRole('button', { name: '1 waiting' }).waitFor()
      expect(await state().then((s) => (view === 'desktop' ? s.ways : s.spoken))).toEqual(view === 'desktop' ? [['Interrupt', null], ['Queue', null], ['Fork', null]] : ['Send, queued until this run ends', 'Send to a fork'])
      if (view === 'desktop') {
        const posted = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`/channels/${ids.waking}/messages`))
        await inline(page).getByRole('button', { name: 'Queue' }).click()
        expect((await posted).postDataJSON()).toMatchObject({ content: 'Then the 16px one', delivery: 'queue' })
      }
    } finally {
      fields.held.delete(ids.waking)
      await fields.report(ids.waking, [])
      await th.send(`Done: all sizes checked.\n${FOOTER}`)
      await context.close()
    }
  }
}, 120_000)

// One live state for the line: typing lapses between an agent's signals (each lasts 10 s), and
// the line and its time stay while the run goes on; its time is the run's own, from its start, on
// a reload too; the run ending takes the line away. A run known only by typing ends a short grace
// after its last signal.
test.skipIf(!after)('the working line: steady through typing gaps, timed from the run\'s start, gone when the run ends', async () => {
  const { context, page } = await open('desktop')
  try {
    const line = () => working(page)
    const secs = async () => {
      const m = /· (?:(\d+)m )?(\d+)s$/.exec((await line().locator('.line-part .num').innerText()).replace(/\s+/g, ' ').trim())
      return m ? Number(m[1] ?? 0) * 60 + Number(m[2]) : -1
    }
    // A run the hub has a clock for: its time from the run's start (2m 14s ago), not from its last step.
    await go(page, 'working')
    const first = await secs()
    expect(first).toBeGreaterThanOrEqual(134)
    // No typing for 25 s, longer than its window and the grace: the line and its time stay.
    await page.clock.setFixedTime(NOW + 25 * SEC)
    await page.waitForTimeout(1500)
    expect(await line().isVisible()).toBe(true)
    expect(await secs()).toBeGreaterThanOrEqual(first)
    // A new step: the time does not start again.
    await ((await bot.channels.fetch(ids.working)) as ThreadChannel).send('-# ┣ read src/plugins/index.ts')
    // (In a long run the step folds into its group: give the page the time to take it in.)
    await page.waitForTimeout(1500)
    expect(await secs()).toBeGreaterThanOrEqual(first)
    // Reloaded mid-run: the run's time again, not a fresh count.
    await page.clock.setFixedTime(NOW)
    await page.reload()
    await page.locator('.composer textarea').waitFor()
    await line().waitFor()
    expect(await secs()).toBeGreaterThanOrEqual(first)
    // A run known only by typing (no run clock): it stays through the 10 s window and the grace,
    // then ends.
    await go(page, 'calm2')
    fields.held.add(ids.calm2)
    await page.clock.setFixedTime(NOW + 60 * SEC)
    expect(await line().count()).toBe(0)
    await ((await bot.channels.fetch(ids.calm2)) as ThreadChannel).sendTyping()
    await line().waitFor()
    // Its window is counted on performance.now(), which setFixedTime leaves alone.
    const later = (ms: number) => page.evaluate((ms) => { const now = performance.now.bind(performance); performance.now = () => now() + ms }, ms)
    await later(14 * SEC)
    await page.waitForTimeout(1200)
    expect(await line().isVisible()).toBe(true)
    await later(6 * SEC)
    await line().waitFor({ state: 'detached', timeout: 15_000 })
    // The run ends: the line goes, and the ways are Send and Fork again.
    await page.clock.setFixedTime(NOW)
    await go(page, 'working')
    await line().waitFor()
    await ((await bot.channels.fetch(ids.working)) as ThreadChannel).send(`Cold start is down to 1.9 s.\n${FOOTER}`)
    // The hub says the run is over (its own summaries are held: this hub's wall clock stands
    // still, so the hub never sees the seconds since the run's last step go by).
    fields.held.add(ids.working)
    const over = (await device.json<{ sessions: Array<Record<string, unknown>> }>('/client/overview')).sessions.find((x) => x['id'] === ids.working)!
    fields.push('SESSION_STATE', { ...fields.summary({ ...over, state: 'idle', runStartedAt: null }), server_time_ms: NOW })
    await line().waitFor({ state: 'detached', timeout: 15_000 })
    await expect.poll(() => ways(page)).toEqual([['Send', 'true'], ['Queue', 'true'], ['Fork', null]])
  } finally {
    fields.held.delete(ids.working)
    fields.held.delete(ids.calm2)
    await context.close()
  }
}, 120_000)

// However the hold ends, its menu goes and nothing is sent: a release well away from the button,
// a touch iOS cancels, a scroll during it, a change of view, a second finger.
test.skipIf(!after)('hold: the ways never stay up after the hold is over', async () => {
  const { context, page } = await open('phone')
  try {
    const input = page.locator('.composer textarea')
    const cdp = await context.newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', points: Array<{ x: number; y: number; id?: number }> = []) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points })
    const menu = page.locator('.hold-ways')
    const posts = () => fields.sent.length
    await go(page, 'working')
    await input.fill('Not to be sent')
    const b = await box(page.locator('.composer .send'))
    const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    const held = async () => {
      await touch('touchStart', [at])
      await menu.waitFor()
    }
    const gone = async (how: string) => {
      await menu.waitFor({ state: 'detached', timeout: 3000 }).catch(() => { throw new Error(`the ways stayed up after ${how}`) })
      await page.waitForTimeout(300)
      expect(posts(), how).toBe(before)
      if (how !== 'a change of view') expect(await input.inputValue(), how).toBe('Not to be sent')
    }
    const before = posts()
    // Let go at the far side of the screen, over the chat.
    await held()
    await touch('touchMove', [{ x: 30, y: 120 }])
    await touch('touchEnd')
    await gone('a release far from the button')
    // iOS cancels the touch (a call banner, a system gesture).
    await held()
    await touch('touchMove', [{ x: at.x, y: at.y - 60 }])
    await touch('touchCancel')
    await gone('a cancelled touch')
    // A foreground notification can be the only end of a touch. The old
    // highlighted way must not stay armed for a late lift from the shell.
    await held()
    const queue = await box(menu.locator('[data-way="queue"]'))
    await touch('touchMove', [{ x: queue.x + queue.width / 2, y: queue.y + queue.height / 2 }])
    await menu.locator('[data-way="queue"][data-over]').waitFor()
    await page.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
    await page.waitForTimeout(80)
    expect.soft(await menu.count()).toBe(0)
    await touch('touchEnd')
    await gone('resuming with Queue highlighted')
    // The chat scrolls during the hold.
    await held()
    await page.locator('.app .chat .messages').first().evaluate((el) => { el.scrollTop -= 200 })
    await gone('a scroll')
    await touch('touchEnd')
    // The view changes during the hold.
    await held()
    await page.evaluate((id) => { location.hash = `#/c/${id}` }, ids.calm)
    await gone('a change of view')
    await touch('touchEnd')
    await go(page, 'working')
    await input.fill('Not to be sent')
    // A second touch on Send comes and goes (a thumb's edge, another finger): the first one's
    // release still ends the hold.
    await touch('touchStart', [{ ...at, id: 1 }])
    await menu.waitFor()
    await touch('touchStart', [{ ...at, id: 1 }, { x: at.x + 6, y: at.y + 4, id: 2 }])
    await touch('touchEnd', [{ ...at, id: 1 }])
    await touch('touchEnd')
    await gone('a second finger')
    // A press too short for a hold whose release lands elsewhere: no menu comes up later.
    await touch('touchStart', [at])
    await page.waitForTimeout(100)
    await touch('touchMove', [{ x: 30, y: 120 }])
    await touch('touchEnd')
    await page.waitForTimeout(800)
    expect(await menu.count()).toBe(0)
    expect(posts()).toBe(before)
  } finally {
    await context.close()
  }
}, 120_000)

// The send ways as toggles on a computer: clicked with an empty box, a way is picked for the thread
// (pressed, and the box says so). It stays picked, through sends and leaving the thread, on this
// device, until a click on it unpicks it; while it cannot be used the box is on the plain send.
test.skipIf(!after)('toggle: on a computer a way clicked with an empty box is picked for the thread and stays until unpicked', async () => {
  const { context, page } = await open('desktop')
  const snap = async (name: string) => { if (shots && process.env['TOGGLE_SHOTS']) { await page.mouse.move(0, 0); await page.waitForTimeout(300); await page.screenshot({ path: path.join(shots, `${process.env['TOGGLE_SHOTS']}-${name}.png`), animations: 'disabled' }) } }
  try {
    await go(page, 'working')
    const input = page.locator('.composer textarea')
    const way = (name: string) => inline(page).getByRole('button', { name, exact: true })
    const pressed = () => inline(page).getByRole('button').evaluateAll((all) => all.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute('aria-label')))
    const posts = () => fields.sent.length
    const said = await input.getAttribute('placeholder')
    expect(said).toMatch(/^Message /)
    expect(await pressed()).toEqual([])
    await snap('toggle-idle')

    // An empty box: a click on Queue sends nothing and picks it. The box says what Enter will do.
    const before = posts()
    await way('Queue').click()
    expect(posts()).toBe(before)
    expect(await pressed()).toEqual(['Queue'])
    expect(await input.getAttribute('placeholder')).toBe(said!.replace(/^Message/, 'Queue a message to'))
    await snap('toggle-queue-empty')
    // A click on the pressed one unpicks it; another way takes its place.
    await way('Queue').click()
    expect(await pressed()).toEqual([])
    expect(await input.getAttribute('placeholder')).toBe(said)
    await way('Queue').click()
    await way('Fork').click()
    expect(await pressed()).toEqual(['Fork'])
    expect(await input.getAttribute('placeholder')).toBe(said!.replace(/^Message/, 'Ask in a fork of'))
    await way('Queue').click()
    expect(await pressed()).toEqual(['Queue'])

    // Every Enter goes that way, and it stays picked.
    await input.fill('When that passes, write the numbers into docs/performance.md')
    await snap('toggle-queue-typing')
    for (const [n, words] of [[1, 'When that passes, write the numbers into docs/performance.md'], [2, 'And the phone numbers too']] as const) {
      if (n === 2) await input.fill(words)
      await input.press('Enter')
      await expect.poll(posts).toBe(before + n)
      expect(fields.sent.at(-1)).toMatchObject({ content: words, delivery: 'queue' })
      expect(await pressed()).toEqual(['Queue'])
    }

    // With words in the box a click still sends at once, that way, and the pick stays.
    await input.fill('Fork this one off')
    await way('Fork').click()
    await expect.poll(posts).toBe(before + 3)
    expect(fields.sent.at(-1)).toMatchObject({ content: 'Fork this one off', delivery: 'fork' })
    expect(await pressed()).toEqual(['Queue'])

    // It stays through leaving the thread and a reload, and is this thread's only.
    await go(page, 'calm')
    expect(await pressed()).toEqual([])
    await go(page, 'working')
    expect(await pressed()).toEqual(['Queue'])
    await page.reload()
    await input.waitFor()
    await expect.poll(pressed, { timeout: 5000 }).toEqual(['Queue'])
    await snap('toggle-queue-kept')
    await way('Queue').click()
    expect(await pressed()).toEqual([])
    expect(await page.evaluate((id) => localStorage.getItem(`sendway:${id}`), ids.working)).toBeNull()

    // Where it cannot be used the box is on the plain send: Queue picked in a thread with no run to
    // wait behind shows nothing pressed, and Enter sends plainly.
    await page.evaluate((id) => localStorage.setItem(`sendway:${id}`, 'queue'), ids.calm)
    await go(page, 'calm')
    expect(await pressed()).toEqual([])
    expect(await input.getAttribute('placeholder')).toMatch(/^Message /)
  } finally {
    await page.evaluate((all) => { for (const id of all) localStorage.removeItem(`sendway:${id}`) }, [ids.working, ids.calm]).catch(() => {})
    await context.close()
  }
}, 120_000)

// Added: read by the agent after the step it is on, nothing stopped. Offered where the thread's bot takes it.
test.skipIf(!after)('add: a fourth way beside the others; the line under the message says it waits, the list has it first, and nothing moves past it', async () => {
  fields.adding.add(ids.spoken)
  fields.queues.delete(ids.spoken)
  const { context, page } = await open('desktop')
  try {
    await go(page, 'spoken')
    const input = page.locator('.composer textarea')
    const under = (id: string) => page.locator(`#m-${id} .send-waiting`)
    const answer = () => page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/messages')).then(async (r) => ((await r.json()) as { id: string }).id)
    expect(await ways(page)).toEqual([['Interrupt', 'true'], ['Add', null], ['Queue', null], ['Fork', null]])
    await inline(page).getByRole('button', { name: 'Add' }).hover()
    await page.locator('.tip', { hasText: 'Add (Alt+Shift+Enter): The agent reads it after this step' }).waitFor()
    await input.fill('zz-add use the blue one')
    let posted = answer()
    await inline(page).getByRole('button', { name: 'Add' }).click()
    const first = await posted
    expect(fields.sent.at(-1)).toMatchObject({ content: 'zz-add use the blue one', delivery: 'add' })
    expect(fields.sent.at(-1)).not.toHaveProperty('join')
    await expect.poll(() => shownText(under(first))).toBe('Received by Studio, waits for this step to end')
    // By its keys; and it stands with the message before it, as any message of his does.
    await input.fill('zz-add and keep the old name')
    posted = answer()
    await input.press('Alt+Shift+Enter')
    const second = await posted
    expect(fields.sent.at(-1)).toMatchObject({ content: 'zz-add and keep the old name', delivery: 'add' })
    await expect.poll(() => page.locator(`#m-${second}`).getAttribute('class')).toMatch(/compact/)

    await fields.report(ids.spoken, [
      { id: 'a1', messageId: first, queuedAt: NOW, add: true }, { id: 'a2', messageId: second, queuedAt: NOW, add: true },
      { id: 'q1', from: { kind: 'person', name: 'Alice' }, text: 'Then the tests', queuedAt: NOW }, { id: 'q2', from: { kind: 'person', name: 'Alice' }, text: 'Then the docs', queuedAt: NOW },
    ])
    await strip(page).getByRole('button', { name: '4 waiting' }).click()
    const rows = page.locator('.queue-item')
    await expect.poll(() => rows.count()).toBe(4)
    expect(await rows.evaluateAll((all) => all.map((r) => [[...r.querySelectorAll('.queue-label')].map((l) => l.textContent).join(), [...r.querySelectorAll('.queue-actions button')].map((b) => b.getAttribute('aria-label')).join()]))).toEqual([
      ['after this step', 'Remove'], ['after this step', 'Remove'], ['', 'Remove'], ['', 'Move first,Remove'],
    ])
    expect(await shownText(page.locator('.queue-merge'))).toBe('Merge 2')
    expect(await shownText(page.locator('.queue-merge-says'))).toBe('2 will go as one. Left out: 2 going after this step.')
    await still(page, 'add-list-desktop')
    await rows.nth(1).locator('.queue-row').hover()
    await rows.nth(1).getByRole('button', { name: 'Remove' }).click()
    await expect.poll(() => shownText(under(second))).toBe('Received by Studio, removed before it was read')
    await page.keyboard.press('Escape')
    await fields.leave(ids.spoken, 'a1', 'delivered')
    await expect.poll(() => shownText(under(first))).toBe('Received by Studio')
    await still(page, 'add-read-desktop')

    // Picked with an empty box, every Enter adds until it is unpicked.
    await inline(page).getByRole('button', { name: 'Add' }).click()
    await expect.poll(() => input.getAttribute('placeholder')).toMatch(/^Add a message for/)
    await input.fill('zz-add picked')
    posted = answer()
    await input.press('Enter')
    await posted
    expect(fields.sent.at(-1)).toMatchObject({ content: 'zz-add picked', delivery: 'add' })
    await inline(page).getByRole('button', { name: 'Add' }).click()

    // A thread whose bot cannot: three ways, and the keys send nothing.
    await go(page, 'working')
    expect((await ways(page)).map(([label]) => label)).toEqual(['Interrupt', 'Queue', 'Fork'])
    await input.fill('zz-add two lines')
    const sends = fields.sent.length
    await input.press('Alt+Shift+Enter')
    await page.waitForTimeout(200)
    expect(fields.sent.length).toBe(sends)
    expect(await input.inputValue()).toBe('zz-add two lines')
    await input.fill('')
  } finally {
    fields.adding.delete(ids.spoken)
    await fields.report(ids.spoken, [])
    await context.close()
  }
}, 120_000)

// The hub joins a message to the one he sent seconds before (docs/agent-queues.md); the app says that it may, and how long ago that was.
test.skipIf(!after)('join: a send with no way of its own may be joined, one with a way or with the setting off never', async () => {
  fields.adding.add(ids.spoken)
  fields.queues.delete(ids.spoken)
  const { context, page } = await open('desktop')
  try {
    await go(page, 'spoken')
    const input = page.locator('.composer textarea')
    const send = async (text: string, how: () => Promise<void> = () => input.press('Enter')) => {
      await input.fill(text)
      // Its own answer: one kept from before may still be on its way.
      const answer = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/messages') && r.request().postDataJSON().content === text)
      await how()
      const { id } = (await (await answer).json()) as { id: string }
      return { id, body: fields.sent.findLast((sent) => sent['content'] === text)! }
    }
    // Settings, Advanced. It starts off: every message goes as it always did.
    const advanced = async () => {
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      await page.getByRole('button', { name: 'User Settings' }).click()
      await page.getByRole('button', { name: 'Advanced', exact: true }).first().click()
      return page.getByRole('switch', { name: 'Join messages sent within seconds' })
    }
    await send('zz-join apart')
    expect((await send('zz-join apart too')).body).not.toHaveProperty('join')
    const choice = await advanced()
    expect(await choice.getAttribute('aria-checked')).toBe('false')
    await page.getByText('Read together after the agent’s current step', { exact: false }).waitFor()
    await still(page, 'join-setting-desktop')
    await choice.click()
    expect(await choice.getAttribute('aria-checked')).toBe('true')
    await page.keyboard.press('Escape')
    // Another tab of the same chat, or the app opened again, has pressed nothing yet.
    await page.reload()
    await go(page, 'spoken')
    const one = await send('zz-join the header is off')
    expect(one.body).toMatchObject({ join: true })
    expect(one.body['join_after']).toBeUndefined()
    const two = await send('zz-join only on the iPad')
    expect(two.body).toMatchObject({ join: true })
    expect(two.body).not.toHaveProperty('delivery')
    expect(Number(two.body['join_after'])).toBeGreaterThan(0)
    expect(Number(two.body['join_after'])).toBeLessThan(15_000)
    // Joined: it says so as an added one does. The one that began it says nothing.
    await expect.poll(() => shownText(page.locator(`#m-${two.id} .send-waiting`))).toBe('Received by Studio, waits for this step to end')
    expect(await page.locator(`#m-${one.id} .send-waiting`).count()).toBe(0)
    // He picks Interrupt: it interrupts, however soon.
    const cut = await send('zz-join stop', () => inline(page).getByRole('button', { name: 'Interrupt' }).click())
    expect(cut.body).not.toHaveProperty('join')
    expect(cut.body).not.toHaveProperty('delivery')
    const queued = await send('zz-join later', () => input.press('Alt+Enter'))
    expect(queued.body).toMatchObject({ delivery: 'queue' })
    expect(queued.body).not.toHaveProperty('join')
    // A photo pressed soon after its words, however long it takes to go up: the time is the press's.
    await send('zz-join see this')
    await page.route('**/client/uploads', async (r) => { await new Promise((done) => setTimeout(done, 2_500)); await r.fallback() })
    await page.locator('.composer input[type=file]').setInputFiles({ name: 'zz-join.txt', mimeType: 'text/plain', buffer: Buffer.from('x') })
    await page.locator('li.upload-tile').waitFor()
    const photo = await send('zz-join file')
    expect(photo.body['attachmentIds']).toHaveLength(1)
    expect(Number(photo.body['join_after'])).toBeLessThan(2_400)
    await page.unroute('**/client/uploads')

    // A voice note as a typed one.
    const spoke = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/messages'))
    await page.getByRole('button', { name: 'Record a voice message' }).click()
    await page.locator('.recording-label').waitFor()
    await page.waitForTimeout(2_500)
    await page.keyboard.press('Enter')
    await spoke
    expect(fields.sent.at(-1)).toMatchObject({ voice: true, join: true })
    expect(Number(fields.sent.at(-1)!['join_after'])).toBeLessThan(15_000)
    // A device that slept in between: its running clock stood still, the time of day did not.
    await page.clock.setFixedTime(NOW + 10 * MIN)
    expect(Number((await send('zz-join ten minutes on')).body['join_after'])).toBeGreaterThanOrEqual(10 * MIN)

    // Pressed with the hub away and the app then opened again: each goes as it was pressed.
    await page.route('**/client/channels/*/messages', (r) => (r.request().method() === 'POST' ? r.abort('internetdisconnected') : r.fallback()))
    for (const [text, key] of [['zz-join kept, added', 'Alt+Shift+Enter'], ['zz-join kept, after it', 'Enter']] as const) {
      await input.fill(text)
      await input.press(key)
      await expect.poll(() => input.inputValue()).toBe('')
    }
    await page.reload()
    await page.locator('.composer textarea').waitFor()
    await page.unroute('**/client/channels/*/messages')
    const kept = (text: string) => fields.sent.filter((b) => b['content'] === text)
    await expect.poll(() => kept('zz-join kept, after it').length, { timeout: 40_000 }).toBeGreaterThan(0)
    expect(kept('zz-join kept, added').at(-1)).toMatchObject({ delivery: 'add' })
    expect(kept('zz-join kept, after it').at(-1)).toMatchObject({ join: true })
    expect(Number(kept('zz-join kept, after it').at(-1)!['join_after'])).toBeLessThan(5_000)

    // Off again, every message goes as before.
    await (await advanced()).click()
    await page.keyboard.press('Escape')
    expect((await send('zz-join off again')).body).not.toHaveProperty('join')
    // A hub that cannot join is not asked to.
    fields.adding.delete(ids.spoken)
    await page.reload()
    await go(page, 'spoken')
    const older = await send('zz-join older hub')
    expect(older.body).not.toHaveProperty('join')
  } finally {
    fields.adding.delete(ids.spoken)
    await fields.report(ids.spoken, [])
    await context.close()
  }
}, 120_000)

// Each row sets out a little after the one below it. Add made them four, and the fourth had no turn of its own: the top
// one came up with the lowest.
test.skipIf(!after)('hold: the ways come up one after another from the thumb, Add with them', async () => {
  fields.adding.add(ids.spoken)
  const { context, page } = await open('phone')
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await go(page, 'spoken')
    await page.locator('.composer textarea').fill('Use the blue header')
    const cdp = await context.newCDPSession(page), at = await box(page.locator('.composer .send'))
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x + at.width / 2, y: at.y + at.height / 2 }] })
    const rows = page.locator('.hold-ways .hold-way')
    await rows.nth(3).waitFor()
    expect(await rows.locator('.hold-way-label').allTextContents()).toEqual(['Fork', 'Queue', 'Add', 'Interrupt'])
    const turns = (await rows.locator('.hold-way-face').evaluateAll((all) => all.map((el) => parseFloat(getComputedStyle(el).animationDelay)))).reverse()
    expect(turns).toEqual([...new Set(turns)].sort((a, b) => a - b))
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 60, y: 200 }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } finally {
    fields.adding.delete(ids.spoken)
    await context.close()
  }
}, 60_000)

for (const theme of ['vocorum', 'dark']) for (const view of ['phone', 'desktop'] as const) test.skipIf(!after || !shots)(`stills: adding, ${view}, ${theme}`, async () => {
  fields.adding.add(ids.spoken)
  fields.queues.delete(ids.spoken)
  const { context, page } = await open(view)
  try {
    await page.addInitScript((th) => { localStorage.setItem('theme', th) }, theme)
    await go(page, 'spoken')
    if (theme === 'dark') await page.evaluate(() => { document.documentElement.dataset['theme'] = 'dark' })
    const input = page.locator('.composer textarea')
    const posted = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/messages'))
    await input.fill('Use the blue header, and keep the old name')
    if (view === 'desktop') {
      await inline(page).getByRole('button', { name: 'Add' }).hover()
      await page.locator('.tip').waitFor()
      await still(page, `adding-ways-${view}-${theme}`)
      await input.press('Alt+Shift+Enter')
    } else {
      const cdp = await context.newCDPSession(page)
      const at = await box(page.locator('.composer .send'))
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
      await touch('touchStart', at.x + at.width / 2, at.y + at.height / 2)
      await page.locator('.hold-ways').waitFor()
      const add = await box(page.locator('.hold-way[data-way=add]'))
      for (let i = 1; i <= 5; i++) await touch('touchMove', at.x + at.width / 2, at.y + ((add.y + add.height / 2 - at.y) * i) / 5)
      await page.locator('.hold-way[data-way=add][data-over]').waitFor()
      await still(page, `adding-ways-${view}-${theme}`)
      await touch('touchEnd')
    }
    const { id } = (await (await posted).json()) as { id: string }
    await page.locator(`#m-${id} .send-waiting`).waitFor()
    await fields.report(ids.spoken, [{ id: 'a1', messageId: id, queuedAt: NOW, add: true }, { id: 'q1', from: { kind: 'person', name: 'Alice' }, text: 'Then run the tests', queuedAt: NOW }, { id: 'q2', from: { kind: 'person', name: 'Alice' }, text: 'Then write the release notes', queuedAt: NOW }])
    await strip(page).getByRole('button', { name: '3 waiting' }).waitFor()
    await page.mouse.move(0, 0)
    await still(page, `adding-waits-${view}-${theme}`)
    await strip(page).getByRole('button', { name: '3 waiting' }).click()
    await page.locator('.queue-item').nth(2).waitFor()
    await page.waitForTimeout(400)
    await still(page, `adding-list-${view}-${theme}`)
  } finally {
    fields.adding.delete(ids.spoken)
    await fields.report(ids.spoken, [])
    await context.close()
  }
}, 120_000)
