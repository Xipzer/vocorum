// The Services page says which threads and which agents ran a unit's commands. That comes from the
// messages that name the unit, and those are found as each message is written (by whichever route),
// so a refresh reads only them and never the text of every message.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { generateSnowflake } from 'discord-digital-twin/src'
import { Hub } from '../src/hub.ts'
import { MessageUnits, messageUnitsPage } from '../src/message-units.ts'
import { unitNames, type ServiceSummary } from '../src/services.ts'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, state: string
const MACHINE = 'workstation'
const UNITS = ['fixture-feed.service', 'fixture-quiet.service', 'fixture-run.service', 'fixture-timer.service', 'fixture-timer.timer', 'fixture-web.service']
const unit = (id: string) => ({ Id: id, Description: '', LoadState: 'loaded', ActiveState: 'active', SubState: id.endsWith('.timer') ? 'waiting' : 'running', Result: 'success', MainPID: id.endsWith('.timer') ? 0 : 4100, NRestarts: 0, FragmentPath: path.join(os.homedir(), '.config/systemd/user', id), WorkingDirectory: '', UnitFileState: 'enabled', ActiveEnterTimestamp: '2026-01-01T00:00:00.000Z', InactiveEnterTimestamp: '', ExecMainStartTimestamp: '', Triggers: id.endsWith('.timer') ? id.replace('.timer', '.service') : '' })

const services = () => t.hub.sessions.services
const prisma = () => t.hub.twin.prisma
const chat = async (name: string): Promise<string> => (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name } })).id
const post = async (channel: string, content: string): Promise<string> => (await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content } })).id
// Written straight to the database, as a copy of a server's history is: no event tells the hub.
const copied = (rows: Array<{ id?: string; channel: string; content: string; author?: string }>) => prisma().message.createMany({ data: rows.map((r) => ({ id: r.id ?? generateSnowflake(), channelId: r.channel, authorId: r.author ?? t.config.ownerUserId, content: r.content })) })

// The hub looks again at who named what every five minutes: the next time it does.
// Both clocks: the five minutes are counted on the monotonic one, the stamps on the wall one.
const realNow = Date.now.bind(Date)
const realTick = performance.now.bind(performance)
let ahead = 0
const refresh = async () => {
  ahead += 5 * 60_000 + 1000
  await services().poll()
}

type Named = Record<string, { threads: string[]; agents: string[] }>
// What the page is given: GET /client/services, each unit's threads and agents.
const page = async (): Promise<Named> => Object.fromEntries((await owner.json<{ services: ServiceSummary[] }>('/client/services')).services.map((s) => [s.unit, { threads: s.threads, agents: s.agents }]))

// What the page was given before the index: every message's text read, newest first, a thousand
// at a time (the hub's own loop until this change, kept here to compare with).
async function byReadingEveryMessage(): Promise<Named> {
  const threads = new Map<string, string[]>(), authors = new Map<string, Set<string>>()
  let cursor: string | undefined
  for (let seen = 0; seen < 20_000; ) {
    const rows = await prisma().message.findMany({
      where: { ...(cursor && { id: { lt: cursor } }), OR: [{ content: { contains: 'systemctl --user' } }, { content: { contains: 'systemd-run --user' } }, { content: { contains: 'systemd/user/' } }] },
      select: { id: true, channelId: true, content: true, authorId: true, channel: { select: { guildId: true } } },
      orderBy: { id: 'desc' },
      take: 1000,
    })
    seen += rows.length
    cursor = rows.at(-1)?.id
    for (const row of rows) {
      for (const name of unitNames(row.content)) {
        const list = threads.get(name) ?? []
        if (!list.includes(row.channelId) && list.length < 5) list.push(row.channelId)
        threads.set(name, list)
        const machine = t.hub.sessions.machineOfAuthor(row.authorId, row.channel.guildId)
        authors.set(name, (authors.get(name) ?? new Set<string>()).add(machine ?? ''))
      }
    }
    if (rows.length < 1000) break
  }
  const said = new Map<string, string[]>()
  for (const o of await t.hub.store.serviceOwners()) said.set(o.unit.replace(/\.(service|timer)$/, ''), [...(said.get(o.unit.replace(/\.(service|timer)$/, '')) ?? []), o.agent])
  return Object.fromEntries(UNITS.map((u) => {
    const name = u.replace(/\.(service|timer)$/, '')
    const found = [...(said.get(name) ?? []), ...(authors.get(name) ?? []), ...(threads.get(name) ?? []).map((c) => t.hub.sessions.summaryOf(c)?.machine)]
    return [u, { threads: threads.get(name) ?? [], agents: threads.has(name) || said.has(name) ? [...new Set(found.filter((m): m is string => Boolean(m)))].slice(0, 5) : [] }]
  }))
}

// The page's data after the next refresh, checked against a reading of every message.
async function shown(): Promise<Named> {
  await refresh()
  const now = await page()
  expect(now).toEqual(await byReadingEveryMessage())
  return now
}

// SQLite's LIKE (% any run, _ any one character, ASCII letters in either case), for counting.
const patterns = new Map<string, RegExp>()
function like(pattern: string, escape?: string) {
  const key = `${escape ?? ''}\n${pattern}`
  let made = patterns.get(key)
  if (!made) {
    let source = ''
    for (let i = 0; i < pattern.length; i++) {
      const c = pattern[i]!
      if (escape && c === escape && i + 1 < pattern.length) source += pattern[++i]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      else source += c === '%' ? '[\\s\\S]*' : c === '_' ? '[\\s\\S]' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }
    patterns.set(key, (made = new RegExp(`^${source}$`, 'i')))
  }
  return made
}

// What the database did for the hub while `run` ran: the messages whose text it matched against a
// pattern, and the messages it handed back.
let counting: { matched: Set<string>; returned: number } | null = null
async function reads(run: () => Promise<void>) {
  counting = { matched: new Set(), returned: 0 }
  try {
    await run()
    return counting
  } finally {
    counting = null
  }
}

beforeAll(async () => {
  state = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'services-origins-')), 'systemctl.json')
  fs.writeFileSync(state, JSON.stringify({ units: UNITS.map(unit) }))
  vi.stubEnv('FAKE_SYSTEMCTL_STATE', state)
  vi.stubEnv('VOCORUM_SYSTEMCTL', path.resolve(import.meta.dirname, 'fake-systemctl.mjs'))
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-kimaki-fixture'))
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead)
  vi.spyOn(performance, 'now').mockImplementation(() => realTick() + ahead)

  // The twin's connection, to count on: found by a statement only this test prepares.
  let twin: DatabaseSync | undefined
  const prepare = DatabaseSync.prototype.prepare
  const found = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, ...args: Parameters<DatabaseSync['prepare']>) {
    if (String(args[0]).includes('services_origins_probe')) twin = this
    return prepare.apply(this, args)
  })
  t = await startTestHub({ extensions: [] })
  await prisma().$queryRawUnsafe('SELECT 1 AS services_origins_probe')
  found.mockRestore()
  const matches = (pattern: unknown, text: unknown, escape?: unknown) => {
    if (typeof pattern !== 'string' || text === null || text === undefined) return null
    if (counting && typeof text === 'string') counting.matched.add(text)
    return like(pattern, typeof escape === 'string' ? escape : undefined).test(String(text)) ? 1 : 0
  }
  twin!.function('like', (pattern: unknown, text: unknown) => matches(pattern, text))
  twin!.function('like', (pattern: unknown, text: unknown, escape: unknown) => matches(pattern, text, escape))
  const all = StatementSync.prototype.all
  vi.spyOn(StatementSync.prototype, 'all').mockImplementation(function (this: StatementSync, ...args: Parameters<StatementSync['all']>) {
    const rows = all.apply(this, args)
    if (counting && /\bMessage\b/.test(this.sourceSQL) && !/^\s*(EXPLAIN|PRAGMA)/i.test(this.sourceSQL)) counting.returned += rows.length
    return rows
  })

  owner = await pairedDevice(t.hub)
  // One machine's agent: what the hub's bot posts in the hub's own server is that machine's.
  await t.hub.store.addBot(MACHINE)
  await t.hub.reload()
  expect(await services().available).toBe(true)
  await waitFor(() => services().list().length === UNITS.length)
})

afterAll(async () => {
  await t?.cleanup()
  vi.restoreAllMocks()
  if (state) fs.rmSync(path.dirname(state), { recursive: true, force: true })
})

test('the page names the same threads and agents, in the same order, whichever way a message was written, edited or deleted', async () => {
  const [a, b, c] = [await chat('origins-a'), await chat('origins-b'), await chat('origins-c')]
  expect(Object.keys(await shown())).toEqual(UNITS)

  // Sent from the app.
  const first = await post(a, 'npx tsc && systemctl --user restart fixture-web && systemctl --user is-active fixture-web')
  const second = await post(b, 'systemctl --user enable --now fixture-web.service fixture-timer.timer')
  let now = await shown()
  expect(now['fixture-web.service']!.threads).toEqual([b, a])
  expect(now['fixture-timer.timer']!.threads).toEqual([b])
  expect(now['fixture-timer.service']!.threads).toEqual([b])
  expect(now['fixture-feed.service']!.threads).toEqual([])

  // Edited in the app: one unit less, another more.
  await owner.json(`/client/channels/${b}/messages/${second}`, { method: 'PATCH', json: { content: 'systemd-run --user --unit=fixture-run --on-active=30s node sync.js' } })
  now = await shown()
  expect(now['fixture-web.service']!.threads).toEqual([a])
  expect(now['fixture-timer.timer']!.threads).toEqual([])
  expect(now['fixture-run.service']!.threads).toEqual([b])

  // Deleted in the app.
  expect((await owner.fetch(`/client/channels/${a}/messages/${first}`, { method: 'DELETE' })).status).toBe(204)
  now = await shown()
  expect(now['fixture-web.service']!.threads).toEqual([])

  // Words that are near a command and name no unit: nothing.
  await post(c, 'systemctl --user status fixture-quiet, then SYSTEMCTL --USER RESTART fixture-quiet')
  expect((await shown())['fixture-quiet.service']).toEqual({ threads: [], agents: [] })

  // A copy of history, written to the database with no event: seven threads name one unit, of
  // which the page keeps five, newest first by id as text (so an 18 digit id is ahead of the 19 digit ones).
  const rooms = await Promise.all(Array.from({ length: 7 }, (_, i) => chat(`origins-copy-${i}`)))
  const base = BigInt(generateSnowflake())
  await copied([
    ...rooms.map((channel, i) => ({ id: String(base + BigInt(i + 1)), channel, content: `cat > ~/.config/systemd/user/fixture-feed.service <<EOF # ${i}`, author: i === 3 ? t.config.botUserId : undefined })),
    { id: String(base + 20n), channel: rooms[1]!, content: 'again: systemctl --user reload-or-restart fixture-feed' },
    { id: '999999999999999999', channel: c, content: 'long ago: systemctl --user start fixture-feed fixture-web' },
  ])
  now = await shown()
  expect(now['fixture-feed.service']!.threads).toEqual([c, rooms[1], rooms[6], rooms[5], rooms[4]])
  expect(now['fixture-feed.service']!.agents).toEqual([MACHINE])
  expect(now['fixture-web.service']!.threads).toEqual([c])

  // An agent says it set a unit up: named before the machines found in the messages.
  await t.hub.store.addServiceOwner('fixture-feed.service', 'voice', MACHINE)
  expect((await shown())['fixture-feed.service']!.agents).toEqual(['voice', MACHINE])

  // Changed in the database with no event: the text, and something that is not the text.
  await prisma().message.update({ where: { id: String(base + 20n) }, data: { content: 'again: systemctl --user restart fixture-web' } })
  await prisma().message.update({ where: { id: String(base + 7n) }, data: { pinned: true } })
  now = await shown()
  expect(now['fixture-feed.service']!.threads).toEqual([c, rooms[6], rooms[5], rooms[4], rooms[3]])
  expect(now['fixture-web.service']!.threads).toEqual([c, rooms[1]])

  // Deleted in the database with no event, and a whole thread deleted with its messages.
  await prisma().message.delete({ where: { id: '999999999999999999' } })
  expect((await owner.fetch(`/client/channels/${rooms[6]}`, { method: 'DELETE' })).ok).toBe(true)
  await waitFor(async () => (await prisma().message.count({ where: { channelId: rooms[6] } })) === 0)
  now = await shown()
  expect(now['fixture-feed.service']!.threads).toEqual([rooms[5], rooms[4], rooms[3], rooms[2], rooms[1]])
  expect(now['fixture-web.service']!.threads).toEqual([rooms[1]])
  expect(now['fixture-run.service']!.threads).toEqual([b])
})

test('a refresh reads the messages that name a unit, not the text of every message', async () => {
  const room = await chat('origins-many')
  const base = BigInt(generateSnowflake())
  const QUIET = 20_000, NAMING = 30
  for (let from = 0; from < QUIET; from += 5000) await copied(Array.from({ length: 5000 }, (_, i) => ({ id: String(base + BigInt(from + i + 1)), channel: room, content: `note ${from + i}` })))
  await copied(Array.from({ length: NAMING }, (_, i) => ({ id: String(base + BigInt(QUIET + i + 1)), channel: room, content: `run ${i}: systemctl --user restart fixture-quiet` })))
  const naming = await prisma().message.count({ where: { OR: [{ content: { contains: 'systemctl --user' } }, { content: { contains: 'systemd-run --user' } }, { content: { contains: 'systemd/user/' } }] } })
  // Nothing else is at work in the hub while the refresh is counted.
  await t.hub.search.flush()
  await new Promise((resolve) => setTimeout(resolve, 300))

  const read = await reads(refresh)
  expect((await page())['fixture-quiet.service']!.threads).toEqual([room])
  expect(read.matched.size).toBeLessThanOrEqual(naming)
  expect(read.returned).toBeLessThanOrEqual(naming)
  expect(await page()).toEqual(await byReadingEveryMessage())
}, 120_000)

test('the index is asked by message id, in order, with nothing sorted or walked', async () => {
  expect(services().named.ready).toBe(true)
  for (const after of [false, true]) {
    const plan = (await prisma().$queryRawUnsafe<Array<{ detail: string }>>(`EXPLAIN QUERY PLAN ${messageUnitsPage(true, after)}`, ...(after ? ['9'] : []), 1000)).map((row) => row.detail)
    expect(plan[0]).toMatch(after ? /^SEARCH u USING PRIMARY KEY \(message_id<\?\)$/ : /^SCAN u$/)
    expect(plan[1]).toMatch(/^SEARCH m USING INDEX sqlite_autoindex_Message_1 \(id=\?\)$/)
    expect(plan.join('; ')).not.toMatch(/SCAN m|TEMP B-TREE/)
  }
})

test('messages from before the index are added in steps that continue after a restart; the page is right meanwhile', async () => {
  const sql = <T = Record<string, unknown>>(query: string, ...args: unknown[]) => prisma().$queryRawUnsafe<T[]>(query, ...args)
  const indexed = async () => (await sql<{ message_id: string }>('SELECT message_id FROM hub_message_units ORDER BY 1')).map((row) => row.message_id)
  const naming = async () => (await sql<{ id: string }>(`SELECT "id" FROM "Message" WHERE "content" LIKE '%systemctl --user%' OR "content" LIKE '%systemd-run --user%' OR "content" LIKE '%systemd/user/%' ORDER BY 1`)).map((row) => row.id)
  const reached = async () => (await sql<{ value: string }>("SELECT value FROM hub_message_units_state WHERE key = 'filled'"))[0]?.value
  const room = await chat('origins-earlier')
  expect(await indexed()).toEqual(await naming())
  expect((await indexed()).length).toBeGreaterThan(30)

  // A database from before the index: no table, no triggers.
  const restart = async () => {
    const cookie = owner.cookie
    await t.hub.search.flush()
    await t.hub.stop()
    t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, extensions: [] })
    await t.hub.start()
    owner = new TestDevice(t.hub)
    owner.cookie = cookie
    expect(await services().available).toBe(true)
  }
  for (const name of ['insert', 'update', 'delete']) await prisma().$executeRawUnsafe(`DROP TRIGGER hub_message_units_${name}`)
  await prisma().$executeRawUnsafe('DROP TABLE hub_message_units')
  await prisma().$executeRawUnsafe('DROP TABLE hub_message_units_state')
  const fill = vi.spyOn(MessageUnits.prototype, 'fill').mockResolvedValue()
  try {
    await restart()
    // Written while there is no index at all.
    const early = await post(room, 'systemctl --user restart fixture-run')
    expect(services().named.ready).toBe(false)
    // Not filled: the page is made by reading the messages, as before the index.
    expect((await shown())['fixture-run.service']!.threads).toEqual([room, expect.any(String)])
    expect(await services().named.fillStep(5000)).toBe(false)
    expect(await services().named.fillStep(5000)).toBe(false)
    const at = await reached()
    expect(at).toMatch(/^\d+$/)
    // Written, edited and deleted while the fill is under way: all right at the end.
    const late = await post(room, 'systemctl --user restart fixture-web')
    expect(await indexed()).toContain(late)
    await owner.json(`/client/channels/${room}/messages/${early}`, { method: 'PATCH', json: { content: 'nothing to see' } })
    const gone = (await naming())[0]!
    await prisma().message.delete({ where: { id: gone } })
    await restart()
    expect(services().named.ready).toBe(false)
    expect(await reached()).toBe(at)
    await shown()
    let steps = 0
    while (!(await services().named.fillStep(5000))) steps++
    expect(steps).toBeGreaterThan(2)
    expect(services().named.ready).toBe(true)
    expect(await indexed()).toEqual(await naming())
    expect(await indexed()).not.toContain(early)
    expect(await indexed()).not.toContain(gone)
    expect((await shown())['fixture-web.service']!.threads[0]).toBe(room)
    // Run again from nothing over a full index: nothing is added twice, nothing is lost.
    await prisma().$executeRawUnsafe('DELETE FROM hub_message_units_state')
    await restart()
    while (!(await services().named.fillStep(5000))) steps++
    expect(await indexed()).toEqual(await naming())
    await shown()
  } finally {
    fill.mockRestore()
  }
}, 120_000)
