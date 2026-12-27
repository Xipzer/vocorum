// The commands a chat offers him are those his rights there leave. The list of a chat is one object for as long as it says the
// same, also with a chat beside it that allows him others: what watches the list draws again for each new one.
import { afterEach, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import type { HubState } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'

afterEach(() => { store.data.state = null })

test('two chats that allow him different commands each keep their list', () => {
  const rights = (more: bigint) => String(P.VIEW_CHANNEL | P.SEND_MESSAGES | P.USE_APPLICATION_COMMANDS | more)
  const command = (id: string, name: string, right?: bigint) => ({ id, name, description: name, ...(right && { default_member_permissions: String(right) }) })
  store.data.state = {
    bot: { id: '1' }, me: { id: '2' }, users: [{ id: '2', username: 'sam' }], guilds: [], threads: [],
    channels: [{ id: '7', guild_id: '3', type: 0, name: 'plants', permissions: rights(P.MANAGE_THREADS) }, { id: '8', guild_id: '3', type: 0, name: 'tools', permissions: rights(0n) }],
    commands: [command('1', 'abort'), command('2', 'model'), command('3', 'tidy', P.MANAGE_THREADS), command('4', 'settings', P.MANAGE_GUILD)],
  } as unknown as HubState
  const plants = store.commandsFor('7'), tools = store.commandsFor('8')
  expect([plants, tools].map((list) => list.map((c) => c.name))).toEqual([['abort', 'model', 'tidy'], ['abort', 'model']])
  for (const [id, list] of [['7', plants], ['8', tools], ['7', plants]] as const) expect(store.commandsFor(id)).toBe(list)
})
