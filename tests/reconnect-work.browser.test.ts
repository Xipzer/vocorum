import fs from 'node:fs'
import type { Page, Request } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, waitFor } from './helpers.ts'

// Reconnect work outside Jobs, measured apart: when the active chat first shows what arrived in
// the gap, state reads, live-run reads (and how many find no run), message refresh concurrency,
// and queue reads, with the page shown and hidden. A cold set of visited threads sits behind it.
let f: Fold
const COLD = 30
const out = process.env['MEASURE'] ? `../${process.env['MEASURE']}-work.json` : null

beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

type Call = { path: string; kind: string; start: number; end?: number; body?: unknown }
const kindOf = (path: string) =>
  path === '/client/state' ? 'state'
    : path === '/client/overview' ? 'overview'
      : /^\/client\/channels\/\d+\/messages$/.test(path) ? 'messages'
        : /^\/client\/threads\/\d+\/live$/.test(path) ? 'live'
          : /^\/client\/threads\/\d+\/queue$/.test(path) ? 'queue'
            : /^\/client\/threads\/\d+\/jobs/.test(path) ? 'jobs'
              : path.startsWith('/client/') ? path.replace(/\d{6,}/g, ':id') : null

/** `from`: what the page gets in place of a frame of the hub. */
async function device(p: Page, from?: (raw: string) => string) {
  const calls: Call[] = []
  const open = new Map<Request, Call>()
  const t0 = Date.now()
  p.on('request', r => {
    const url = new URL(r.url()), kind = r.method() === 'GET' ? kindOf(url.pathname) : null
    if (!kind) return
    const call = { path: url.pathname, kind, start: Date.now() - t0 }
    calls.push(call)
    open.set(r, call)
  })
  const done = async (r: Request) => {
    const call = open.get(r)
    if (!call) return
    open.delete(r)
    call.end = Date.now() - t0
    if (call.kind === 'live') call.body = await r.response().then(res => res?.json()).catch(() => null)
  }
  p.on('requestfinished', r => void done(r))
  p.on('requestfailed', r => void done(r))
  let gate = Promise.resolve(), resume = () => {}, cut = async () => {}, hellos = 0, helloAt = 0
  // The threads whose run the page says it shows, each time it says so.
  const watched: string[][] = []
  await p.routeWebSocket('**/client/events', async client => {
    await gate
    const server = client.connectToServer()
    cut = async () => { await Promise.all([client.close({ code: 1000 }), server.close({ code: 1000 })]) }
    client.onMessage(raw => {
      const said = JSON.parse(String(raw)) as { op?: string; d?: { live?: string[] } }
      if (said.op === 'focus' && said.d?.live) watched.push(said.d.live)
      server.send(raw)
    })
    server.onMessage(raw => {
      if (String(raw).startsWith('{"t":"HELLO"')) { hellos++; helloAt = Date.now() }
      client.send(from ? from(String(raw)) : raw)
    })
  })
  const now = () => Date.now() - t0
  const quiet = async (ms = 1200) => {
    let last = now()
    for (;;) {
      await p.waitForTimeout(150)
      if (open.size) last = now()
      else if (calls.some(c => c.end === undefined)) last = now()
      else if (now() - Math.max(last, ...calls.map(c => c.end ?? 0)) >= ms) return
    }
  }
  return {
    calls, now, quiet, watched, hellos: () => hellos, helloAt: () => helloAt,
    sleep: async () => { gate = new Promise<void>(r => { resume = r }); await cut() },
    wake: () => resume(),
  }
}

const hide = (p: Page, on: boolean) => p.evaluate(on => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (on ? 'hidden' : 'visible') })
  document.dispatchEvent(new Event('visibilitychange'))
}, on)

function summary(calls: Call[], from: number, ids: { active: string; cold: Set<string> }) {
  const window = calls.filter(c => c.start >= from)
  const count = (kind: string) => window.filter(c => c.kind === kind).length
  const messages = window.filter(c => c.kind === 'messages')
  let peak = 0
  for (const m of messages) peak = Math.max(peak, messages.filter(o => o.start <= m.start && (o.end ?? Infinity) > m.start).length)
  const thread = (c: Call) => /\/(\d+)\/[a-z]+$/.exec(c.path)?.[1] ?? ''
  const live = window.filter(c => c.kind === 'live')
  const other: Record<string, number> = {}
  for (const c of window) if (!['state', 'overview', 'messages', 'live', 'queue', 'jobs'].includes(c.kind)) other[c.kind] = (other[c.kind] ?? 0) + 1
  return {
    state: count('state'), overview: count('overview'),
    messages: messages.length, messagesPeak: peak,
    activeFirst: messages.length ? thread(messages[0]!) === ids.active : null,
    activeReads: messages.filter(m => thread(m) === ids.active).length,
    // Cold reads that started before the active chat's first read answered.
    coldDuringActive: (() => { const a = messages.find(m => thread(m) === ids.active); return a ? messages.filter(m => thread(m) !== ids.active && m.start < (a.end ?? Infinity)).length : null })(),
    coldMessages: messages.filter(m => ids.cold.has(thread(m))).length,
    live: live.length, liveMisses: live.filter(c => (c.body as { run?: unknown } | null)?.run === null).length,
    liveThreads: [...new Set(live.map(thread))].map(id => (id === ids.active ? 'active' : ids.cold.has(id) ? 'cold' : 'other')),
    queue: count('queue'), queueThreads: [...new Set(window.filter(c => c.kind === 'queue').map(thread))].map(id => (id === ids.active ? 'active' : ids.cold.has(id) ? 'cold' : 'other')),
    jobs: count('jobs'), other, total: window.length,
  }
}

test.skipIf(!ready)('reconnect work with an active chat and a cold set, shown and hidden', async () => {
  const { kimaki, thread: active } = f.demo
  const cold: { id: string; send: (s: string) => Promise<unknown> }[] = []
  for (let i = 0; i < COLD; i++) {
    const th = await kimaki.threads.create({ name: `Cold sample ${i}` })
    await th.send(`Cold sample ${i} first`)
    await th.send(`Cold sample ${i} second`)
    cold.push(th)
  }
  // The machine takes queued sends; the active thread has one item waiting.
  const fromBot = (route: string, method: string, body: unknown) =>
    fetch(`${f.hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect((await fromBot('/hub/hello', 'POST', { features: ['delivery'] })).status).toBe(200)
  await waitFor(() => f.hub.sessions.summaryOf(active.id)?.sendChoice === true)
  const item = { id: 'sample-1', from: { kind: 'agent', name: 'Sample' }, text: 'Run the sample again', queuedAt: Date.now() }
  expect((await fromBot(`/hub/queues/${active.id}`, 'PUT', { seq: 1, items: [item], left: [], sleep: null, merge_auto: true })).status).toBe(200)
  const p = await f.page('desktop')
  const d = await device(p)
  const ids = { active: active.id, cold: new Set(cold.map(c => c.id)) }
  const results: Record<string, unknown>[] = []
  try {
    for (const th of cold) {
      await f.go(p, `#/c/${th.id}`)
      await p.locator('.messages .message').first().waitFor()
    }
    await f.go(p, `#/c/${active.id}`)
    await p.locator('.messages .message').first().waitFor()
    await waitFor(() => d.hellos() > 0)
    await d.quiet()
    let n = 0
    for (const shown of [true, true, true, false, false, false]) {
      n++
      await d.sleep()
      await waitFor(() => !f.hub.events.connections().some(c => c.userId === f.owner && c.channelId === active.id))
      if (!shown) await hide(p, true)
      const gap = await active.send(`Gap active ${n}`) as { id: string }
      for (const th of cold.slice(0, 5)) await th.send(`Gap cold ${n}`)
      // When the active chat first shows the gap's message, on the page's own clock.
      await p.evaluate(id => {
        const w = window as unknown as { shownAt?: number }
        w.shownAt = undefined
        const seen = () => { if (document.getElementById(`m-${id}`)) { w.shownAt = Date.now(); observer.disconnect() } }
        const observer = new MutationObserver(seen)
        observer.observe(document.body, { childList: true, subtree: true })
      }, gap.id)
      const from = d.now()
      const hellos = d.hellos()
      const wokeAt = Date.now()
      d.wake()
      await waitFor(() => d.hellos() > hellos)
      if (shown) await p.locator(`#m-${gap.id}`).waitFor({ state: 'attached' })
      await d.quiet()
      const shownAt = await p.evaluate(() => (window as unknown as { shownAt?: number }).shownAt ?? null)
      results.push({ cycle: n, shown, wakeToHelloMs: d.helloAt() - wokeAt, helloToRenderMs: shownAt === null ? null : shownAt - d.helloAt(), ...summary(d.calls, from, ids) })
      if (!shown) {
        await hide(p, false)
        await p.locator(`#m-${gap.id}`).waitFor({ state: 'attached' })
        await d.quiet()
      }
    }
  } finally {
    if (out) fs.writeFileSync(out, JSON.stringify({ cold: COLD, results, calls: d.calls }, null, 1))
    await p.context().close()
  }
  console.log('RESULTS', JSON.stringify(results))
  expect(results.length).toBe(6)
  // Per reconnect, shown or hidden: one state read, the active chat once and before the rest,
  // only the chats that changed, the live run from the focus reply, services once.
  for (const r of results) expect.soft({ ...r, other: (r.other as Record<string, number>)['/client/services'] }).toMatchObject({
    state: 1, activeReads: 1, coldDuringActive: 0, coldMessages: 5, live: 0, other: 1, queue: 1 })
}, 240_000)

// Launch: the state snapshot is taken before the event socket exists. What happens in between
// must show once, keep a receipt and an explicit unread from another device, and not quiet a push.
test.skipIf(!ready)('an event between the launch snapshot and the socket is kept once, with late receipts, explicit unread and its push', async () => {
  const other = await pairedDevice(f.hub, 'other')
  const guild = f.hub.options.config.guildId
  const make = async (name: string) => (await other.json(`/client/guilds/${guild}/channels`, { method: 'POST', json: { name } })).id as string
  const say = async (id: string, content: string) => ((await f.demo.bot.channels.fetch(id)) as unknown as { send: (s: string) => Promise<{ id: string }> }).send(content)
  const [x, y, z] = [await make('gap-mention'), await make('gap-receipt'), await make('gap-unread')]
  await say(x, 'Before the launch')
  await say(y, 'Read elsewhere later')
  const z1 = await say(z, 'Unread again later, first')
  const z2 = await say(z, 'Unread again later, second')
  const last = async (id: string) => { const page = await other.json<{ messages?: { id: string }[] } | { id: string }[]>(`/client/channels/${id}/messages`); const list = Array.isArray(page) ? page : page.messages ?? []; return list.map(m => m.id).sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)).at(-1)! }
  await other.json('/client/read', { method: 'PUT', json: { read: { [x]: await last(x), [z]: z2.id } } })
  const pushes: { channel: string; kind: string; quiet: string[] }[] = []
  const notifications = f.hub.notifications as unknown as { pushAll: (payload: { channel_id: string; kind: string }, only: { userId?: string; unlessReading?: string }) => Promise<unknown> }
  const pushAll = notifications.pushAll.bind(notifications)
  notifications.pushAll = async (payload, only) => {
    if (payload.channel_id === x || payload.channel_id === f.demo.website.id) pushes.push({ channel: payload.channel_id, kind: payload.kind, quiet: only.userId && only.unlessReading ? [...f.hub.events.reading(only.userId, only.unlessReading)] : [] })
    return pushAll(payload, only)
  }
  const p = await f.page('desktop')
  let release = () => {}, hellos = 0
  const gate = new Promise<void>(r => { release = r })
  const frames: string[] = []
  await p.routeWebSocket('**/client/events', async client => {
    await gate
    const server = client.connectToServer()
    server.onMessage(raw => {
      const text = String(raw)
      if (text.startsWith('{"t":"HELLO"')) hellos++
      frames.push(text.slice(0, 40))
      client.send(raw)
    })
  })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.messages .message').first().waitFor()
    // The snapshot is in; the socket is not. Things happen elsewhere.
    expect(hellos).toBe(0)
    const mention = await say(x, `<@${f.owner}> a mention in the gap`)
    const here = await say(f.demo.website.id, 'Arrived in the gap, in the open chat')
    await other.json('/client/read', { method: 'PUT', json: { read: { [y]: await last(y) } } })
    await other.json('/client/read', { method: 'PUT', json: { unread: { [z]: z1.id } } })
    await waitFor(() => pushes.some(push => push.channel === x))
    release()
    await waitFor(() => hellos > 0)
    await p.locator(`#m-${here.id}`).waitFor({ state: 'attached' })
    const row = (id: string) => p.locator(`.sidebar button[data-nav="${id}"]`).evaluate(el => ({ unread: el.classList.contains('unread'), mentions: el.querySelector('.badge.num')?.textContent ?? null }))
    await expect.poll(() => row(x)).toEqual({ unread: true, mentions: '1' })
    await expect.poll(() => row(y)).toEqual({ unread: false, mentions: null })
    await expect.poll(() => row(z)).toEqual({ unread: true, mentions: null })
    await p.waitForTimeout(800)
    expect(await row(x)).toEqual({ unread: true, mentions: '1' })
    expect(await p.locator(`#m-${here.id}`).count()).toBe(1)
    const pushed = pushes.filter(push => push.channel === x)
    expect(pushed).toEqual([{ channel: x, kind: 'mention', quiet: [] }])
    // Opening the mention shows it once and clears the badge.
    await p.locator(`.sidebar button[data-nav="${x}"]`).click()
    await p.locator(`#m-${mention.id}`).waitFor({ state: 'attached' })
    expect(await p.locator(`#m-${mention.id}`).count()).toBe(1)
    await expect.poll(() => row(x)).toEqual({ unread: false, mentions: null })
  } finally {
    notifications.pushAll = pushAll
    await p.context().close()
  }
}, 120_000)

// The live run after a reconnect comes from the hub's answer to the new connection's focus:
// a run that grew, ended or was replaced in the gap shows as it is, shown or hidden at the time.
test.skipIf(!ready)('a live run that changed in the gap is shown from the focus reply', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Live sample' })
  for (let i = 0; i < 3; i++) await th.send(`Live sample note ${i}`)
  await th.send('-# thinking · 3s · Sample the run')
  await waitFor(() => f.hub.sessions.summaryOf(th.id)?.machine === 'workstation')
  let seq = 0, run = 'run-1'
  const put = async (body: Record<string, unknown>) => {
    const r = await fetch(`${f.hub.localUrl}/hub/live/${th.id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ seq: ++seq, run, ...body }) })
    expect(r.status).toBe(200)
  }
  const say = (text: string) => put({ reasoning: { block: 'b1', offset: 0, text }, tools: [] })
  await say('First sample thought')
  const p = await f.page('desktop', { 'vocorum.steps.reasoning': '1' })
  const d = await device(p)
  const box = p.locator('.steps-live .step-reasoning.live')
  const typing = setInterval(() => void th.sendTyping().catch(() => {}), 4000)
  const reads = () => d.calls.filter(c => c.kind === 'live').length
  const steps: Record<string, unknown>[] = []
  const cycle = async (step: string, during: () => Promise<void>, hidden = false) => {
    await d.sleep()
    await waitFor(() => !f.hub.events.connections().some(c => c.userId === f.owner && c.channelId === th.id))
    if (hidden) await hide(p, true)
    await during()
    const before = reads(), hellos = d.hellos()
    d.wake()
    await waitFor(() => d.hellos() > hellos)
    if (hidden) {
      await d.quiet()
      await hide(p, false)
    }
    await d.quiet()
    steps.push({ step, liveReads: reads() - before })
  }
  try {
    await th.sendTyping()
    await f.go(p, `#/c/${th.id}`)
    await expect.poll(() => box.innerText()).toContain('First sample thought')
    await d.quiet()
    await cycle('grew', () => say('First sample thought, then more in the gap'))
    await expect.poll(() => box.innerText()).toContain('more in the gap')
    await cycle('hidden grew', () => say('First sample thought, then more while hidden'), true)
    await expect.poll(() => box.innerText()).toContain('more while hidden')
    await cycle('replaced', async () => { run = 'run-2'; await say('A second run began offline') })
    await expect.poll(() => box.innerText()).toContain('A second run began offline')
    await cycle('ended', () => put({ reasoning: null, tools: [] }))
    await expect.poll(() => box.count()).toBe(0)
  } finally {
    clearInterval(typing)
    if (out) fs.writeFileSync(out.replace('-work.json', '-live.json'), JSON.stringify(steps, null, 1))
    await p.context().close()
  }
  console.log('LIVE', JSON.stringify(steps))
  expect(steps.map(s => s.liveReads)).toEqual([0, 0, 0, 0])
}, 120_000)

// What was written in the gap waits for one answer of the hub, not for the state's and then its own.
for (const phone of [false, true]) test.skipIf(!ready)(`after a gap the open chat is asked for beside the state, and once, ${phone ? 'on a phone' : 'on a computer'}`, async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Beside the state' })
  for (let i = 0; i < 4; i++) await th.send(`Before the gap ${i}`)
  const p = await f.page(phone ? 'phone' : 'desktop')
  const d = await device(p)
  const asked = (from: number) => d.calls.filter(c => c.start >= from && c.kind === 'messages' && c.path.includes(th.id)).length
  // The page's other reads wait for the chat and the state (chat-first.ts): on a weak line they are several times its size.
  // Pictures are the browser's own.
  const others = (from: number) => d.calls.filter(c => c.start >= from && !/^\/client\/(state|auth\/|avatars\/)/.test(c.path) && !new RegExp(`${th.id}/(messages|live|queue)`).test(c.path)).map(c => c.path)
  let hold = Promise.resolve(), state = () => {}, short = false
  await p.route('**/client/state', async route => { const response = await route.fetch(); await hold; await route.fulfill({ response }).catch(() => {}) })
  await p.route(`**/client/channels/${th.id}/messages*`, async route => {
    if (!short) return route.fallback()
    short = false
    const response = await route.fetch(), body = await response.json() as { messages: unknown[] }
    body.messages.pop()
    // It is not the answer the hub's sum is of: kept under that, it would come back as "the same".
    const { etag: _, ...headers } = response.headers()
    await route.fulfill({ response, headers, json: body })
  })
  const gap = async (text: string) => {
    await d.sleep()
    await waitFor(() => !f.hub.events.connections().some(c => c.userId === f.owner && c.channelId === th.id))
    const sent = await th.send(text) as { id: string }
    hold = new Promise<void>(r => { state = r })
    const from = d.now(), hellos = d.hellos()
    d.wake()
    await waitFor(() => d.hellos() > hellos)
    return { from, row: p.locator(`#m-${sent.id}`) }
  }
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator('.messages .message').first().waitFor()
    await waitFor(() => d.hellos() > 0)
    await d.quiet()
    const one = await gap('Written in the gap')
    await expect.poll(() => asked(one.from)).toBe(1)
    await p.waitForTimeout(300)
    // The state may say that he read it elsewhere: it is drawn with that.
    expect(await one.row.count()).toBe(0)
    expect(others(one.from)).toEqual([])
    state()
    await one.row.waitFor({ state: 'attached' })
    await d.quiet()
    expect(others(one.from).length).toBeGreaterThan(2)
    expect(asked(one.from)).toBe(1)

    // The chat's page was read before a message the state names, and the line told nothing of it: asked for once more.
    short = true
    const two = await gap('Written as the hub answered')
    await expect.poll(() => asked(two.from)).toBe(1)
    await p.waitForTimeout(300)
    expect(others(two.from)).toEqual([])
    // He does something himself: nothing waits any longer.
    await p.keyboard.press('Shift')
    await expect.poll(() => others(two.from).length).toBeGreaterThan(0)
    state()
    await two.row.waitFor({ state: 'attached' })
    expect(asked(two.from)).toBe(2)
    expect(await p.locator('.messages .message').filter({ hasText: 'the gap' }).count()).toBe(5)
  } finally {
    state()
    await p.context().close()
  }
}, 90_000)

// An alert's press reaches no page as a press: only the address says that he is somewhere else.
test.skipIf(!ready)('a chat an alert opens as the line comes back waits for nothing', async () => {
  const [th, other] = await Promise.all(['Left open', 'Of the alert'].map((name) => f.demo.kimaki.threads.create({ name })))
  await th!.send('Before the gap')
  await other!.send('Come and look')
  const p = await f.page('phone'), d = await device(p)
  let hold = Promise.resolve(), state = () => {}
  await p.route('**/client/state', async route => { const response = await route.fetch(); await hold; await route.fulfill({ response }).catch(() => {}) })
  try {
    await f.go(p, `#/c/${th!.id}`)
    await p.locator('.messages .message').first().waitFor()
    await waitFor(() => d.hellos() > 0)
    await d.quiet()
    await d.sleep()
    hold = new Promise<void>(r => { state = r })
    const from = d.now()
    d.wake()
    const asked = (id: string) => d.calls.some(c => c.start >= from && c.kind === 'messages' && c.path.includes(id))
    await expect.poll(() => asked(th!.id)).toBe(true)
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, other!.id)
    await expect.poll(() => asked(other!.id), { timeout: 4000 }).toBe(true)
    state()
    await p.locator('.messages .message', { hasText: 'Come and look' }).waitFor()
  } finally {
    state()
    await p.context().close()
  }
}, 90_000)

const working = (p: Page, id: string) => p.locator(`.sidebar [data-nav="${id}"]`).evaluate((el) => /working/i.test(el.getAttribute('aria-description') ?? ''))
let runs = 0
/** An agent's run in a thread, as its machine's bot reports it. */
function runIn(id: string) {
  const run = `row-run-${++runs}`
  let seq = runs * 1000
  const put = async (body: Record<string, unknown>) => {
    const r = await fetch(`${f.hub.localUrl}/hub/live/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ seq: ++seq, run, ...body }) })
    expect(r.status).toBe(200)
  }
  return { start: () => put({ reasoning: { block: 'b1', offset: 0, text: 'A thought' }, tools: [] }), end: () => put({ reasoning: null, tools: [] }) }
}

// The hub answers for the runs of 20 threads at the most, and a page reads the others it watches one by one. A list
// holds many more, long at rest, of which the hub has no summary: a row of one watched its run all the same.
test.skipIf(!ready)('a long list watches no run and reads none, at the start or after a reconnect, and shows at once who starts', async () => {
  const listed: string[] = []
  for (let i = 0; i < 70; i++) {
    const th = await f.demo.kimaki.threads.create({ name: `Long list ${String(i).padStart(2, '0')}` })
    await th.send(`Long list ${i}`)
    listed.push(th.id)
  }
  // As after a start of the hub, which works out no summary of a thread this old.
  await waitFor(() => listed.every(id => f.hub.sessions.summaryOf(id)))
  await f.hub.events.flush()
  const sessions = f.hub.sessions as unknown as Record<'summaries' | 'published', Map<string, unknown>>
  for (const id of listed) for (const kept of [sessions.summaries, sessions.published]) kept.delete(id)
  // A chat of its own: a page closed before this one may still stand on the hub, in WebKit, at the chat it showed.
  const beside = await f.demo.kimaki.threads.create({ name: 'Beside the long list' })
  await beside.send('Open here')
  const open = beside.id, [first, second] = [listed.at(-1)!, listed.at(-2)!], one = runIn(first), two = runIn(second)
  const p = await f.page('desktop')
  const d = await device(p)
  const reads = () => d.calls.filter(c => c.kind === 'live').map(c => /\/(\d+)\/live$/.exec(c.path)![1]!).filter(id => id !== open)
  const others = () => [...new Set(d.watched.flat())].filter(id => id !== open)
  try {
    await f.go(p, `#/c/${open}`)
    await p.locator('.messages .message').first().waitFor()
    expect(await p.locator('.sidebar [data-nav]').evaluateAll((rows, ids) => rows.filter(r => ids.includes((r as HTMLElement).dataset.nav!)).length, listed)).toBe(70)
    // Past the two seconds a page waits for what the hub's answer leaves out.
    await p.waitForTimeout(3000)
    expect([others(), reads()]).toEqual([[], []])
    expect(d.watched.at(-1)).toEqual([open])
    expect(await working(p, first)).toBe(false)
    await one.start()
    await expect.poll(() => working(p, first)).toBe(true)
    await d.sleep()
    await waitFor(() => !f.hub.events.connections().some(c => c.userId === f.owner && c.channelId === open))
    await one.end()
    await two.start()
    const hellos = d.hellos()
    d.wake()
    await waitFor(() => d.hellos() > hellos)
    await expect.poll(() => working(p, second)).toBe(true)
    await expect.poll(() => working(p, first)).toBe(false)
    await p.waitForTimeout(3000)
    expect([others(), reads()]).toEqual([[], []])
    await two.end()
    await expect.poll(() => working(p, second)).toBe(false)
  } finally {
    await p.context().close()
  }
}, 120_000)

test.skipIf(!ready)('with a hub of before, whose summaries say nothing of activity, a row still shows a run it watches', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Older hub' })
  await th.send('An older hub')
  await waitFor(() => Boolean(f.hub.sessions.summaryOf(th.id)))
  const p = await f.page('desktop'), run = runIn(th.id)
  // The summary carries no activity: what says that the agent works is the run itself. This thread's alone, for the hub
  // answers for 20 of those a page watches, and there are more here by now.
  const d = await device(p, raw => {
    const frame = JSON.parse(raw) as { t: string; d?: { id?: string; activity?: unknown } }
    if (frame.t !== 'SESSION_STATE' || frame.d?.id !== th.id) return raw
    delete frame.d.activity
    return JSON.stringify(frame)
  })
  await p.route('**/client/overview', async route => {
    const response = await route.fetch(), body = await response.json() as { sessions: { id: string; activity?: unknown }[] }
    for (const s of body.sessions) if (s.id === th.id) delete s.activity
    await route.fulfill({ response, json: body })
  })
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await expect.poll(() => d.watched.at(-1) ?? []).toContain(th.id)
    expect(await working(p, th.id)).toBe(false)
    await run.start()
    await expect.poll(() => working(p, th.id)).toBe(true)
    await run.end()
    await expect.poll(() => working(p, th.id)).toBe(false)
  } finally {
    await p.context().close()
  }
}, 60_000)
