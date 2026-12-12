import { expect, test } from 'vitest'
import { latestReceipt, Receipts, type InboxReceipt } from '../web/src/receipts.ts'

const waiting: InboxReceipt = { state: 'committed', revision: 1, machine: 'Laptop', at: 300 }
const accepted: InboxReceipt = { ...waiting, state: 'accepted', at: 100 }
const failed: InboxReceipt = { ...waiting, state: 'failed', at: 400, reason: 'No session' }
const moved: InboxReceipt = { ...waiting, revision: 2, machine: 'Office', at: 10 }
const message = { channel_id: '90', id: '41', author: { id: '18' }, inbox: waiting }

test('the first outcome stands until a new obligation, even across clock skew', () => {
  expect(latestReceipt(waiting, accepted)).toBe(accepted)
  expect(latestReceipt(accepted, waiting)).toBe(accepted)
  expect(latestReceipt(accepted, failed)).toBe(accepted)
  expect(latestReceipt(failed, accepted)).toBe(failed)
  expect(latestReceipt(failed, moved)).toBe(moved)
  expect(latestReceipt(moved, failed)).toBe(moved)
})

test('an early receipt belongs to one author, channel and message, and survives a stale history read', () => {
  const receipts = new Receipts()
  receipts.remember('18', '90', '41', accepted)
  receipts.remember('18', '90', '41', failed)
  expect(receipts.row('19', message).inbox).toBeUndefined()
  expect(receipts.row('18', { ...message, channel_id: '91' }).inbox).toBe(waiting)
  expect(receipts.row('18', { ...message, id: '42' }).inbox).toBe(waiting)
  const received = receipts.row('18', message)
  expect(received.inbox).toBe(accepted)
  expect(receipts.row('18', message, received).inbox).toBe(accepted)
  expect(receipts.row('18', { ...message, inbox: moved }, received).inbox).toBe(moved)
  expect(receipts.row('18', { ...message, local: true }).inbox).toBeUndefined()
})
