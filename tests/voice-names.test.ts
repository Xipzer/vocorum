// The names a spoken word may mean (src/voice-names.ts): this chat first, then what else is there; and only what everybody
// who reads the chat may see.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { MessageFlags } from 'discord-api-types/v10'
import { saveConfig } from '../src/config.ts'
import { namesFor, spelledFor } from '../src/voice-names.ts'
import { ownClock } from './clock-kit.ts'
import { TestDevice, memberDevice, pairedDevice, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let garden = '', cellar = '', asking = ''
const later = () => vi.setSystemTime(Date.now() + 61_000)
const names = (channelId: string, userId = t.config.ownerUserId) => namesFor(t.hub, { channelId, userId })
const write = (channel: string, content: string) => owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content } })
const make = async (name: string, guildId = t.config.guildId) => (await t.hub.twin.prisma.channel.create({ data: { id: String(BigInt(Date.now()) * 4194304n + BigInt(Math.floor(Math.random() * 4e6))), guildId, name, type: 0 } })).id
const start = async (channel: string, name: string) => {
  const m = await write(channel, `Start ${name}`)
  return (await owner.json(`/client/channels/${channel}/messages/${m.id}/threads`, { method: 'POST', json: { name } })).id as string
}

beforeAll(async () => {
  t = await startTestHub()
  owner = await pairedDevice(t.hub, 'laptop')
  garden = await make('fennick-garden')
  cellar = await make('zorblat-cellar')
  t.hub.access.invalidate()
  asking = await start(garden, 'Quillo planner')
  await start(garden, 'Beside it')
  await start(cellar, 'Marvenna notes')
  ownClock()
}, 60_000)
afterAll(async () => { vi.useRealTimers(); await t?.cleanup() })

test('this chat and its channel come first, then what is named in it, beside it and elsewhere', async () => {
  await write(asking, 'We ask TrellisKit again, and Osprey too')
  await write(asking, 'Then TrellisKit and also Osprey, but `NotThis` and https://NotThat.example')
  await write(asking, 'Also `NotThis` and https://NotThat.example, and Once')
  later()
  const all = await names(asking)
  expect(all.slice(0, 2)).toEqual(['Quillo planner', 'fennick-garden'])
  const at = (name: string) => { expect(all).toContain(name); return all.indexOf(name) }
  expect(at('TrellisKit')).toBeLessThan(at('Beside it'))
  expect(at('Osprey')).toBeLessThan(at('Beside it'))
  expect(at('Beside it')).toBeLessThan(at('zorblat-cellar'))
  expect(at('zorblat-cellar')).toBeLessThan(at('Marvenna notes'))
  for (const no of ['NotThis', 'NotThat', 'Once']) expect(all).not.toContain(no)
  expect(all.length).toBeLessThanOrEqual(200)
})

test('the names in a voice note are spelled as they are here, for the computer that writes it out and nobody else', async () => {
  const corner = (await t.hub.store.addGuild('Kiosk Corner')).id
  const [desk, far] = [await t.hub.store.addBot('desk'), await t.hub.store.addBot('kiosk')]
  await t.hub.store.setBotGuilds('kiosk', [corner])
  t.config.semiTrusted = ['kiosk']
  saveConfig(t.paths, t.config)
  await t.hub.reload()
  const ask = async (bot: { clientId: string; secret: string } | null, body: unknown) => {
    const res = await fetch(`${t.hub.localUrl}/hub/voice-names`, { method: 'POST', headers: { 'content-type': 'application/json', ...(bot && { authorization: `Bot ${bot.clientId}:${bot.secret}` }) }, body: JSON.stringify(body) })
    return res.ok ? ((await res.json()) as { text: string }).text : res.status
  }
  const { id } = await write(asking, 'stands in for a voice note')
  const text = 'Ask the Treliskit agent, then open zor blat cellar and [picture 2] in the garden'
  expect(await ask(desk, { message_id: id, text })).toBe(404)
  await t.hub.twin.prisma.message.update({ where: { id }, data: { flags: MessageFlags.IsVoiceMessage } })
  expect(await ask(desk, { message_id: id, text })).toBe('Ask the TrellisKit agent, then open zorblat-cellar and [picture 2] in the garden')
  expect(await ask(desk, { message_id: id, text: 'Nothing here is a name.' })).toBe('Nothing here is a name.')
  expect(await ask(far, { message_id: id, text })).toBe(404)
  expect(await ask(null, { message_id: id, text })).toBe(401)
  expect(await ask(desk, { message_id: id })).toBe(400)
  // Who works on a computer that is not trusted in full reads no name from outside its own server.
  const signs = await make('wimbrel-signs', corner)
  await make('ostrane-boards', corner)
  t.hub.access.invalidate()
  const there = await names(signs)
  expect(there).toContain('ostrane-boards')
  expect(there).not.toContain('fennick-garden')
  later()
  expect(await names(asking)).toContain('fennick-garden')
})

test('what was said does not wait for a list that is late, and the next has it', async () => {
  later()
  const machine = vi.spyOn(t.hub.twin.channels, 'all').mockImplementationOnce(async function (this: unknown) { await new Promise((done) => setTimeout(done, 400)); machine.mockRestore(); return t.hub.twin.channels.all() })
  const who = { channelId: asking, userId: t.config.ownerUserId }
  const at = performance.now()
  expect(await spelledFor(t.hub, who, 'Ask the Treliskit agent')).toBe('Ask the Treliskit agent')
  expect(performance.now() - at).toBeLessThan(390)
  await namesFor(t.hub, who)
  expect(await spelledFor(t.hub, who, 'Ask the Treliskit agent')).toBe('Ask the TrellisKit agent')
})

test('a name that somebody who reads the chat may not see is not among them', async () => {
  const { userId } = await memberDevice(t.hub, 'sam')
  t.hub.access.invalidate()
  later()
  expect(await names(asking)).toContain('zorblat-cellar')
  await t.hub.store.db.execute({ sql: 'INSERT INTO channel_overwrites (channel_id, target_id, type, allow, deny) VALUES (?, ?, 0, ?, ?)', args: [cellar, t.config.guildId, '0', String(1n << 10n)] })
  t.hub.access.invalidate()
  later()
  for (const who of [t.config.ownerUserId, userId]) {
    const all = await names(asking, who)
    expect(all).toContain('fennick-garden')
    expect(all).not.toContain('zorblat-cellar')
    expect(all).not.toContain('Marvenna notes')
  }
  await expect(names(cellar, userId)).rejects.toThrow('Unknown channel')
})

test('where a guest reads along, nothing of who and what else is here', async () => {
  t.config.guests = true
  const thread = await start(garden, 'For Mia')
  await write(thread, 'We ask TrellisKit again')
  await write(thread, 'Then TrellisKit')
  const id = await t.hub.guests.make('mia', 'Mia')
  await t.hub.guests.add(id, [{ kind: 'thread', guildId: t.config.guildId, refs: [thread], items: [thread], from: Date.now(), files: false }])
  later()
  expect(await names(thread)).toEqual(['For Mia'])
})
