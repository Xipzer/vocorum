// The way between hubs: one small program each, locked in, speaks with every friend over a relay that sees sealed text.
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import { afterAll, afterEach, expect, test } from 'vitest'
import { Road, type Answer, type RoadOptions } from '../src/road.ts'
import { waitFor } from './helpers.ts'
import { fakeRelay } from './pass-kit.ts'
import { roadFolders } from './road-kit.ts'

const folders = roadFolders(), roads: Road[] = []
let relay = await fakeRelay()
afterEach(async () => { await Promise.all(roads.splice(0).map((r) => r.stop())) })
afterAll(async () => { await relay.stop(); folders.clean() })

type Hub = Road & { seen: { by: string; q: Record<string, unknown> }[]; told: string[]; friends: Set<string> }
/** A hub whose link has the secret `once`; `say` answers what a friend asks. */
async function hub({ say = async (_: Record<string, unknown>) => ({ ok: true }) as Answer, ...o }: Partial<RoadOptions> & { say?: (q: Record<string, unknown>, by: string) => Promise<Answer> } = {}): Promise<Hub> {
  let secret: string | null = 'once'
  const seen: Hub['seen'] = [], told: string[] = [], friends = new Set<string>(), states: string[] = []
  const r = new Road({
    dir: folders.dir, keep: folders.keep, relay: relay.url, key: crypto.randomBytes(32), state: (s) => states.push(s), line: (to, open) => told.push(`${open ? '+' : '-'}${to.slice(0, 6)}`),
    heard: async (by, q) => {
      seen.push({ by, q })
      if (q['op'] !== 'open') return friends.has(by) ? say(q, by) : { ok: false }
      if (!friends.has(by) && q['secret'] === secret) { secret = null; friends.add(by) }
      return { ok: friends.has(by), name: 'Sam' }
    }, ...o,
  })
  roads.push(r)
  r.start()
  await waitFor(() => states.includes('online') && r.id, { timeout: 20_000 })
  return Object.assign(r, { seen, told, friends })
}
const FIRST = { secret: 'once', name: 'Robin' }

test('a link opens it once, then both ask on the one line, and the relay reads nothing', { timeout: 60_000 }, async () => {
  const sam = await hub({ say: async (q) => ({ ok: true, back: q['words'] }) }), robin = await hub({ say: async (q) => ({ ok: true, home: q['words'] }) })
  expect(await robin.ask(sam.id!, null, FIRST)).toEqual({ ok: true, name: 'Sam' })
  robin.friends.add(sam.id!)
  expect(sam.seen).toEqual([{ by: robin.id, q: { op: 'open', secret: 'once', name: 'Robin' } }])
  expect(await robin.ask(sam.id!, { op: 'take', words: 'the bench is green' })).toEqual({ ok: true, back: 'the bench is green' })
  // Sam never dialled, and asks as well.
  expect(await sam.ask(robin.id!, { op: 'take', words: 'which bench' })).toEqual({ ok: true, home: 'which bench' })
  expect(relay.here()).toHaveLength(2)
  expect(relay.carried()).not.toMatch(/bench|once|Robin/)
  // Used: the same words open nothing for another one.
  const max = await hub()
  expect(await max.ask(sam.id!, { op: 'take' }, FIRST)).toEqual({ ok: false, why: 'refused' })
  expect(sam.open).toEqual(new Set([robin.id]))
})

test('many at once and long ones arrive whole; one that is too long is no answer', { timeout: 60_000 }, async () => {
  const long = 'ö'.repeat(300_000), sam = await hub({ say: async (q) => ({ ok: true, text: q['n'] === 'more' ? long + long : `${q['n']}`.repeat(50_000) }) }), robin = await hub()
  await robin.ask(sam.id!, null, FIRST)
  const all = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => robin.ask(sam.id!, { op: 'file', n })))
  expect(all.map((a) => String(a['text']).slice(0, 2))).toEqual(['11', '22', '33', '44', '55', '66'])
  expect(await robin.ask(sam.id!, { op: 'file', n: 'more' })).toEqual({ ok: false, why: 'too long' })
})

test('a hub that begins anew is reached again without a secret, and a line that ends is told on both sides', { timeout: 60_000 }, async () => {
  const key = crypto.randomBytes(32), sam = await hub(), robin = await hub({ key })
  await robin.ask(sam.id!, null, FIRST)
  const was = robin.id!
  await robin.stop()
  // Nobody is there: that is known in seconds, not when the line itself gives up.
  await expect(sam.ask(was, { op: 'take' })).rejects.toThrow('away')
  await waitFor(() => sam.told.length === 2)
  expect(sam.told.map((l) => l[0])).toEqual(['+', '-'])
  const again = await hub({ key })
  expect(await again.ask(sam.id!, { op: 'take' })).toMatchObject({ ok: true })
  again.drop(sam.id!)
  await waitFor(() => sam.open.size === 0 && again.open.size === 0)
})

test('an answer that is given up is an error over there, never the part that had come', { timeout: 90_000 }, async () => {
  // Its answer is longer than the other side's windows and is not fetched: the door gives it up and the line stays usable.
  const sam = await hub({ say: async () => ({ ok: true, text: 'x'.repeat(300_000) }) }), robin = await hub()
  await robin.ask(sam.id!, null, FIRST)
  const many = await Promise.allSettled(Array.from({ length: 8 }, () => robin.ask(sam.id!, { op: 'file' })))
  for (const m of many) if (m.status === 'fulfilled') expect(String(m.value['text'])).toHaveLength(300_000)
  expect(await robin.ask(sam.id!, { op: 'file' })).toMatchObject({ ok: true })
})

test('two that dial each other at once have two lines, and none is left once one of them ends it', { timeout: 60_000 }, async () => {
  const sam = await hub(), robin = await hub()
  sam.friends.add(robin.id!); robin.friends.add(sam.id!)
  await Promise.all([sam.ask(robin.id!, null), robin.ask(sam.id!, null)])
  await waitFor(() => sam.told.length + robin.told.length === 4)
  sam.drop(robin.id!); sam.friends.clear()
  await waitFor(() => robin.open.size === 0)
  expect(await robin.ask(sam.id!, { op: 'take' })).toEqual({ ok: false, why: 'refused' })
  expect(sam.seen.at(-1)!.q['op']).toBe('open')
})

test.skipIf(process.platform === 'win32')('stopped and started again while its program is on its way: one runs, and none after it is stopped', { timeout: 60_000 }, async () => {
  const own = roadFolders(), run = () => execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).split('\n').filter((line) => line.includes(own.dir)).length
  let ups = 0
  const r = new Road({ dir: own.dir, keep: own.keep, relay: relay.url, key: crypto.randomBytes(32), heard: async () => ({ ok: false }), state: (s) => { if (s === 'online') ups++ } })
  roads.push(r)
  r.start()
  const stopped = r.stop()
  r.start()
  await stopped
  await waitFor(() => ups === 1 && r.id, { timeout: 20_000 })
  expect(run()).toBeGreaterThan(0)
  await r.stop()
  expect(run()).toBe(0)
  r.start()
  await r.stop()
  expect(run()).toBe(0)
  own.clean()
})

test('an answer whose numbers grow on their way is too long, and the program goes on', { timeout: 60_000 }, async () => {
  // Written by a hand that knows how: 1e20 is four letters there and 21 here.
  const sam = await hub({ say: async (q) => ({ ok: true, n: q['many'] ? Array.from({ length: 60_000 }, () => 1e20) : 1 }) }), robin = await hub()
  await robin.ask(sam.id!, null, FIRST)
  const a = await robin.ask(sam.id!, { op: 'file', many: true })
  expect(a).toEqual({ ok: false, why: 'too long' })
  expect(await robin.ask(sam.id!, { op: 'file' })).toEqual({ ok: true, n: 1 })
})

test('a question longer than any ends the line, and one that is no question only itself', { timeout: 60_000 }, async () => {
  const sam = await hub(), robin = await hub()
  await robin.ask(sam.id!, null, FIRST)
  await expect(robin.ask(sam.id!, { op: 'take', words: 'x'.repeat(70_000) })).rejects.toThrow('away')
  await waitFor(() => robin.open.size === 0)
  expect(await robin.ask(sam.id!, { op: 'take' }, FIRST)).toEqual({ ok: true })
})
