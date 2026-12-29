// Some lists keep a computer in small letters (a secret's computers, an account's): it is shown as the hub names it.
import { expect, test } from 'vitest'
import { botMachine } from '../web/src/scope.ts'
import { agentName, machineName, store } from '../web/src/store.ts'

test('a computer kept in small letters is shown by its name, its Discord bot’s first', () => {
  const state = { machines: ['Home PC', 'desk-pc', 'Attic'], machine_bots: { 'desk-pc': { discord_user_id: '1', name: 'Desk PC' }, Attic: { discord_user_id: '2', name: 'Attic Box' } } }
  store.data = { ...store.data, state: state as never }
  expect(['home pc', 'Home PC', 'desk-pc', 'attic', 'Attic'].map(machineName)).toEqual(['Home PC', 'Home PC', 'Desk PC', 'Attic Box', 'Attic Box'])
  // One that is gone from the hub keeps the words it was kept with.
  expect(agentName(undefined, 'old laptop')).toBe('Old laptop')
})

test('a bot is the one computer it is of, and none where several share it', () => {
  const bot = (id: string) => ({ discord_user_id: id, name: 'Agent' })
  const state = { machine_bots: { attic: bot('1'), cellar: bot('2'), garage: bot('2') } } as never
  expect(['1', '2', '3'].map((id) => botMachine(state, id))).toEqual(['attic', undefined, undefined])
})
