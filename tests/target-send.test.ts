import { expect, test, vi } from 'vitest'
import { confirmedSend } from '../web/src/target-send.ts'

test('only the matching final receipt releases a protected draft', async () => {
  const send = vi.fn(async () => {})
  await expect(confirmedSend({ send }, 'words', ['file'], 'one')).rejects.toThrow('Update')
  expect(send).not.toHaveBeenCalled()
  for (const receipt of [undefined, { deliveryId: 'one', confirmed: false }, { deliveryId: 'two', confirmed: true }]) {
    await expect(confirmedSend({ receipts: true, send: async () => receipt }, 'words', [], 'one')).rejects.toThrow('not confirmed')
  }
  await confirmedSend({ receipts: true, send: async (_, __, deliveryId) => ({ deliveryId, confirmed: true }) }, 'words', [], 'one')
})
