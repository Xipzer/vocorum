// Keys an agent asks for (src/secret-asks.ts): the card in its thread, a save that goes whole into the person's vault,
// and an agent that hears names only.
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { TestDevice, pairedDevice, startTestHub } from './helpers.ts'

const VALUE = 'rnd_askTestValue0123456789abcdef'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, second: TestDevice, member: TestDevice
let runner: string, other: string, thread: string, agent: Client<true>
const woken: string[] = []

const bot = (pathname: string, json?: unknown, credential = runner) =>
  fetch(`${t.hub.localUrl}${pathname}`, { method: json === undefined ? 'GET' : 'POST', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, ...(json !== undefined && { body: JSON.stringify(json) }) })
const said = async (response: Response) => (await response.json()) as any
const ask = async (names: string[], more: object = {}) => said(await bot('/hub/secret-asks', { thread, names, ...more }))
const card = async (id: string) => (await said(await owner.fetch(`/client/channels/${thread}/messages?limit=50`))).messages.find((m: any) => m.secret_ask?.id === id)
const press = (device: TestDevice, id: string, act: 'save' | 'dismiss', json: unknown = {}) => device.fetch(`/client/threads/${thread}/secret-asks/${id}/${act}`, { method: 'POST', json })
const ended = async (credential = runner) => (await said(await bot('/hub/secret-asks/ended', undefined, credential))).asks

beforeAll(async () => {
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  second = await pairedDevice(t.hub)
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'reader@example.test' })
  const one = await t.hub.store.addBot('fixture-runner'), two = await t.hub.store.addBot('fixture-other')
  runner = `${one.clientId}:${one.secret}`
  other = `${two.clientId}:${two.secret}`
  await t.hub.reload()
  agent = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  agent.on('raw', (packet: { t: string; d: { id: string } }) => { if (packet.t === 'SECRET_ASK_SETTLED') woken.push(packet.d.id) })
  const ready = once(agent, 'clientReady')
  await agent.login(runner)
  await ready
  const guild = agent.guilds.cache.get(t.config.guildId)!
  const category = await guild.channels.create({ name: 'Kimaki fixture-runner', type: ChannelType.GuildCategory })
  const project = await guild.channels.create({ name: 'shop', type: ChannelType.GuildText, parent: category.id })
  const made = await project.threads.create({ name: 'Deploy the shop' })
  await made.send('Working on it')
  thread = made.id
  await vi.waitFor(() => expect(t.hub.sessions.summaryOf(thread)?.machine).toBe('fixture-runner'))
  expect((await said(await bot('/hub/hello', { features: ['secret-ask'] }))).features).toContain('secret-ask')
  member = new TestDevice(t.hub, { 'tailscale-user-login': 'reader@example.test' })
  await member.pair(invite.code)
}, 60_000)
afterAll(async () => {
  await agent?.destroy()
  try { if (t) await t.cleanup() } finally { vi.unstubAllEnvs() }
})

test('a card in the thread; a save puts every key in his vault, and the agent hears the names they got', async () => {
  const asked = await ask(['RENDER_API_KEY', 'RENDER_SERVICE_ID', 'RENDER_API_KEY'], { for: 'deploying  the shop' })
  expect(asked).toMatchObject({ names: ['RENDER_API_KEY', 'RENDER_SERVICE_ID'], had: [] })
  expect(await card(asked.id)).toMatchObject({ id: asked.message_id, content: 'Needs `RENDER_API_KEY` and `RENDER_SERVICE_ID` for deploying the shop', secret_ask: { machine: 'fixture-runner', names: ['RENDER_API_KEY', 'RENDER_SERVICE_ID'], why: 'deploying the shop', state: 'open' } })
  await vi.waitFor(() => expect(t.hub.sessions.summaryOf(thread)?.state).toBe('waiting'))
  // What his notification, the Dashboard and the Inbox say of it.
  expect(t.hub.sessions.summaryOf(thread)?.ask).toMatchObject({ text: 'Needs RENDER_API_KEY and RENDER_SERVICE_ID for deploying the shop', messageId: asked.message_id })
  expect(await ended()).toEqual([])

  const saved = await press(owner, asked.id, 'save', { rows: [{ asked: 'RENDER_API_KEY', name: 'RENDER_KEY', value: VALUE }], machines: ['fixture-runner'] })
  const text = await saved.text()
  expect(saved.status, text).toBe(200)
  expect(text).not.toContain(VALUE)
  expect((await card(asked.id)).secret_ask).toMatchObject({ state: 'saved', saved: [{ asked: 'RENDER_API_KEY', name: 'RENDER_KEY' }] })
  expect((await card(asked.id)).edited_timestamp).toBeNull()
  await vi.waitFor(() => expect(t.hub.sessions.summaryOf(thread)?.state).not.toBe('waiting'))
  // Read as often as it likes until it says that it has it; no other machine sees it.
  const [end] = await ended()
  expect(end).toMatchObject({ id: asked.id, thread, state: 'saved', saved: [{ asked: 'RENDER_API_KEY', name: 'RENDER_KEY' }], missing: ['RENDER_SERVICE_ID'], user: { id: t.config.ownerUserId } })
  expect(await ended()).toHaveLength(1)
  await vi.waitFor(() => expect(woken).toEqual([asked.id]))
  expect(await ended(other)).toEqual([])
  expect((await bot(`/hub/secret-asks/${asked.id}/told`, {}, other)).status).toBe(404)
  expect((await bot(`/hub/secret-asks/${asked.id}/told`, {})).status).toBe(200)
  expect(await ended()).toEqual([])
  expect(await said(await bot('/hub/secrets/use', { name: 'RENDER_KEY', thread }))).toEqual({ name: 'RENDER_KEY', value: VALUE })
  // Nowhere in the clear: not in the database, whose tables hold the card, the ask and the vault.
  await t.hub.store.db.execute('PRAGMA wal_checkpoint(FULL)').catch(() => {})
  for (const file of fs.readdirSync(t.paths.root).filter((f) => /\.db/.test(f))) expect(fs.readFileSync(path.join(t.paths.root, file)).includes(VALUE), file).toBe(false)
})

test('the first save wins; the second device hears how it stands and changes nothing', async () => {
  const { id } = await ask(['TWO_AT_ONCE'])
  const row = (name: string) => ({ rows: [{ asked: 'TWO_AT_ONCE', name, value: 'x' }] })
  const answers = await Promise.all([press(owner, id, 'save', row('FIRST_ONE')), press(second, id, 'save', row('SECOND_ONE')), press(second, id, 'dismiss')])
  expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409])
  const late = await said(answers.find((a) => a.status === 409)!)
  expect(late).toMatchObject({ reason: 'settled', ask: { state: 'saved' } })
  const names = (await owner.json('/client/secrets')).secrets.map((s: { name: string }) => s.name)
  expect(names.filter((n: string) => /_ONE$/.test(n))).toHaveLength(1)
})

test('a taken name saves none of them; one he keeps needs to be open to that machine already', async () => {
  const { id } = await ask(['NEW_KEY', 'RENDER_KEY'], { new: true })
  const taken = await press(owner, id, 'save', { rows: [{ asked: 'NEW_KEY', name: 'NEW_KEY', value: 'a' }, { asked: 'RENDER_KEY', name: 'RENDER_KEY', value: 'b' }] })
  expect([taken.status, await said(taken)]).toEqual([409, { error: 'You already have RENDER_KEY', reason: 'taken', names: ['RENDER_KEY'] }])
  expect((await owner.json('/client/secrets')).secrets.map((s: { name: string }) => s.name)).not.toContain('NEW_KEY')
  expect((await card(id)).secret_ask.state).toBe('open')
  await owner.json('/client/secrets', { method: 'POST', json: { name: 'NOT_OPEN', value: 'c', machines: [] } })
  expect((await press(owner, id, 'save', { rows: [{ asked: 'RENDER_KEY', name: 'NOT_OPEN', kept: true }] })).status).toBe(409)
  for (const rows of [[], [{ asked: 'OTHER', name: 'X', value: 'a' }], [{ asked: 'NEW_KEY', name: 'new key', value: 'a' }], [{ asked: 'NEW_KEY', name: 'X' }], [{ asked: 'NEW_KEY', name: 'X', value: 'a' }, { asked: null, name: 'X', value: 'b' }]])
    expect((await press(owner, id, 'save', { rows })).status, JSON.stringify(rows)).toBe(400)
  expect((await press(owner, id, 'save', { rows: [{ asked: 'NEW_KEY', name: 'NEW_KEY', value: 'a' }, { asked: 'RENDER_KEY', name: 'RENDER_KEY', kept: true }, { asked: null, name: 'EXTRA_KEY', value: 'd' }], machines: ['fixture-runner'] })).status).toBe(200)
  expect(await (async () => (await ended()).at(-1))()).toMatchObject({ saved: [{ asked: 'NEW_KEY', name: 'NEW_KEY' }, { asked: 'RENDER_KEY', name: 'RENDER_KEY' }, { asked: null, name: 'EXTRA_KEY' }], missing: [] })
})

test('dismissed, asked again, and what is there already', async () => {
  const first = await ask(['LATER_KEY']), again = await ask(['LATER_KEY', 'NEW_KEY'])
  // The older card is over, and its agent, which asked again itself, is not woken for it.
  expect((await card(first.id)).secret_ask.state).toBe('replaced')
  expect(again).toMatchObject({ names: ['LATER_KEY'], had: ['NEW_KEY'] })
  expect((await press(owner, again.id, 'dismiss')).status).toBe(200)
  expect((await ended()).filter((a: { id: string }) => [first.id, again.id].includes(a.id))).toMatchObject([{ id: again.id, state: 'dismissed', saved: [], missing: ['LATER_KEY'] }])
  await vi.waitFor(() => expect(woken).toContain(again.id))
  expect(woken).not.toContain(first.id)
  expect(await ask(['NEW_KEY'])).toEqual({ id: null, had: ['NEW_KEY'] })
})

test('a thread waits for its keys whatever he writes meanwhile, and however much comes after', async () => {
  const state = () => { const s = t.hub.sessions.summaryOf(thread)!; return { state: s.state, at: s.ask?.messageId } }
  const one = await ask(['PATIENT_KEY']), waits = { state: 'waiting', at: one.message_id }
  await vi.waitFor(() => expect(state()).toEqual(waits))
  await owner.json(`/client/channels/${thread}/messages`, { method: 'POST', json: { content: 'One moment, I have to look for it.' } })
  const talk = agent.channels.cache.get(thread) as ThreadChannel
  await talk.send('Take your time.')
  await vi.waitFor(async () => expect(await t.hub.sessions.question(thread, one.message_id)).toContain('PATIENT_KEY'))
  expect(state()).toEqual(waits)
  for (let i = 0; i < 34; i++) await talk.send(`Meanwhile, part ${i}.`)
  await t.hub.sessions.recompute(thread)
  expect(state()).toEqual(waits)
  expect((await press(owner, one.id, 'dismiss')).status).toBe(200)
  await vi.waitFor(() => expect(state().state).not.toBe('waiting'))
}, 40_000)

test('a card that is deleted while it waits counts as dismissed: its agent does not wait for ever', async () => {
  // On a hub with a public address the agent's side has a link to the card, for Discord.
  t.config.publicUrl = 'https://hub.test'
  const { id, message_id, url } = await ask(['GONE_KEY'])
  expect(url).toBe(`https://hub.test/#/c/${thread}/${message_id}`)
  t.config.publicUrl = null
  expect((await owner.fetch(`/client/channels/${thread}/messages/${message_id}`, { method: 'DELETE' })).status).toBeLessThan(300)
  await vi.waitFor(() => expect(woken).toContain(id))
  expect((await ended()).find((a: { id: string }) => a.id === id)).toMatchObject({ state: 'dismissed', missing: ['GONE_KEY'] })
  expect((await press(owner, id, 'save', { rows: [{ asked: 'GONE_KEY', name: 'GONE_KEY', value: 'x' }] })).status).toBe(409)
})

test('keys he puts into the vault another way answer the card, once all of them are open to its machine', async () => {
  const vault = (name: string, method: string, json: object) => owner.fetch(`/client/secrets${name && `/${name}`}`, { method, json })
  const state = async (id: string) => (await card(id)).secret_ask.state
  const { id } = await ask(['WAY_ONE', 'WAY_TWO'])
  expect((await vault('', 'POST', { name: 'WAY_ONE', value: 'x', machines: ['fixture-runner'] })).status).toBe(200)
  expect(await state(id)).toBe('open')
  // There, but not for this machine.
  expect((await vault('', 'POST', { name: 'WAY_TWO', value: 'x', machines: ['fixture-other'] })).status).toBe(200)
  expect(await state(id)).toBe('open')
  expect((await vault('WAY_TWO', 'DELETE', {})).status).toBe(200)
  // Somebody else's key is no answer to what he alone may answer.
  const { names } = t.hub.vault
  t.hub.vault.names = async () => ['WAY_ONE', 'WAY_TWO']
  await t.hub.secretAsks.given('1000')
  t.hub.vault.names = names
  expect(await state(id)).toBe('open')
  expect((await vault('', 'POST', { name: 'WAY_TWO', value: 'x', machines: ['fixture-runner'] })).status).toBe(200)
  expect((await card(id)).secret_ask).toMatchObject({ state: 'saved', saved: [{ asked: 'WAY_ONE', name: 'WAY_ONE' }, { asked: 'WAY_TWO', name: 'WAY_TWO' }] })
  await vi.waitFor(() => expect(woken).toContain(id))
  expect((await ended()).find((a: { id: string }) => a.id === id)).toMatchObject({ state: 'saved', missing: [], user: { id: t.config.ownerUserId } })

  // Asked for new values of ones it has: only those are the answer.
  const again = await ask(['WAY_ONE'], { new: true })
  await vault('', 'POST', { name: 'WAY_THREE', value: 'x', machines: ['fixture-runner'] })
  expect(await state(again.id)).toBe('open')
  await vault('WAY_ONE', 'DELETE', {})
  await vault('', 'POST', { name: 'WAY_ONE', value: 'y', machines: ['fixture-runner'] })
  expect(await state(again.id)).toBe('saved')
})

test('the link is given only on a hub anyone can be sent to', async () => {
  // An address of his own network opens nothing from Discord and is not told there.
  for (const own of ['https://10.0.0.7:47443', 'https://[fd00::7]:47443', 'https://desk.example.ts.net:47443', 'https://hub.home.arpa', 'https://localhost:4', 'http://hub.test', null]) {
    t.config.publicUrl = own
    expect(await ask(['OTHER_KEY']), String(own)).not.toHaveProperty('url')
  }
  t.config.publicUrl = null
})

test('who may ask, and who may answer', async () => {
  expect((await bot('/hub/secret-asks', { thread, names: ['A'] }, 'nobody:x')).status).toBe(401)
  for (const names of [[], ['small'], ['A B'], Array.from({ length: 13 }, (_, i) => `K${i}`)]) expect((await bot('/hub/secret-asks', { thread, names })).status).toBe(400)
  expect((await bot('/hub/secret-asks', { thread: '999', names: ['A'] })).status).toBe(404)
  const { id } = await ask(['OWN_KEY'])
  // A member who may write here, but for whom the agent does not work: a key of his could take its work to his account.
  const own = { rows: [{ asked: 'OWN_KEY', name: 'OWN_KEY', value: 'x' }] }
  expect([(await press(member, id, 'save', own)).status, (await press(member, id, 'dismiss')).status]).toEqual([403, 403])
  await member.json(`/client/channels/${thread}/messages`, { method: 'POST', json: { content: 'Deploy it for me' } })
  const his = await ask(['OWN_KEY'])
  expect((await press(member, his.id, 'save', own)).status).toBe(200)
  expect((await owner.json('/client/secrets')).secrets.map((s: { name: string }) => s.name)).not.toContain('OWN_KEY')
  expect((await ended()).at(-1)).toMatchObject({ id: his.id, user: { name: 'reader' } })
  expect((await press(owner, 'nothing', 'dismiss')).status).toBe(404)
  // A bot's own message with the same field is only its words.
  const sent = await fetch(`${t.hub.localUrl}/api/v10/channels/${thread}/messages`, { method: 'POST', headers: { authorization: `Bot ${runner}`, 'content-type': 'application/json' }, body: JSON.stringify({ content: 'look', secret_ask: { id: 'fake', names: ['A'], state: 'open' } }) })
  expect(sent.status).toBe(200)
  expect(await said(sent)).not.toHaveProperty('secret_ask')
})
