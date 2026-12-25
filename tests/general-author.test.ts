// What the agent of Home #general writes there is shown under its computer's name, as in its threads: #general is in no
// computer's category, and its messages stood under the bot's own name.

import { expect, test, vi } from 'vitest'
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { machineOf, shownAuthor } = await import('../web/src/store.ts')

test('the agent of Home #general is its computer', () => {
  const state = { machines: ['desk'], channels: [{ id: '1', type: 0, name: 'general' }, { id: '2', type: 0, name: 'talk' }], threads: [], general_agent: { channel_id: '1', machine: 'desk' } } as unknown as Parameters<typeof machineOf>[0]
  expect(machineOf(state, state!.channels[0])).toBe('desk')
  expect(machineOf(state, state!.channels[1])).toBeNull()
  expect(shownAuthor({ ...state!, general_agent: null }, '1', { id: '9', username: 'Kimaki', bot: true })).toBe('Kimaki')
})
