// What the app asks the hub at launch, and when: from the navigation to the first list of chats,
// then until the event connection has greeted and nothing more is asked. The state is asked for
// together with the sign-in check, not after its answer, so the two cost one wait. It is asked a
// second time when the event connection greets, and that one is needed: the first snapshot was taken
// before the connection could carry anything (the last test here holds that).
// The log of each launch goes to $HUB_SCREENSHOTS/launch-requests.txt.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { TextChannel } from 'discord.js'
import { ready, shots, startFold, type Fold, type Size, watchSockets } from './fold-kit.ts'
import { LOGIN, waitFor } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  fs.mkdirSync(shots, { recursive: true })
  fs.rmSync(path.join(shots, 'launch-requests.txt'), { force: true })
  f = await startFold()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const STATUS = '**/client/auth/status'
const STATE = '**/client/state'

for (const theme of ['vocorum', 'og']) {
  test.skipIf(!ready)(`a thread that loads before the first event greeting is connecting, not retrying (${theme})`, async () => {
    const p = await f.page('phone', { theme })
    let release!: () => void
    const greeting = new Promise<void>((resolve) => { release = resolve })
    try {
      await p.routeWebSocket('**/client/events', (client) => {
        const server = client.connectToServer()
        server.onMessage(async (frame) => {
          await greeting
          client.send(frame)
        })
      })
      await f.go(p, `#/c/${f.demo.thread.id}`)
      await p.locator('.chat-title', { hasText: 'Fix footer' }).waitFor()
      const notice = p.locator('.offline-notice:not(.share-again)')
      await notice.waitFor({ timeout: 8000 })
      expect(await notice.textContent()).toBe('Connecting to the hub…')
      release()
      await notice.waitFor({ state: 'detached' })
    } finally {
      release()
      await p.close()
    }
  })
}

type Row = { what: string; start: number; end?: number; status?: number }
// Every request to the hub's own routes and the event connection, timed from when the watch began.
// `end`: the answer's first byte, or the connection's greeting.
function watch(p: Page) {
  const began = Date.now()
  const rows: Row[] = []
  const now = () => Date.now() - began
  const of = new Map<unknown, Row>()
  p.on('request', (r) => {
    const url = new URL(r.url())
    if (!url.pathname.startsWith('/client/')) return
    const row: Row = { what: `${r.method()} ${url.pathname}`, start: now() }
    rows.push(row)
    of.set(r, row)
  })
  p.on('response', (r) => {
    const row = of.get(r.request())
    if (!row) return
    row.end = now()
    row.status = r.status()
  })
  const open = new Map<string, Row>()
  watchSockets(p, {
    opened: (url) => {
      const row: Row = { what: `WS ${new URL(url).pathname}`, start: now() }
      rows.push(row)
      open.set(url, row)
    },
    received: (_, url) => { const row = open.get(url); if (row) row.end ??= now() },
  })
  const named = (what: string) => rows.filter((r) => r.what === what)
  return {
    rows,
    now,
    states: () => named('GET /client/state'),
    status: () => named('GET /client/auth/status'),
    sockets: () => named('WS /client/events'),
    // Nothing new asked for this long.
    async quiet(ms = 1_000) {
      for (let n = -1; n !== rows.length; ) {
        n = rows.length
        await sleep(ms)
      }
    },
  }
}

// On the page's own clock: from the app's script having run to the first row of the list of chats.
const clock = (p: Page) =>
  p.addInitScript(() => {
    const times = ((window as unknown as { launch: { ran?: number; list?: number } }).launch = {} as { ran?: number; list?: number })
    document.addEventListener('DOMContentLoaded', () => {
      times.ran = performance.now()
      const look = () => {
        if (times.list === undefined && document.querySelector('.sidebar .channel')) times.list = performance.now()
      }
      new MutationObserver(look).observe(document.body, { childList: true, subtree: true })
      look()
    })
  })
const toList = async (p: Page) => {
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  const { ran, list } = await p.evaluate(() => (window as unknown as { launch: { ran: number; list: number } }).launch)
  return Math.round(list - ran)
}

const note = (title: string, w: ReturnType<typeof watch>, extra = '') =>
  fs.appendFileSync(path.join(shots, 'launch-requests.txt'), `${title}${extra}\n${w.rows.map((r) => `  ${String(r.start).padStart(5)} ms  ${r.what}${r.end === undefined ? '' : `  (answered at ${r.end} ms${r.status && r.status >= 400 ? `: ${r.status}` : ''})`}`).join('\n')}\n\n`)

for (const size of ['desktop', 'phone'] as Size[])
  test.skipIf(!ready)(`a launch asks for the state without waiting for the sign-in check to answer (${String(size)})`, async () => {
    const p = await f.page(size)
    // The sign-in check takes 400 ms, as on a phone away from home.
    await p.route(STATUS, async (route) => {
      await sleep(400)
      await route.continue()
    })
    await clock(p)
    const w = watch(p)
    await p.goto(f.origin)
    const list = await toList(p)
    await waitFor(() => w.sockets().some((s) => s.end !== undefined))
    await w.quiet()
    note(`launch, sign-in check delayed 400 ms (${String(size)}): list after ${list} ms`, w)
    const status = w.status()[0]!
    const states = w.states()
    expect(states[0]!.start, 'the state is asked before the sign-in check has answered').toBeLessThan(status.end!)
    // Once for the launch and once when the event connection greets (see the last test): no more.
    expect(states.length).toBe(2)
    expect(states[1]!.start).toBeGreaterThanOrEqual(w.sockets()[0]!.end!)
    await p.context().close()
  }, 60_000)

test.skipIf(!ready)('a slow sign-in check and a slow state cost one wait at launch, not two', async () => {
  const p = await f.page('phone')
  for (const route of [STATUS, STATE])
    await p.route(route, async (r) => {
      await sleep(400)
      await r.continue()
    })
  await clock(p)
  const w = watch(p)
  await p.goto(f.origin)
  const list = await toList(p)
  await w.quiet()
  note(`launch, sign-in check and state each delayed 400 ms (phone): list after ${list} ms`, w)
  // One after the other they take 800 ms and more.
  expect(list).toBeGreaterThanOrEqual(400)
  expect(list).toBeLessThan(800)
  await p.context().close()
}, 60_000)

test.skipIf(!ready)('a launch with nothing slow', async () => {
  const p = await f.page('phone')
  await clock(p)
  const w = watch(p)
  await p.goto(f.origin)
  const list = await toList(p)
  await waitFor(() => w.sockets().some((s) => s.end !== undefined))
  await w.quiet()
  note(`launch, nothing delayed (phone): list after ${list} ms`, w)
  expect(w.states().length).toBe(2)
  expect(w.status().length).toBe(1)
  await p.context().close()
}, 60_000)

test.skipIf(!ready)('a signed-out device lands on the sign-in screen: the hub refuses it the state, and nothing else is asked for', async () => {
  const context = await f.browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  const p = await context.newPage()
  await p.route(STATUS, async (route) => {
    await sleep(400)
    await route.continue()
  })
  const w = watch(p)
  await p.goto(f.origin)
  await p.getByLabel('Pairing code').waitFor()
  await w.quiet()
  note('launch, signed out, sign-in check delayed 400 ms (phone)', w)
  // The state asked with the check is refused; what follows a state that landed (the overview, the lists) is never asked.
  expect(w.states().map((r) => r.status)).toEqual([401])
  expect(w.rows.map((r) => r.what).sort()).toEqual(['GET /client/auth/status', 'GET /client/state'])
  expect(await p.locator('.sidebar').count()).toBe(0)
  expect(await p.getByText("Can't reach the hub").count()).toBe(0)
  await context.close()
}, 60_000)

// Why the state is asked again when the event connection greets: the launch's snapshot is taken before
// the connection exists, so what happens in between is in neither. Without the second ask this fails.
test.skipIf(!ready)('what happens while the state is on its way at launch is there once the app is up: a new thread, and a mention counted once', async () => {
  const general = f.demo.kimaki as TextChannel
  const quiet = (await general.guild.channels.create({ name: 'launch-notes' })) as TextChannel
  await quiet.send('Before the launch.')
  const p = await f.page('phone')
  // The hub answers at once; the answer is on its way until `release`.
  let release = () => {}
  const held = new Promise<void>((done) => (release = done))
  let asked = 0
  await p.route(STATE, async (route) => {
    asked++
    const response = await route.fetch()
    await held
    await route.fulfill({ response })
  })
  const w = watch(p)
  await p.goto(f.origin)
  await waitFor(() => asked > 0)
  await sleep(300)
  const thread = await general.threads.create({ name: 'Made during the launch' })
  await thread.send('Started.')
  await quiet.send(`<@${f.owner}> one for you`)
  await sleep(300)
  release()
  await p.locator('.sidebar .channel', { hasText: 'Made during the launch' }).waitFor()
  const row = p.locator(`.sidebar .channel[data-nav="${quiet.id}"]`)
  await row.locator('.badge').waitFor()
  await w.quiet()
  note('launch, state held while a thread was made and a mention sent (phone)', w)
  expect(await row.locator('.badge').textContent()).toBe('1')
  expect(await row.getAttribute('class')).toContain('unread')
  await p.context().close()
}, 60_000)
