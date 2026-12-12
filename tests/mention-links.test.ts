// A bot that says mention-links-v1 in its hello is told which Discord ids are the hub owner
// (docs/mention-links.md), so it can write the owner's mentions as the hub shows them.
import os from 'node:os'
import path from 'node:path'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { startTestHub, waitFor } from './helpers.ts'

type Frame = { op: number; t?: string }
type Answer = { features: string[]; mentionLinks?: Array<{ hubId: string; discordId: string; name: string }> }

const MACHINE = 'fixture-links'
let t: Awaited<ReturnType<typeof startTestHub>>
let credential = ''
const sockets: WebSocket[] = []

const hello = async (features: string[]) => {
  const res = await fetch(`${t.hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ features }) })
  expect(res.status).toBe(200)
  return (await res.json()) as Answer
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture'))
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  const minted = await t.hub.store.addBot(MACHINE)
  credential = `${minted.clientId}:${minted.secret}`
  await t.hub.reload()
  // A hello is said on a live gateway connection.
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/gateway`)
  sockets.push(ws)
  const frames: Frame[] = []
  ws.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  ws.on('error', () => {})
  await waitFor(() => frames.some((f) => f.op === 10))
  ws.send(JSON.stringify({ op: 2, d: { token: credential, intents: 1 | 512 | 32768, properties: { os: 'linux', browser: 'test', device: 'test' } } }))
  await waitFor(() => frames.some((f) => f.t === 'READY'))
})

afterAll(async () => {
  try {
    for (const ws of sockets) ws.terminate()
    if (t) await t.cleanup()
  } finally {
    vi.unstubAllEnvs()
  }
})

test('the owner\'s Discord ids come back in config order, each as the hub owner under the name the app shows', async () => {
  t.config.ownerDiscordIds = ['111', '222']
  const owner = await t.hub.twin.prisma.user.findUniqueOrThrow({ where: { id: t.config.ownerUserId } })
  const answer = await hello(['delivery-v1', 'mention-links-v1'])
  expect(answer.features).toContain('mention-links-v1')
  expect(answer.mentionLinks).toEqual([
    { hubId: t.config.ownerUserId, discordId: '111', name: owner.username },
    { hubId: t.config.ownerUserId, discordId: '222', name: owner.username },
  ])
})

test('the name follows a rename of the owner', async () => {
  t.config.ownerDiscordIds = ['111']
  await t.hub.twin.prisma.user.update({ where: { id: t.config.ownerUserId }, data: { username: 'renamed-owner' } })
  expect((await hello(['mention-links-v1'])).mentionLinks).toEqual([{ hubId: t.config.ownerUserId, discordId: '111', name: 'renamed-owner' }])
})

test('with no Discord ids for the owner the feature is still answered, with no links', async () => {
  delete t.config.ownerDiscordIds
  const answer = await hello(['mention-links-v1'])
  expect(answer.features).toContain('mention-links-v1')
  expect(answer.mentionLinks).toEqual([])
  t.config.ownerDiscordIds = []
  expect((await hello(['mention-links-v1'])).mentionLinks).toEqual([])
})

test('a bot that does not ask is answered as before', async () => {
  t.config.ownerDiscordIds = ['111', '222']
  const answer = await hello(['delivery-v1'])
  expect(answer.features).not.toContain('mention-links-v1')
  expect(answer).not.toHaveProperty('mentionLinks')
})

test('another member who came from Discord is never listed', async () => {
  t.config.ownerDiscordIds = ['111']
  await t.hub.twin.mirrorUser({ id: '1400000000000000333', username: 'alice', globalName: 'Alice', avatar: null, bot: false })
  await t.hub.twin.prisma.guildMember.upsert({ where: { guildId_userId: { guildId: t.config.guildId, userId: '1400000000000000333' } }, create: { guildId: t.config.guildId, userId: '1400000000000000333', roles: '[]' }, update: {} })
  const links = (await hello(['mention-links-v1'])).mentionLinks!
  expect(links).toHaveLength(1)
  expect(links.every((l) => l.hubId === t.config.ownerUserId && l.discordId === '111')).toBe(true)
  expect(JSON.stringify(links)).not.toContain('1400000000000000333')
  expect(JSON.stringify(links)).not.toContain('alice')
})
