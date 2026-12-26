// A made-up hub of a busy owner's size, and the events his agents make while he touches nothing, for the
// tests and the measurement of what the page at rest costs (at-rest.browser.test.ts).
// The mix was counted on a real hub (kinds, sizes and which fields change, no content) over 90 seconds.
import type { Page } from 'playwright-core'
import type { Fold, Size } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

export const SIZE = { servers: 5, projects: 90, threads: 5000, listed: 450, sessions: 320, busy: 60 }

const snow = (ms: number, n = 0) => String((BigInt(Math.floor(ms) - 1420070400000) << 22n) + BigInt(n))
const DAY = 86_400_000

type Row = Record<string, any>
type Hub = { threads: Row[]; sessions: Row[]; projects: Row[]; guilds: Row[]; bot: Row; services: Row[] }

/** The demo's own state made big. The open server keeps its own channels and gets the most threads, as his does. */
function grow(state: Row, now: number): Hub {
  const home = state['guild'], project = state['channels'].find((c: Row) => c['name'] === 'kimaki'), sample = state['threads'][0]
  const category = state['channels'].find((c: Row) => c['type'] === 4)
  const guilds = [...(state['guilds'] ?? [home])]
  for (let i = guilds.length; i < SIZE.servers; i++) guilds.push({ ...guilds[0], id: snow(now - 400 * DAY, i), name: `Server ${i}` })
  const projects: Row[] = []
  for (let i = 0; i < SIZE.projects; i++) {
    const guild = guilds[i % 3 ? 0 : 1 + (i % (SIZE.servers - 1))]!
    projects.push({ ...project, id: snow(now - 300 * DAY, i), name: `project-${i}`, guild_id: guild.id, parent_id: guild.id === home.id ? category.id : null, position: 10 + i })
  }
  const { thread_metadata: meta } = sample
  const threads: Row[] = Array.from({ length: SIZE.threads }, (_, i) => {
    const parent = projects[i % projects.length]!, at = i < SIZE.listed ? now - DAY * (i / 100) : now - DAY * (5 + i / 40)
    return { ...sample, id: snow(at - DAY, i), name: `Thread ${i}`, parent_id: parent['id'], guild_id: parent['guild_id'], last_message_id: snow(at, i), last_message: null, message_count: 20 + (i % 70),
      count_epoch: 'made-up', count_revision: 1, lifecycle: i < SIZE.busy ? 'live' : 'done', total_message_sent: 20, thread_metadata: { ...meta, archived: i >= SIZE.listed } }
  })
  const session = (t: Row, i: number): Row => ({ id: t['id'], title: t['name'], projectId: t['parent_id'], project: 'project', machine: category.name, state: i < SIZE.busy ? 'busy' : i % 5 ? 'idle' : 'done',
    since: new Date(now - i * 60_000).toISOString(), lastMessageId: t['last_message_id'], lastStep: 'Reads a file', ...(i < SIZE.busy && { runStartedAt: now - 600_000, activity: { working: true, workers: false, source: 'agent' } }) })
  const services: Row[] = Array.from({ length: 60 }, (_, i) => ({ unit: `made-up-${i}.service`, kind: 'service', description: 'A made-up service that keeps something going', status: i ? 'running' : 'failed', sub: 'running', pid: 1000 + i, since: new Date(now - DAY).toISOString(), restarts: 0, enabled: true, transient: false, version: null, next: null, threads: [], timer: null, runs: null, memory: 1e7 + i }))
  return { threads, sessions: threads.slice(0, SIZE.sessions).map(session), projects, guilds, services, bot: state['users'].find((u: Row) => u['bot']) }
}

/** Counts what React draws, by the event being applied, and hands the test the page's own socket. Runs before the page's scripts. */
function probe() {
  const q = { on: false, kind: '', drawn: {} as Record<string, number>, names: {} as Record<string, Record<string, number>>, socket: null as WebSocket | null }
  Object.assign(window, { atRest: q })
  type Fiber = { tag: number; flags: number; type: any; child: Fiber | null; sibling: Fiber | null; alternate: Fiber | null }
  // As React's own tools tell it: a component that ran is marked, one whose child is the same as before was passed over with all below it.
  const walk = (first: Fiber | null) => {
    for (let f = first; f; f = f.sibling) {
      if ([0, 1, 11, 14, 15].includes(f.tag) && (!f.alternate || f.flags & 1)) {
        const name = f.type?.displayName || f.type?.name || f.type?.type?.name || f.type?.render?.name || '?', by = (q.names[q.kind] ??= {})
        q.drawn[q.kind] = (q.drawn[q.kind] ?? 0) + 1
        by[name] = (by[name] ?? 0) + 1
      }
      if (f.child && f.child !== f.alternate?.child) walk(f.child)
    }
  }
  Object.assign(window, { __REACT_DEVTOOLS_GLOBAL_HOOK__: { supportsFiber: true, renderers: new Map(), inject: () => 1, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onCommitFiberRoot(_: number, root: { current: Fiber }) { if (q.on) walk(root.current.child) } } })
  const Native = window.WebSocket
  window.WebSocket = class extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols)
      if (String(url).endsWith('/client/events')) q.socket = this
    }
  }
}

export type Told = { t: string; d: Row }
export type Cost = { drawn: Record<string, number>; names: Record<string, Record<string, number>>; ms: number[] }

/** A window on the big hub, open at `hash`. `first`: runs in the page before the app. */
export async function openBig(f: Fold, hash: string, size: Size = 'desktop', { first, motion }: { first?: () => void; motion?: true } = {}) {
  const now = Date.now()
  let hub: Hub | undefined
  const p = await f.page(size, {}, { motion })
  if (first) await p.addInitScript(first)
  await p.addInitScript(probe)
  await rewriteState(p, (state: Row) => {
    hub ??= grow(state, now)
    // Half of the busy threads he has not read, as most of an owner's are.
    const read = Object.fromEntries(hub.threads.filter((_, i) => i >= SIZE.busy || i % 2).map((t) => [t['id'], t['last_message_id']]))
    return { ...state, guilds: hub.guilds, channels: [...state['channels'], ...hub.projects], threads: [...state['threads'], ...hub.threads], read: { ...state['read'], ...read } }
  })
  await p.route('**/client/overview', async (route) => {
    const body = await (await route.fetch()).json()
    while (!hub) await new Promise((r) => setTimeout(r, 20))
    await route.fulfill({ json: { ...body, sessions: [...body.sessions, ...hub.sessions] } })
  })
  // The app reads the unread chats next to the open one ahead: those made up are chats it may read, with nothing in them.
  // Refused, it would read all it may see again, and have the lists drawn for it.
  await p.route(/\/client\/(channels|threads)\/\d+\/(messages|window|jobs)/, async (route) => {
    const response = await route.fetch()
    return response.status() === 404 ? route.fulfill({ json: route.request().url().endsWith('/jobs') ? { jobs: [] } : { messages: [], hasMore: false } }) : route.fulfill({ response })
  })
  await p.route('**/client/services', async (route) => { const body = await (await route.fetch()).json(); await route.fulfill({ json: { ...body, services: hub?.services ?? [] } }) })
  await f.go(p, hash)
  await p.locator('.sidebar .channel', { hasText: 'Thread 1' }).first().waitFor({ state: size === 'desktop' ? 'visible' : 'attached' })
  await settled(p)
  return { p, say: agents(hub!, now) }
}
export type Big = Awaited<ReturnType<typeof openBig>>

/** Nothing has been drawn for a second. */
export async function settled(p: Page) {
  await p.evaluate(async () => {
    const q = (window as any).atRest, end = performance.now() + 20_000
    q.on = true
    q.kind = 'settling'
    for (let was = -1, since = performance.now(); performance.now() < end && performance.now() - since < 1000;) {
      const now = q.drawn.settling ?? 0
      if (now !== was) [was, since] = [now, performance.now()]
      await new Promise((r) => setTimeout(r, 50))
    }
    q.on = false
  })
}

/** Gives the page these events as its socket would, each in a task of its own, and says what each kind drew. */
export async function tell(p: Page, events: Told[]): Promise<Cost> {
  return p.evaluate(async (events) => {
    const q = (window as any).atRest, ms: number[] = []
    q.drawn = {}
    q.names = {}
    q.on = true
    // After React's own passes: what it left for later runs in tasks it queued before this one.
    const task = () => new Promise<void>((done) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); done() }; c.port2.postMessage(0) })
    for (const { t, d } of events) {
      q.kind = t
      const from = performance.now()
      q.socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ t, d }) }))
      await Promise.resolve()
      ms.push(performance.now() - from)
      await task()
      await task()
      q.kind = 'between'
      await new Promise((r) => setTimeout(r, 5))
    }
    q.on = false
    return { drawn: q.drawn, names: q.names, ms }
  }, events)
}

/** What the agents of the big hub say, each kind as the hub sends it. */
function agents(hub: Hub, now: number) {
  let n = 0, clock = Date.now()
  const id = () => snow((clock = Math.max(clock + 1, Date.now())), ++n), newest = new Map<string, Row>(), counts = new Map<string, number>(), sessions = new Map(hub.sessions.map((s) => [s['id'], s]))
  const said = {
    /** Each busy agent in turn. */
    thread: (i: number) => hub.threads[i % SIZE.busy]!,
    session: (t: Row, patch: Row): Told => {
      const next = { ...sessions.get(t['id'])!, ...patch }
      sessions.set(t['id'], next)
      return { t: 'SESSION_STATE', d: { ...next, server_time_ms: Date.now() } }
    },
    message: (t: Row): Told => {
      const m = { id: id(), channel_id: t['id'], guild_id: t['guild_id'], type: 0, author: hub.bot, content: `Step ${n}: read the file and changed a line in it.`, timestamp: new Date(clock).toISOString(), edited_timestamp: null, attachments: [], embeds: [], components: [], mentions: [], mention_roles: [], mention_everyone: false, pinned: false }
      newest.set(t['id'], m)
      return { t: 'MESSAGE_CREATE', d: m }
    },
    edit: (t: Row): Told => ({ t: 'MESSAGE_UPDATE', d: { ...(newest.get(t['id']) ?? said.message(t).d), content: `Edited ${++n}. ${'Words of a step. '.repeat(60)}`, edited_timestamp: new Date().toISOString(), delete_revision: n } }),
    count: (t: Row): Told => {
      const count = (counts.get(t['id']) ?? t['message_count']) + 1
      counts.set(t['id'], count)
      return { t: 'THREAD_COUNT', d: { id: t['id'], guild_id: t['guild_id'], parent_id: t['parent_id'], message_count: count, count_epoch: 'made-up', count_revision: ++n + 1 } }
    },
    /** A thread told whole, as its bot's library has it: its counts have moved, and nothing he sees. */
    thread_update: (t: Row, patch: Row = {}): Told => ({ t: 'THREAD_UPDATE', d: { ...Object.fromEntries(Object.entries(t).filter(([k]) => !['last_message', 'last_message_id', 'last_author_id'].includes(k))), message_count: counts.get(t['id']) ?? t['message_count'], total_message_sent: ++n, count_epoch: 'made-up', count_revision: n + 1, ...patch } }),
    typing: (t: Row): Told => ({ t: 'TYPING_START', d: { channel_id: t['id'], user_id: hub.bot['id'], timestamp: Math.floor(Date.now() / 1000) } }),
    services: (): Told => ({ t: 'SERVICES_CHANGED', d: { changed: hub.services.slice(1, 28).map((s) => ({ ...s, memory: 1e7 + ++n })), removed: [], replicas: {} } }),
    routines: (): Told => ({ t: 'ROUTINES_UPDATE', d: { machine: 'workstation', updated_at: ++n, routines: Array.from({ length: 24 }, (_, i) => ({ id: `r${i}`, prompt: 'Looks at what came in and says what matters. '.repeat(5), schedule: '0 * * * *', channel_id: null, thread_id: hub.threads[i]!['id'], agent: null, model: null, next_run: new Date(now + DAY).toISOString(), status: 'planned' })) } }),
    presence: (): Told => ({ t: 'PRESENCE_UPDATE', d: { user_id: hub.bot['id'], status: 'online', activity: `Working in ${++n} threads`, machines: [{ machine: 'workstation', online: true }] } }),
    /** An extension's own event: the app passes it on and shows nothing of it. */
    steps: (t: Row): Told => ({ t: 'EXTENSION_STEPS', d: { thread_id: t['id'], seq: ++n, steps: [{ id: `s${n}`, at: Date.now(), line: 'Reads a file' }] } }),
  }
  return said
}

/** The 90 seconds as they were counted, in the hub's order: an agent's message, its thread's count, its session. */
export function mix({ say }: Big, rounds = 1): Told[] {
  const out: Told[] = []
  for (let i = 0; i < 40 * rounds; i++) {
    const t = say.thread(i * 7)
    const message = say.message(t)
    out.push(message, say.count(t), say.session(t, { lastMessageId: message.d['id'], lastStep: `Step ${i}`, since: new Date().toISOString() }), say.edit(t), say.session(say.thread(i * 11 + 3), { lastStep: `Reads file ${i}` }))
    if (i % 3 === 0) out.push(say.thread_update(say.thread(i)))
    if (i % 5 === 0) out.push(say.steps(t))
    if (i % 7 === 0) out.push(say.services())
    if (i % 20 === 0) out.push(say.routines(), say.presence())
  }
  return out
}
