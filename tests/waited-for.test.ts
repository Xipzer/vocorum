import { expect, test } from 'vitest'
import { onWaitedFor, readsAhead, readsForHim, waitedFor, waits } from '../web/src/waited-for.ts'

test('a chat the app reads by itself is not waited for until it is opened, and each change is told once', async () => {
  const told: boolean[] = [], off = onWaitedFor(() => told.push(waitedFor()))
  const held = () => { let end = () => {}; const work = new Promise<void>((done) => { end = done }); return { work, end: async () => { end(); await work } } }
  const chat = held(), other = held(), words = held()
  readsAhead('1')
  void waits(chat.work, '1')
  expect(waitedFor()).toBe(false)
  // Words on their way, and a chat that is opened, are waited for.
  void waits(words.work)
  expect(waitedFor()).toBe(true)
  void waits(other.work, '2')
  await words.end()
  expect(waitedFor()).toBe(true)
  await other.end()
  expect(waitedFor()).toBe(false)
  // Opened while it is still read: from then on it is.
  readsForHim('1')
  expect(waitedFor()).toBe(true)
  await chat.end()
  expect(waitedFor()).toBe(false)
  expect(told).toEqual([true, false, true, false])
  off()
})
