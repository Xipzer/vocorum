// Usage counting on the hub: only what the allow-list names is ever stored, by day and no
// finer, only the hub owner writes or reads, it is off (and has no file) until the owner switches
// it on, days are kept a year, and clearing empties them.

import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { Hub } from '../src/hub.ts'
import { SqliteDb } from '../src/sqlite.ts'
import { LOGIN, TestDevice, startTestHub, waitFor } from './helpers.ts'
import { ALLOWED, allowed, DEVICES, MAX_COUNT, VIEWPORTS, viewportBucket, type UsageReport, type UsageState } from '../src/usage/allow.ts'
import { actionName, startedText, surfaceName } from '../src/usage/report.ts'
import { usage, type Usage } from '../src/usage/server.ts'
import type { HubExtensionFactory } from '../src/extensions.ts'
import { DAY, dayBefore, dayKey, UsageStore } from '../src/usage/store.ts'

// Midday, so a day added or taken away never lands on another date.
const START = new Date(2031, 2, 10, 12, 0, 30).getTime()
const TODAY = dayKey(START)
let clock = START

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let friend: TestDevice

type Row = { day: string; device: string; viewport: string; surface: string; action: string; n: number }
const fileOf = (hub: Hub) => (hub.extensions.find((e) => e.id === 'usage') as Usage).store.file
const file = () => fileOf(t.hub)
async function stored(at = file()): Promise<Row[]> {
  const db = new SqliteDb(at)
  try {
    return (await db.execute('SELECT * FROM usage_days ORDER BY day, surface, action, device')).rows as unknown as Row[]
  } finally {
    db.close()
  }
}
// Everything SQLite keeps for the file: the database and its write-ahead log.
const bytes = (at = file()) => [at, `${at}-wal`].filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f).toString('latin1')).join('')
const post = (device: TestDevice, json: unknown) => device.fetch('/client/x/usage/counts', { method: 'POST', json })
const row = (s: string, a: string, n = 1, v = '1600-2400') => ({ s, a, v, n })

// A built-in extension with a surface of its own.
const COUNTED = { 'garden-beds': { name: 'Garden: beds', actions: ['act'] } }
const garden: HubExtensionFactory = () => ({ id: 'garden', counts: COUNTED })
const extensions = [garden, usage({ now: () => clock })]

beforeAll(async () => {
  t = await startTestHub({ extensions })
  owner = new TestDevice(t.hub)
  await owner.pair(await t.hub.store.createPairing('owner desk'))
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'mallory' } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'mallory@example.com' })
  await t.hub.refreshLogins()
  friend = new TestDevice(t.hub, { 'tailscale-user-login': 'mallory@example.com' })
  await friend.pair(invite.code)
}, 30_000)

afterAll(async () => {
  await t?.cleanup()
})

test('the hub has no usage file until counting is switched on; it is the owner\'s alone and holds days, nothing finer', async () => {
  expect(fs.existsSync(file())).toBe(false)
  expect(await owner.json<UsageState>('/client/x/usage/state')).toEqual({ on: false, since: null })
  expect(fs.existsSync(file())).toBe(false)
  expect(await owner.json<UsageState>('/client/x/usage/state', { method: 'PUT', json: { on: true } })).toEqual({ on: true, since: TODAY })
  expect(file().endsWith('/usage.db')).toBe(true)
  await post(owner, { device: 'desktop', rows: [row('channel', 'open')] })
  // The file and whatever SQLite keeps beside it.
  const beside = fs.readdirSync(t.paths.root).filter((f) => f.startsWith('usage.db'))
  expect(beside).toContain('usage.db')
  for (const f of beside) expect(fs.statSync(`${t.paths.root}/${f}`).mode & 0o777, f).toBe(0o600)
  const db = new SqliteDb(file())
  try {
    // A write-ahead log, as hub.db has.
    expect((await db.execute('PRAGMA journal_mode')).rows[0]!['journal_mode']).toBe('wal')
    // Two tables: the daily totals and two settings. No minute, hour or time column anywhere.
    expect((await db.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).rows.map((r) => r['name'])).toEqual(['usage_days', 'usage_meta'])
    expect((await db.execute('PRAGMA table_info(usage_days)')).rows.map((r) => r['name'])).toEqual(['day', 'device', 'viewport', 'surface', 'action', 'n'])
    expect((await db.execute('SELECT key, value FROM usage_meta ORDER BY key')).rows).toEqual([{ key: 'on', value: '1' }, { key: 'since', value: TODAY }])
  } finally {
    db.close()
  }
  await owner.fetch('/client/x/usage/counts', { method: 'DELETE' })
})

test('only rows on the allow-list are stored; extra fields, long strings and unknown names are dropped', async () => {
  const secret = 'the-roadmap-nobody-may-see'
  const long = 'x'.repeat(5000)
  const response = await post(owner, {
    device: 'desktop',
    // Fields a row never has, a time among them.
    channel_id: '1234567890123456789',
    at: 1930000000000,
    title: secret,
    text: long,
    rows: [
      row('thread', 'open', 2),
      // The same thing with what must never be kept riding along.
      { ...row('thread', 'dwell', 30), id: '1234567890123456789', at: 1930000000000, minute: '12:07', name: secret, content: long, user: { id: '42', username: secret } },
      // Surfaces and actions nobody listed.
      row(secret, 'open'),
      row('thread', secret),
      row(`thread ${secret}`, 'open'),
      row('thread', 'send'),
      row('composer', 'open'),
      row('constructor', 'open'),
      row('__proto__', 'open'),
      row(long, long),
      // A width bucket nobody listed.
      row('channel', 'open', 1, secret),
      row('channel', 'open', 1, '1440'),
      // Counts that are not counts.
      row('channel', 'open', 0),
      row('channel', 'open', -3),
      row('channel', 'open', 1.5),
      { s: 'channel', a: 'open', v: 'phone', n: '4' },
      { s: 'channel', a: 'open', v: 'phone' },
      // Not rows at all.
      null,
      secret,
      [secret],
      // A count past the most one post may add is cut down.
      row('channel', 'dwell', 1_000_000, 'phone'),
      row('workspace', 'open-auto'),
      // Time watched is for pages only.
      row('voice-room', 'watch', 90, '3200+'),
      row('workspace', 'watch', 30),
      row('panel-pins', 'watch', 30),
      row('settings-appearance', 'open'),
      row('garden-beds', 'act', 5),
      row('garden-beds', 'open'),
    ],
  })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ stored: 7, dropped: 21 })

  // Each under the hub's own day, whatever time a post claimed.
  const days = await stored()
  expect(days).toEqual([
    { day: TODAY, device: 'desktop', viewport: 'phone', surface: 'channel', action: 'dwell', n: MAX_COUNT },
    { day: TODAY, device: 'desktop', viewport: '1600-2400', surface: 'garden-beds', action: 'act', n: 5 },
    { day: TODAY, device: 'desktop', viewport: '1600-2400', surface: 'settings-appearance', action: 'open', n: 1 },
    { day: TODAY, device: 'desktop', viewport: '1600-2400', surface: 'thread', action: 'dwell', n: 30 },
    { day: TODAY, device: 'desktop', viewport: '1600-2400', surface: 'thread', action: 'open', n: 2 },
    { day: TODAY, device: 'desktop', viewport: '3200+', surface: 'voice-room', action: 'watch', n: 90 },
    { day: TODAY, device: 'desktop', viewport: '1600-2400', surface: 'workspace', action: 'open-auto', n: 1 },
  ])
  // A row is exactly its six fields, each from a fixed list.
  for (const r of days) {
    expect(Object.keys(r).sort()).toEqual(['action', 'day', 'device', 'n', 'surface', 'viewport'])
    expect(allowed(r.surface, r.action, [COUNTED])).toBe(true)
    expect(VIEWPORTS).toContain(r.viewport)
    expect(DEVICES).toContain(r.device)
  }
  // Nothing of the rest reached the file in any form.
  const kept = bytes()
  for (const never of [secret, '1234567890123456789', 'xxxxxxxx', '1930000000000', '12:07']) expect(kept.includes(never), never).toBe(false)

  // A post that is not {device, rows} is refused whole.
  expect((await post(owner, { device: secret, rows: [row('thread', 'open')] })).status).toBe(400)
  expect((await post(owner, { device: 'desktop', rows: { 0: row('thread', 'open') } })).status).toBe(400)
  expect((await post(owner, [row('thread', 'open')])).status).toBe(400)
  expect(await stored()).toHaveLength(7)
})

test('the allow-list is one fixed list of plain names', () => {
  for (const [surface, actions] of Object.entries(ALLOWED)) {
    expect(surface).toMatch(/^[a-z-]+$/)
    for (const action of actions) expect(action).toMatch(/^[a-z-]+$/)
  }
  expect(allowed('thread', 'open')).toBe(true)
  expect(allowed('thread', 'watch')).toBe(true)
  expect(allowed('workspace', 'watch')).toBe(false)
  expect(allowed('thread', 'toString')).toBe(false)
  expect(allowed('toString', 'open')).toBe(false)
  expect(allowed(['thread'], 'open')).toBe(false)
  // An extension's surface is allowed with its own actions, and only where it is given.
  expect([allowed('garden-beds', 'act', [COUNTED]), allowed('garden-beds', 'open', [COUNTED]), allowed('garden-beds', 'act'), allowed('toString', 'act', [COUNTED])]).toEqual([true, false, false, false])
  expect([0, 767, 768, 1099, 1100, 1599, 1600, 2399, 2400, 3199, 3200, 5120].map((w) => viewportBucket(w, w <= 767))).toEqual(['phone', 'phone', '<1100', '<1100', '1100-1600', '1100-1600', '1600-2400', '1600-2400', '2400-3200', '2400-3200', '3200+', '3200+'])
})

test('only the hub owner writes or reads; anyone else is told there is nothing here', async () => {
  const before = await stored()
  for (const [method, pathname, json] of [
    ['GET', '/client/x/usage/state', undefined],
    ['PUT', '/client/x/usage/state', { on: false }],
    ['POST', '/client/x/usage/counts', { device: 'phone', rows: [row('thread', 'open')] }],
    ['DELETE', '/client/x/usage/counts', undefined],
    ['GET', '/client/x/usage/report?days=7', undefined],
  ] as const) {
    expect((await friend.fetch(pathname, { method, json })).status, `${method} ${pathname}`).toBe(404)
    // No device session at all.
    expect((await new TestDevice(t.hub).fetch(pathname, { method, json })).status, `${method} ${pathname}`).toBe(401)
  }
  // The owner's session through another person's identity, and a write from another site.
  expect((await new TestDevice(t.hub, { 'tailscale-user-login': 'mallory@example.com' }).fetch('/client/x/usage/report?days=7', { headers: { cookie: owner.cookie! } })).status).toBe(403)
  expect((await owner.fetch('/client/x/usage/counts', { method: 'POST', json: { device: 'phone', rows: [row('inbox', 'open')] }, headers: { origin: 'https://evil.example' } })).status).toBe(403)
  expect((await post(owner, { device: 'phone', rows: [row('thread', 'open')] })).status).toBe(200)
  const after = await stored()
  // His own post landed; nothing else changed, and counting is still on.
  expect(after).toHaveLength(before.length + 1)
  expect(after.some((r) => r.surface === 'inbox')).toBe(false)
  expect((await owner.json<UsageState>('/client/x/usage/state')).on).toBe(true)
  expect((await owner.fetch('/client/x/usage/other')).status).toBe(404)
})

test('the report sums the days: opens, minutes in front and watched, widths and the top actions', async () => {
  const report = await owner.json<UsageReport>('/client/x/usage/report?days=7')
  expect(report).toMatchObject({ on: true, since: TODAY, days: 7, counted: 1 })
  // Most time first, in front and watched together; the two are kept apart.
  expect(report.surfaces).toEqual([
    { surface: 'channel', opens: 0, dwell: MAX_COUNT, watch: 0 },
    { surface: 'voice-room', opens: 0, dwell: 0, watch: 90 },
    { surface: 'thread', opens: 3, dwell: 30, watch: 0 },
    { surface: 'settings-appearance', opens: 1, dwell: 0, watch: 0 },
    { surface: 'workspace', opens: 1, dwell: 0, watch: 0 },
  ])
  expect(report.viewports).toEqual([{ viewport: 'phone', dwell: MAX_COUNT, watch: 0 }, { viewport: '3200+', dwell: 0, watch: 90 }, { viewport: '1600-2400', dwell: 30, watch: 0 }])
  expect(report.devices).toEqual([{ device: 'desktop', dwell: MAX_COUNT + 30, watch: 90 }])
  expect(report.total).toEqual({ opens: 5, dwell: MAX_COUNT + 30, watch: 90, rows: 8 })
  expect(report.actions.slice(0, 2)).toEqual([{ surface: 'garden-beds', action: 'act', n: 5 }, { surface: 'thread', action: 'open', n: 3 }])
  expect(report.actions.some((a) => a.action === 'dwell' || a.action === 'watch')).toBe(false)
  // Any other range is the shortest one.
  expect((await owner.json<UsageReport>('/client/x/usage/report?days=9999')).days).toBe(7)
  // The day counting started, and no time of day.
  expect(startedText(report.since!)).toBe('Counting started on 10 Mar 2031.')
  expect(surfaceName('panel-pins')).toBe('Panel: pins')
  expect([surfaceName('garden-beds', [COUNTED]), surfaceName('garden-beds'), surfaceName('chat'), actionName('act')]).toEqual(['Garden: beds', 'Garden beds', 'Chat', 'used'])
})

test('the toggle on the page stops writes and tells his other devices', async () => {
  const socket = (device: TestDevice, login: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': login } })
    const got: Array<{ t: string; d: unknown }> = []
    ws.on('message', (raw) => got.push(JSON.parse(String(raw))))
    return { ws, got, open: new Promise((r) => ws.once('open', r)) }
  }
  const mine = socket(owner, LOGIN)
  const theirs = socket(friend, 'mallory@example.com')
  await Promise.all([mine.open, theirs.open])
  const off = await owner.json<UsageState>('/client/x/usage/state', { method: 'PUT', json: { on: false } })
  expect(off).toEqual({ on: false, since: TODAY })
  expect((await waitFor(() => mine.got.find((e) => e.t === 'USAGE_STATE'))).d).toEqual(off)
  await new Promise((r) => setTimeout(r, 200))
  expect(theirs.got.some((e) => e.t === 'USAGE_STATE')).toBe(false)
  mine.ws.close()
  theirs.ws.close()
  const before = await stored()
  const refused = await post(owner, { device: 'desktop', rows: [row('channel', 'open')] })
  expect(refused.status).toBe(403)
  expect(await stored()).toEqual(before)
  expect((await owner.json<UsageReport>('/client/x/usage/report?days=7')).on).toBe(false)
  expect((await owner.fetch('/client/x/usage/state', { method: 'PUT', json: { on: 'yes' } })).status).toBe(400)
  expect((await owner.json<UsageState>('/client/x/usage/state', { method: 'PUT', json: { on: true } })).on).toBe(true)
  expect((await post(owner, { device: 'desktop', rows: [row('channel', 'open')] })).status).toBe(200)
  // The choice is kept on the hub, across a restart.
  await owner.json('/client/x/usage/state', { method: 'PUT', json: { on: false } })
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: `${t.paths.root}/web`, extensions })
  await t.hub.start()
  owner = Object.assign(new TestDevice(t.hub), { cookie: owner.cookie })
  expect((await owner.json<UsageState>('/client/x/usage/state')).on).toBe(false)
  expect((await post(owner, { device: 'desktop', rows: [row('channel', 'open')] })).status).toBe(403)
  await owner.json('/client/x/usage/state', { method: 'PUT', json: { on: true } })
})

test('a hub as it ships has the page, counts nothing until its owner switches it on, and has no file until then', async () => {
  const other = await startTestHub()
  try {
    expect(other.hub.extensions.map((e) => e.id)).toContain('usage')
    const device = new TestDevice(other.hub)
    await device.pair(await other.hub.store.createPairing('desk'))
    const files = () => fs.readdirSync(other.paths.root).filter((f) => f.startsWith('usage'))
    // Whatever is asked of it, there is still no file.
    expect(await device.json<UsageState>('/client/x/usage/state')).toEqual({ on: false, since: null })
    expect((await post(device, { device: 'desktop', rows: [row('channel', 'open')] })).status).toBe(403)
    expect(await device.json<UsageReport>('/client/x/usage/report?days=14')).toMatchObject({ on: false, since: null, days: 14, surfaces: [], total: { opens: 0, dwell: 0, watch: 0, rows: 0 } })
    expect((await device.fetch('/client/x/usage/counts', { method: 'DELETE' })).status).toBe(204)
    expect(await device.json<UsageState>('/client/x/usage/state', { method: 'PUT', json: { on: false } })).toEqual({ on: false, since: null })
    expect(files()).toEqual([])
    // The one switch.
    expect(await device.json<UsageState>('/client/x/usage/state', { method: 'PUT', json: { on: true } })).toEqual({ on: true, since: dayKey(Date.now()) })
    expect((await post(device, { device: 'desktop', rows: [row('channel', 'open', 3)] })).status).toBe(200)
    // Off again: what was counted can still be read and cleared, and nothing is added.
    await device.json('/client/x/usage/state', { method: 'PUT', json: { on: false } })
    expect((await post(device, { device: 'desktop', rows: [row('channel', 'open')] })).status).toBe(403)
    expect((await device.json<UsageReport>('/client/x/usage/report?days=7')).surfaces).toEqual([{ surface: 'channel', opens: 3, dwell: 0, watch: 0 }])
    expect((await device.fetch('/client/x/usage/counts', { method: 'DELETE' })).status).toBe(204)
    expect(await stored(fileOf(other.hub))).toEqual([])
    expect((await device.json<UsageState>('/client/x/usage/state')).on).toBe(false)
  } finally {
    await other.cleanup()
  }
})

test('a post is filed under the hub\'s day as it arrives, and days are kept a year', async () => {
  await owner.fetch('/client/x/usage/counts', { method: 'DELETE' })
  const first = clock
  // However many posts a day brings, and whenever in the day, they add up to one row each.
  await post(owner, { device: 'phone', rows: [row('thread', 'dwell', 30, 'phone'), row('thread', 'open', 1, 'phone')] })
  await post(owner, { device: 'phone', rows: [row('thread', 'dwell', 30, 'phone')] })
  clock += 5 * 3_600_000
  await post(owner, { device: 'phone', rows: [row('thread', 'dwell', 30, 'phone')] })
  expect(await stored()).toEqual([
    { day: dayKey(first), device: 'phone', viewport: 'phone', surface: 'thread', action: 'dwell', n: 90 },
    { day: dayKey(first), device: 'phone', viewport: 'phone', surface: 'thread', action: 'open', n: 1 },
  ])
  // Nothing in the file tells one of those posts from another.
  expect(bytes()).not.toMatch(/19\d{11}/)

  // 29 days on it is another day's row, and the week's report no longer reaches the first.
  clock = first + 29 * DAY
  await post(owner, { device: 'desktop', rows: [row('channel', 'open')] })
  expect((await owner.json<UsageReport>('/client/x/usage/report?days=7')).surfaces).toEqual([{ surface: 'channel', opens: 1, dwell: 0, watch: 0 }])
  const month = await owner.json<UsageReport>('/client/x/usage/report?days=30')
  expect(month.surfaces).toEqual([{ surface: 'thread', opens: 1, dwell: 90, watch: 0 }, { surface: 'channel', opens: 1, dwell: 0, watch: 0 }])
  expect(month.counted).toBe(30)

  // A year on, the first day is still there on its last day and gone the day after.
  clock = first + 365 * DAY
  expect(dayBefore(clock, 365)).toBe(dayKey(first))
  await post(owner, { device: 'desktop', rows: [row('inbox', 'open')] })
  expect((await stored()).map((r) => [r.day, r.surface, r.n])).toEqual([[dayKey(first), 'thread', 90], [dayKey(first), 'thread', 1], [dayKey(first + 29 * DAY), 'channel', 1], [dayKey(clock), 'inbox', 1]])
  clock = first + 366 * DAY
  // Reading prunes as well: nothing has to be written for old days to go.
  await owner.json('/client/x/usage/report?days=7')
  expect((await stored()).map((r) => r.surface)).toEqual(['channel', 'inbox'])
})

test('Clear usage data empties the days, and counting starts again from that day', async () => {
  await post(owner, { device: 'desktop', rows: [row('channel', 'open'), row('channel', 'dwell', 30)] })
  expect((await stored()).length).toBeGreaterThan(0)
  expect((await owner.fetch('/client/x/usage/counts', { method: 'DELETE' })).status).toBe(204)
  expect(await stored()).toEqual([])
  const report = await owner.json<UsageReport>('/client/x/usage/report?days=30')
  expect(report).toMatchObject({ on: true, since: dayKey(clock), counted: 1, surfaces: [], viewports: [], actions: [], total: { opens: 0, dwell: 0, watch: 0, rows: 0 } })
  // And it counts again.
  expect((await post(owner, { device: 'desktop', rows: [row('channel', 'open')] })).status).toBe(200)
  expect(await stored()).toHaveLength(1)
})

test('a file from before only days were kept loses its minute rows on first use, and one from before the switch was asked for stays on', async () => {
  const old = await startTestHub({ extensions: [usage({ now: () => START })] })
  try {
    const at = fileOf(old.hub)
    const db = new SqliteDb(at)
    await db.execute('CREATE TABLE usage_minutes (at INTEGER NOT NULL, device TEXT NOT NULL, viewport TEXT NOT NULL, surface TEXT NOT NULL, action TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (at, device, viewport, surface, action)) WITHOUT ROWID')
    await db.execute("INSERT INTO usage_minutes VALUES (1930000020000, 'desktop', '3200+', 'thread', 'a-minute-of-his-day', 30)")
    await db.execute('CREATE TABLE usage_days (day TEXT NOT NULL, device TEXT NOT NULL, viewport TEXT NOT NULL, surface TEXT NOT NULL, action TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, device, viewport, surface, action)) WITHOUT ROWID')
    await db.execute("INSERT INTO usage_days VALUES ('2031-03-09', 'desktop', '3200+', 'thread', 'dwell', 30)")
    await db.execute('CREATE TABLE usage_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID')
    await db.execute({ sql: "INSERT INTO usage_meta VALUES ('since', ?)", args: [String(START - DAY)] })
    db.close()
    expect(bytes(at)).toContain('a-minute-of-his-day')
    const device = new TestDevice(old.hub)
    await device.pair(await old.hub.store.createPairing('desk'))
    // Its start is now a day, its daily totals are kept, and the minutes are gone.
    expect(await device.json<UsageState>('/client/x/usage/state')).toEqual({ on: true, since: dayKey(START - DAY) })
    expect((await device.json<UsageReport>('/client/x/usage/report?days=7')).surfaces).toEqual([{ surface: 'thread', opens: 0, dwell: 30, watch: 0 }])
    // Not only out of the tables: out of the file.
    expect(bytes(at)).not.toContain('a-minute-of-his-day')
    const now = new SqliteDb(at)
    try {
      expect((await now.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).rows.map((r) => r['name'])).toEqual(['usage_days', 'usage_meta'])
      expect((await now.execute('SELECT value FROM usage_meta ORDER BY key')).rows.map((r) => r['value'])).toEqual(['1', dayKey(START - DAY)])
    } finally {
      now.close()
    }
  } finally {
    await old.cleanup()
  }
})

test('a file made by a hub that stopped before the switch was stored counts nothing, and a stored off stays off', async () => {
  const hub = await startTestHub({ extensions: [usage({ now: () => START })] })
  try {
    const at = fileOf(hub.hub)
    const cut = new UsageStore(at, () => START)
    expect(await cut.since()).toBe(TODAY)
    cut.close()
    const device = new TestDevice(hub.hub)
    await device.pair(await hub.hub.store.createPairing('desk'))
    const state = () => device.json<UsageState>('/client/x/usage/state')
    expect(await state()).toEqual({ on: false, since: TODAY })
    const put = (on: boolean) => device.fetch('/client/x/usage/state', { method: 'PUT', json: { on } })
    expect((await put(true)).status).toBe(200)
    expect((await put(false)).status).toBe(200)
    const again = new UsageStore(at, () => START + DAY)
    expect(await again.on()).toBe(false)
    again.close()
  } finally {
    await hub.cleanup()
  }
})
