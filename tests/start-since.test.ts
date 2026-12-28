// What a device keeps for a start without the hub (kept-start.ts) is written whole once, and what changed since beside it.
// The two together must say what a whole one would say.

import { expect, test } from 'vitest'
import { asHeld, sinceThen, withSince, type StartNow } from '../web/src/kept-start.ts'

type Row = { id: string; name: string; archived?: boolean }
const start = (threads: Row[], more: { newest?: Record<string, string>; brief?: string[]; read?: Record<string, string>; rest?: object; channels?: Row[]; users?: Row[] } = {}): StartNow => {
  const newest = more.newest ?? {}, brief = new Set(more.brief)
  return {
    owner: 'hub:him', at: 1, lists: { channels: more.channels ?? [], threads, users: more.users ?? [] }, beside: [newest], brief,
    rest: { read: more.read ?? {}, ...more.rest } as unknown as StartNow['rest'],
    row: (list, row) => (list === 'users' ? row : brief.has(row.id) ? { id: row.id, name: (row as Row).name } : { ...row, last: newest[row.id] }),
  }
}
const LISTS = ['channels', 'threads', 'users'] as const
const whole = (s: StartNow) => ({ rest: s.rest, at: s.at, rows: (list: (typeof LISTS)[number]) => s.lists[list].map((row) => s.row(list, row)) })
const byId = (rows: Array<{ id: string }>) => rows.toSorted((a, b) => a.id.localeCompare(b.id))
/** The one kept whole with what changed since, and what a whole one would say now. */
function both(then: StartNow, now: StartNow) {
  // By the page that kept it, and by a later one, which finds it on the device.
  const since = sinceThen(then, now), found = structuredClone({ rest: then.rest, lists: Object.fromEntries(LISTS.map((list) => [list, whole(then).rows(list)])) }) as unknown as Pick<StartNow, 'rest' | 'lists'>, held = asHeld(now)
  expect(sinceThen({ ...now, rest: held.rest(found.rest), lists: Object.fromEntries(LISTS.map((list) => [list, held.rows(list, [...found.lists[list]])])) as unknown as StartNow['lists'] }, now)).toEqual(since)
  const said = ({ state, at }: ReturnType<typeof withSince>) => ({ ...state, at, ...Object.fromEntries(LISTS.map((list) => [list, byId(state[list] as Array<{ id: string }>)])) })
  return { since, kept: said(withSince(whole(then), whole(then).rows, structuredClone(since))), wanted: said(withSince(whole(now), whole(now).rows)) }
}
const a = { id: 'a', name: 'One' }, b = { id: 'b', name: 'Two' }, c = { id: 'c', name: 'Three' }

test('new, renamed and deleted ones, one closed, a newer message, a read mark set and one taken away', () => {
  const then = start([a, b, c], { newest: { a: '1', b: '1' }, read: { a: '1', b: '1' }, rest: { roles: [1], links: { a: ['b'] } }, channels: [a], users: [a] })
  const now = { ...start([{ ...a, name: 'Other' }, b, { id: 'd', name: 'Four' }], { newest: { a: '1', b: '2', d: '3' }, brief: ['a'], read: { b: '2', d: '3' }, rest: { roles: [1], links: { a: ['b', 'd'] }, order: 1 }, channels: [a, c], users: [a, b] }), at: 2 }
  const { since, kept, wanted } = both(then, now)
  expect(kept).toEqual(wanted)
  expect(kept.threads).toEqual([{ id: 'a', name: 'Other' }, { ...b, last: '2' }, { id: 'd', name: 'Four', last: '3' }])
  expect(kept.read).toEqual({ b: '2', d: '3' })
  expect(kept.at).toBe(2)
  expect(since!.gone.threads).toEqual(['c'])
  expect(Object.keys(since!.rest).sort()).toEqual(['links', 'order'])
})

test('the same said again in new objects, as after every return, is nothing to write', () => {
  const many = Array.from({ length: 5000 }, (_, i) => ({ id: String(i), name: `Thread ${i}` })), of = (rows: Row[]) => start(rows, { newest: Object.fromEntries(rows.map((r) => [r.id, '1'])), read: { 1: '1' }, rest: { roles: [{ id: 'r' }] } })
  const since = sinceThen(of(many), of(structuredClone(many)))!
  expect(since.rows).toEqual({ channels: [], threads: [], users: [] })
  expect([since.gone, since.rest, since.read]).toEqual([{ channels: [], threads: [], users: [] }, {}, {}])
})

test('so much that a whole one is due', () => {
  const many = Array.from({ length: 1000 }, (_, i) => ({ id: String(i), name: `Thread ${i}` }))
  expect(sinceThen(start(many), start(many.slice(0, 600)))).toBeUndefined()
  expect(sinceThen(start(many), start(many, { newest: Object.fromEntries(many.map((r) => [r.id, '1'])) }))).toBeUndefined()
  expect(sinceThen(start(many), start(many, { read: Object.fromEntries(many.map((r) => [r.id, '1'])) }))).toBeUndefined()
  expect(sinceThen(start(many), start(many.slice(0, 900)))).toBeDefined()
})
