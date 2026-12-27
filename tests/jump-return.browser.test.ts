import { afterAll, afterEach, beforeEach, expect, test, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import { api, type HubState, type Message } from '../web/src/api.ts'
import { store, KEEP_AT_BOTTOM } from '../web/src/store.ts'
import { isToolOnly } from '../web/src/steps.ts'
import { openMessages, keptPage, KEEP_MESSAGES } from '../web/src/message-cache.ts'

const trace: Record<string, unknown[]> = {}
let log: unknown[], serial = 0
const chat = '8'
const page = (messages: Message[], hasMore = true) => ({ messages, hasMore })
const gate = () => Promise.withResolvers<Awaited<ReturnType<typeof api.messages>>>()
const row = (n: number, step = false) => ({
  id: String(n), channel_id: chat, author: { id: '1', bot: true }, type: 0,
  timestamp: new Date(1700000000000 + n * 1000).toISOString(), attachments: [], embeds: [],
  content: step ? '-# thinking' : `Ordinary message ${n}`,
} as unknown as Message)
const range = (a: number, b: number, stepsFrom = Infinity) =>
  Array.from({ length: b - a + 1 }, (_, i) => row(a + i, a + i >= stepsFrom && a + i <= b - 2))
const newest = () => range(151, 200, 151)
// For this single-day, single-author fixture only. No DOM or height estimate.
const visible = (list: Message[]) => list.filter((m, i) => !i || !isToolOnly(m) || !isToolOnly(list[i - 1]!)).length
const tick = () => vi.advanceTimersByTimeAsync(1)
// Memory backing for the signed cache's actual save and load routines.
// All writes and owner reopens stay inside this test process.
const disk = new Map<string, any>()
const defer = (fn: () => void) => void Promise.resolve().then(fn)
// A transaction completes once its last request has answered, as IndexedDB does.
const db = {
  addEventListener() {},
  transaction() {
    let open = 0
    const tx: any = {}
    const request = (result: unknown) => {
      const r: any = { result }
      open++
      defer(() => { r.onsuccess?.(); if (!--open) defer(() => { if (!open) tx.oncomplete?.() }) })
      return r
    }
    tx.objectStore = () => ({
      get: (key: string) => request(disk.has(key) ? structuredClone(disk.get(key)) : undefined),
      put: (value: any) => disk.set(value.key, structuredClone(value)), delete: (key: string) => disk.delete(key),
      index: () => ({
        getAll: (owner: string) => request([...disk.values()].filter(x => x.owner === owner).map(x => structuredClone(x))),
        // No quota pressure in these single-page tests.
        openKeyCursor: () => request(null),
      }),
    })
    return tx
  },
}
let owner: string
beforeEach(async ctx => {
  trace[ctx.task.name] = log = []
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('indexedDB', { open() { const r: any = { result: db }; defer(() => r.onsuccess()); return r } })
  vi.stubGlobal('IDBKeyRange', { bound: () => null })
  owner = `synthetic-${++serial}`
  await openMessages(owner)
})
afterEach(async () => {
  await vi.advanceTimersByTimeAsync(1600)
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers()
})
afterAll(() => { if (process.env.JUMP_TRACE) writeFileSync(process.env.JUMP_TRACE, JSON.stringify(trace, null, 2), { flag: 'wx' }) })

function setup() {
  const s = new (store.constructor as new () => typeof store)()
  s.data.state = { bot: { id: '1' }, me: { id: '2' }, device: { id: '3' }, guilds: [], channels: [],
    threads: [{ id: chat, parent_id: '5', type: 11, permissions: '68608' }] } as unknown as HubState
  s.setOnline(true)
  vi.spyOn(s, 'loadState').mockResolvedValue(undefined)
  const get = vi.spyOn(api, 'messages').mockRejectedValue(new Error('unexpected read'))
  const forward = vi.spyOn(api, 'messagesAfter').mockRejectedValue(new Error('unexpected forward read'))
  const cursors = () => get.mock.calls.map(([, before]) => before ?? 'latest')
  let close = s.show(chat)
  const entry = () => s.data.messages[chat]!
  const snap = (at: string) => {
    const e = entry(), cache = keptPage(chat)
    const brief = (a: Message[]) => [a.length, a[0]?.id, a.at(-1)?.id, visible(a)]
    log.push({ at, list: brief(e.list), more: e.hasMore, loading: e.loading, stale: e.staleFrom,
      gaps: e.gaps, filling: e.filling, kept: e.kept, cache: cache && brief(cache), cursors: cursors(),
      forward: forward.mock.calls.map(([, after]) => after), privateCount: s.data.privateReplies[chat]?.length ?? 0 })
  }
  const back = async () => { close(); close = s.show(chat); await s.loadMessages(chat, { inPlace: false }); snap('warm return') }
  const reconnect = async () => { s.setOnline(false); s.setOnline(true); await s.resync(true) }
  const cut = () => {
    expect(s.toPresent(chat, entry().list[0]!.id)).toBe(true)
    expect(entry().hasMore).toBe(true)
    expect(entry().gaps).toBeUndefined()
    snap('jump')
  }
  return { s, entry, snap, get, forward, cursors, back, reconnect, cut, close: () => close() }
}

// A real non-overlapping reconnect: the old stretch can include the beginning.
async function gapped(more = false) {
  const x = setup()
  // The signed endpoint treats any full 50-row response as having more.
  x.get.mockResolvedValueOnce(page(range(more ? 51 : 52, 100), more))
  await x.s.loadMessages(chat)
  x.s['newest'].set(chat, '200')
  x.get.mockResolvedValueOnce(page(newest()))
  await x.reconnect()
  expect(x.entry().gaps).toEqual([{ after: '100', before: '151' }])
  expect(x.entry().hasMore).toBe(more)
  expect(visible(x.entry().list)).toBe(more ? 53 : 52)
  x.snap('before')
  return x
}

test('warm return after gap cut has a short tail and a usable exclusive cursor', async () => {
  const x = await gapped()
  x.cut()
  await x.back()
  expect(x.cursors()).toEqual(['latest', 'latest'])
  expect(visible(x.entry().list)).toBe(3)
  expect(x.entry().hasMore).toBe(true)
  x.get.mockResolvedValueOnce(page(range(101, 150)))
  await x.s.loadMessages(chat, { older: true })
  x.snap('explicit refill')
  expect(x.cursors()).toEqual(['latest', 'latest', '151'])
  expect(visible(x.entry().list)).toBe(53)
})

test('a visible start inside the last stretch skips the cut; last close still retains only that stretch', async () => {
  const x = await gapped()
  const before = x.entry()
  expect(x.s.toPresent(chat, '199')).toBe(false)
  expect(x.entry()).toBe(before)
  const other = x.s.show(chat)
  other()
  expect(x.entry()).toBe(before)
  await x.back()
  expect(x.entry().list).toHaveLength(50)
  expect(x.entry().hasMore).toBe(true)
  expect(x.entry().gaps).toBeUndefined()
  expect(visible(x.entry().list)).toBe(3)
})

test.each(['jump', 'bottom trim'])('%s: a long stored tail can be three content rows on warm and cache return', async mode => {
  const x = setup()
  const all = range(1, 450, 251)
  x.s.data.messages[chat] = { list: all, hasMore: false, loading: false }
  x.s['newest'].set(chat, '450')
  expect(visible(all)).toBe(253)
  x.snap('before')
  if (mode === 'jump') x.cut()
  else x.s.trimMessages(chat, KEEP_AT_BOTTOM)
  x.snap('trimmed')
  expect(x.entry().list).toHaveLength(200)
  expect(visible(x.entry().list)).toBe(3)
  await x.back()
  expect(x.entry().list).toHaveLength(100)
  expect(visible(x.entry().list)).toBe(3)
  expect(x.cursors()).toEqual([])
  await vi.advanceTimersByTimeAsync(1600)
  // Twice as many are kept of a chat whose newest fold to less than a screen.
  expect(disk.get(`${owner}:${chat}`).messages).toHaveLength(2 * KEEP_MESSAGES)
  await openMessages('away')
  await openMessages(owner)
  expect(keptPage(chat)).toHaveLength(100)
  expect(visible(keptPage(chat)!)).toBe(3)
  x.close()
  delete x.s.data.messages[chat]
  x.s.show(chat)
  const response = gate()
  x.get.mockReturnValueOnce(response.promise)
  const opening = x.s.loadMessages(chat)
  await tick()
  expect(x.entry().kept).toBe(true)
  x.snap('cache before refresh')
  response.resolve(page(all.slice(-50)))
  await opening
  x.snap('cache after refresh')
  expect(visible(x.entry().list)).toBe(3)
  expect(x.entry().hasMore).toBe(true)
  expect(x.cursors()).toEqual(['latest'])
  for (let top = 351; top >= 251; top -= 50) {
    x.get.mockResolvedValueOnce(page(all.slice(top - 51, top - 1)))
    await x.s.loadMessages(chat, { older: true })
    x.snap('refill before ' + top)
  }
  expect(x.cursors()).toEqual(['latest', '351', '301', '251'])
  expect(visible(x.entry().list)).toBe(53)
})

test.each(['older', 'gap before', 'gap after'])('active %s: cut invalidates rows, caller must retry from the new first id after settlement', async mode => {
  const x = await gapped(true)
  const hold = gate()
  if (mode === 'gap after') x.forward.mockReturnValueOnce(hold.promise)
  else x.get.mockReturnValueOnce(hold.promise)
  const active = mode === 'older' ? x.s.loadMessages(chat, { older: true }) : x.s.fillGap(chat, '100', mode === 'gap before')
  x.cut()
  expect(x.entry().loading).toBe(true)
  const requests = x.cursors()
  await x.s.loadMessages(chat, { older: true })
  expect(x.cursors()).toEqual(requests)
  hold.resolve(page(mode === 'older' ? range(1, 50) : range(101, 150)))
  await active
  x.snap('obsolete response')
  expect(x.entry().list).toEqual(newest())
  expect(x.entry().loading).toBe(false)
  expect(x.entry().filling).toBeUndefined()
  expect(x.entry().hasMore).toBe(true)
  expect(x.cursors()).toEqual(requests)
  x.get.mockResolvedValueOnce(page(range(101, 150)))
  await x.s.loadMessages(chat, { older: true })
  x.snap('explicit refill')
  expect(x.cursors()).toEqual([...requests, '151'])
  expect(visible(x.entry().list)).toBe(53)
})

test.each(['success', 'failure', 'reconnect retry', 'reopen while stale', 'reconnect after failure'])('held newest refresh %s must preserve the post-jump paging boundary on return', async mode => {
  const x = await gapped(false)
  const hold = gate()
  x.get.mockReturnValueOnce(hold.promise)
  // Asked for beside the state and failed, it is asked for once more after it.
  if (mode !== 'success') x.get.mockRejectedValueOnce(new Error('synthetic latest failed again'))
  const disconnected = mode === 'reconnect retry' || mode === 'reopen while stale'
  const active = disconnected ? x.reconnect() : x.s.resync(true)
  await tick()
  expect(x.entry().loading).toBe(true)
  x.cut()
  if (mode === 'success') hold.resolve(page(newest()))
  else hold.reject(new Error('synthetic latest failed'))
  await active
  x.snap('settled newest refresh')
  if (disconnected) expect(x.entry().staleFrom).toBe('200')
  const expected = ['latest', 'latest', 'latest', ...(mode === 'success' ? [] : ['latest'])]
  if (mode === 'reconnect retry' || mode === 'reconnect after failure' || mode === 'reopen while stale') {
    x.get.mockResolvedValueOnce(page(newest()))
    if (mode === 'reconnect retry') await vi.advanceTimersByTimeAsync(2100)
    if (mode === 'reconnect after failure') await x.reconnect()
    expected.push('latest')
    x.snap('before warm return')
  }
  await x.back()
  expect(x.entry().staleFrom).toBeUndefined()
  expect(x.cursors()).toEqual(expected)
  expect(visible(x.entry().list)).toBe(3)
  expect(x.entry().loading).toBe(false)
  x.get.mockResolvedValueOnce(page(range(101, 150)))
  await x.s.loadMessages(chat, { older: true })
  x.snap('explicit refill')
  expect(x.cursors(), 'first eligible refill after a cut').toEqual([...expected, '151'])
  expect(visible(x.entry().list)).toBe(53)
})

test('a genuinely exhausted newest page is terminal after jump and return', async () => {
  const x = await gapped()
  x.cut()
  x.get.mockResolvedValueOnce(page(newest().slice(1), false))
  await x.reconnect()
  await x.back()
  await x.s.loadMessages(chat, { older: true })
  x.snap('terminal page')
  expect(x.entry().hasMore).toBe(false)
  expect(x.entry().list).toHaveLength(49)
  expect(x.cursors()).toEqual(['latest','latest','latest'])
})

test('a queued reconnect after an obsolete gap load refreshes exactly once before refill', async () => {
  const x = await gapped()
  const hold = gate()
  x.get.mockReturnValueOnce(hold.promise)
  const filling = x.s.fillGap(chat, '100', true)
  x.cut()
  await x.reconnect()
  expect(x.cursors()).toEqual(['latest', 'latest', '151'])
  const current = gate()
  x.get.mockReturnValueOnce(current.promise)
  hold.resolve(page(range(101, 150)))
  await filling
  await tick()
  x.snap('queued refresh')
  expect(x.entry().loading).toBe(true)
  expect(x.entry().list).toEqual(newest())
  current.resolve(page(newest()))
  await tick()
  await x.back()
  expect(x.entry().hasMore).toBe(true)
  x.get.mockResolvedValueOnce(page(range(101, 150)))
  await x.s.loadMessages(chat, { older: true })
  x.snap('eligible arrival')
  expect(x.cursors()).toEqual(['latest','latest','151','latest','151'])
  expect(visible(x.entry().list)).toBe(53)
})
