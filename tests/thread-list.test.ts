import { expect, test } from 'vitest'
import type { Channel, SessionSummary } from '../web/src/api.ts'
import { indexThreads, isActiveThread, needyThreads, RECENT_MINUTES } from '../web/src/thread-list.ts'

const hour = 3_600_000
const now = Date.UTC(2025, 5, 1)
const id = (at: number, seq = 0) => (((BigInt(at) - 1420070400000n) << 22n) + BigInt(seq)).toString()
const parent = id(now - 24 * hour)
const make = (at: number, seq = 0, minutes: number | null = 60): Channel => ({ id: id(at, seq), type: 11, parent_id: parent, thread_metadata: { archived: false, ...(minutes && { auto_archive_duration: minutes }) } })
const shown = (threads: Channel[], listed: Set<string>, at = now, lasts: Record<string, string> = {}) => {
  const list = indexThreads(threads, lasts, at, (t) => listed.has(t.id))
  return list.byParent.get(parent)!.filter((t) => list.visible.has(t.id)).map((t) => t.id)
}
const session = (state: SessionSummary['state'], activity?: SessionSummary['activity']): SessionSummary => ({ id: '1', title: '', projectId: null, project: null, machine: null, state, since: '', lastMessageId: null, ...(activity && { activity }) })

test('the threads it is told are active or unread are listed, in their own place, however old', () => {
  const old = make(now - 30 * 24 * hour), newer = make(now - 2 * hour), newest = make(now - 2 * hour, 1)
  const threads = [old, newest, newer]
  expect(shown(threads, new Set())).toEqual([])
  expect(shown(threads, new Set([old.id, newest.id]))).toEqual([newest.id, old.id])
  expect(indexThreads(threads, {}, now, () => false).byParent.get(parent)!.map((t) => t.id)).toEqual([newest.id, newer.id, old.id])
})

test('a thread is listed while its last activity is within its auto-archive window, read and idle too', () => {
  const plain = make(now - 2 * hour, 0, null), old = make(now - 30 * hour, 1, null), short = make(now - 2 * hour, 2)
  expect(RECENT_MINUTES).toBe(1440)
  // A day by default; a thread with its own shorter window leaves after that.
  expect(shown([plain, old, short], new Set())).toEqual([plain.id])
  expect(indexThreads([plain, old, short], {}, now, () => false).nextExpiry).toBe(now + 22 * hour)
  expect(shown([plain, old, short], new Set(), now + 22 * hour)).toEqual([])
  // A message brings a quiet thread back, in its own place.
  expect(shown([plain, old, short], new Set(), now, { [old.id]: id(now - hour) })).toEqual([plain.id, old.id])
  // Reopening counts as activity.
  short.thread_metadata!.archive_timestamp = new Date(now).toISOString()
  expect(shown([plain, short], new Set())).toEqual([short.id, plain.id])
  expect(shown([plain, short], new Set(), now + hour)).toEqual([plain.id])
})

test('an archived thread is never listed under its channel', () => {
  const archived = make(now)
  archived.thread_metadata!.archived = true
  expect(shown([archived], new Set([archived.id]))).toEqual([])
  expect(indexThreads([archived], {}, now, () => true).nextExpiry).toBe(Infinity)
})

test('active is busy or waiting as the row reads it, not the hub guessing busy for an unanswered message', () => {
  expect(isActiveThread(undefined)).toBe(false)
  expect(isActiveThread(session('idle'))).toBe(false)
  expect(isActiveThread(session('done'))).toBe(false)
  expect(isActiveThread(session('failed'))).toBe(false)
  expect(isActiveThread(session('waiting'))).toBe(true)
  expect(isActiveThread(session('busy', { working: true, workers: false, source: 'agent' }))).toBe(true)
  expect(isActiveThread(session('idle', { working: true, workers: false, source: 'agent' }))).toBe(true)
  expect(isActiveThread(session('busy', { working: false, workers: false, source: 'agent' }))).toBe(false)
  expect(isActiveThread(session('busy'))).toBe(false)
})

test('a folded row asks for the threads that wait for him and those that failed, and for no others', () => {
  const sessions = { a: session('waiting'), b: session('busy'), c: session('failed'), d: session('waiting'), e: session('idle') }
  expect(needyThreads(sessions)).toEqual({ waiting: ['a', 'd'], failed: ['c'] })
  expect(needyThreads(sessions)).toBe(needyThreads(sessions))
  expect(needyThreads({ ...sessions, a: session('idle') })).toEqual({ waiting: ['d'], failed: ['c'] })
})
