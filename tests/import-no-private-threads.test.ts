// discord import --no-private-threads: a server's private threads stay on Discord. They are not
// listed, and the archived private threads are never asked for.

import { expect, test } from 'vitest'
import { listThreads } from '../src/discord/import.ts'

const G = '123456789012345000'
const ROOM = '123456789012345001'
const thread = (n: number, type: number) => ({ id: `12345678901234510${n}`, type, name: `t${n}`, parent_id: ROOM, guild_id: G })

function fakeRest() {
  const asked: string[] = []
  const routes: Record<string, unknown> = {
    [`/guilds/${G}/threads/active`]: { threads: [thread(1, 11), thread(2, 12)] },
    [`/channels/${ROOM}/threads/archived/public?limit=100`]: { threads: [thread(3, 11)] },
    [`/channels/${ROOM}/threads/archived/private?limit=100`]: { threads: [thread(4, 12)] },
  }
  const rest = { maybe: async (route: string) => (asked.push(route), routes[route] ?? null) }
  return { rest: rest as unknown as Parameters<typeof listThreads>[0], asked }
}

const channels = [{ id: ROOM, type: 0, name: 'room', guild_id: G }] as Parameters<typeof listThreads>[2]

test('private threads are listed by default, and left out entirely when asked', async () => {
  const all = fakeRest()
  expect((await listThreads(all.rest, G, channels)).map((t) => t.name).sort()).toEqual(['t1', 't2', 't3', 't4'])

  const open = fakeRest()
  expect((await listThreads(open.rest, G, channels, { privateThreads: false })).map((t) => t.name).sort()).toEqual(['t1', 't3'])
  expect(open.asked.filter((r) => r.includes('/archived/private'))).toEqual([])
})
