import { expect, test } from 'vitest'
import type { Channel, SessionSummary } from '../web/src/api.ts'
import { indexThreads, isActiveThread } from '../web/src/thread-list.ts'

const hour = 3_600_000
const now = Date.UTC(2025, 5, 1)
const id = (at: number, seq = 0) => (((BigInt(at) - 1420070400000n) << 22n) + BigInt(seq)).toString()
const parent = id(now - 24 * hour)
const make = (at: number, seq = 0): Channel => ({ id: id(at, seq), type: 11, parent_id: parent, thread_metadata: { archived: false, auto_archive_duration: 60 } })
const shown = (threads: Channel[], listed: Set<string>) => {
  const list = indexThreads(threads, (t) => listed.has(t.id))
  return list.byParent.get(parent)!.filter((t) => list.visible.has(t.id)).map((t) => t.id)
}
const session = (state: SessionSummary['state'], activity?: SessionSummary['activity']): SessionSummary => ({ id: '1', title: '', projectId: null, project: null, machine: null, state, since: '', lastMessageId: null, ...(activity && { activity }) })

test('only the threads it is told are active or unread are listed, in their own place, however old', () => {
  const old = make(now - 30 * 24 * hour), newer = make(now - hour), newest = make(now - hour, 1)
  const threads = [old, newest, newer]
  expect(shown(threads, new Set())).toEqual([])
  expect(shown(threads, new Set([old.id, newest.id]))).toEqual([newest.id, old.id])
  expect(indexThreads(threads, () => false).byParent.get(parent)!.map((t) => t.id)).toEqual([newest.id, newer.id, old.id])
})

test('an archived thread is never listed under its channel', () => {
  const archived = make(now)
  archived.thread_metadata!.archived = true
  expect(shown([archived], new Set([archived.id]))).toEqual([])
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
