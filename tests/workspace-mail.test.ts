// An email an agent is unsure of (src/workspace-mail.ts): it goes out only on the owner's press, once, by the machine that
// made the draft, and the hub says of each draft what became of it. No mailbox here: the machine is a test bot.
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type ButtonInteraction, type CategoryChannel, type Interaction, type TextChannel, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { ItemMail, OpenForm } from '../src/form-types.ts'
import { readSecret } from '../src/config.ts'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

const machine = 'fixture-runner'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, bot: Client<true>, token: string, peer: string, parent: TextChannel
let answers = true
const heard: Array<{ item: string; v: number; name: string; data: { do: string; hash: string; words?: string } }> = []

const hash = (n: number) => String(n).padStart(64, 'a')
const draft = (n: number, more: object = {}) => ({
  hash: hash(n), mailbox: 'outlook', from: 'me@example.test', to: [{ address: 'ann@example.test', name: 'Ann', new: true }], cc: [], subject: 'The keys', text: `Dear Ann,\n\nI bring them on day ${n}.`, why: 'Not sure of the day', ...more,
})
const bots = (method: string, thread: string, rest: string, body?: object, credential = token) =>
  fetch(`${t.hub.localUrl}/hub/workspace/${thread}/items/${rest}`, { method, headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json', 'x-ws-kind': 'email' }, ...(body && { body: JSON.stringify(body) }) })
const publish = async (thread: string, id: string, n: number, more: object = {}) => {
  const response = await bots('PUT', thread, id, draft(n, more))
  expect([response.status, await response.json()]).toMatchObject([200, { state: 'waiting', hash: hash(n) }])
}
const press = async (thread: string, id: string, v: number, n: number, what: string, words?: string, note?: string) => {
  const response = await owner.fetch(`/client/threads/${thread}/workspace/${id}/email`, { method: 'POST', json: { v, hash: hash(n), do: what, words, note } })
  return [response.status, await response.json()] as [number, { result?: string; error?: string }]
}
const claim = async (thread: string, id: string, v: number, n: number, claim: string, credential = token) => (await bots('POST', thread, `${id}/email/claim`, { v, hash: hash(n), claim }, credential)).status
const report = async (thread: string, id: string, v: number, n: number, state: string, more: object = {}) => (await bots('POST', thread, `${id}/email`, { v, hash: hash(n), state, ...more })).status
const mailOf = async (thread: string, id: string) => ((await owner.json(`/client/threads/${thread}/workspace`)) as { items: Array<{ id: string; kind: string; title: string; mail?: ItemMail; versions: Array<{ url: string }> }> }).items.find((i) => i.id === id)
const waiting = async (thread: string, device = owner) => ((await device.json('/client/state')) as { forms: OpenForm[] }).forms.filter((f) => f.thread_id === thread)

async function session(name: string) {
  const thread = (await parent.threads.create({ name })) as ThreadChannel
  await thread.send('Working on it')
  await waitFor(() => t.hub.sessions.summaryOf(thread.id)?.machine === machine)
  return thread
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-mail-peers-fixture'))
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  const one = await t.hub.store.addBot(machine), two = await t.hub.store.addBot('fixture-peer')
  token = `${one.clientId}:${one.secret}`
  peer = `${two.clientId}:${two.secret}`
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  const ready = once(bot, 'clientReady')
  await bot.login(token)
  await ready
  bot.on('interactionCreate', async (i: Interaction) => {
    if (!i.isButton() || !answers) return
    const [, , , action] = i.customId.split(':')
    const asked = await fetch(`${t.hub.localUrl}/hub/workspace/${i.channelId}/actions/${action}`, { headers: { authorization: `Bot ${token}` } })
    heard.push((await asked.json()) as (typeof heard)[number])
    await (i as ButtonInteraction).deferUpdate()
  })
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = (await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })) as CategoryChannel
  parent = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
})
beforeEach(() => { answers = true; heard.length = 0; t.hub.workspace.mail.claimMs = 60_000 })
afterAll(async () => {
  await bot?.destroy()
  if (t) await t.cleanup()
  vi.unstubAllEnvs()
})

test('a draft waits for the owner, and one press sends it once', async () => {
  const thread = await session('send')
  await publish(thread.id, 'ann', 1, { attachments: [{ name: 'plan.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4 plan').toString('base64') }] })
  expect(await waiting(thread.id)).toMatchObject([{ id: 'ann', title: 'The keys', kind: 'email', v: 1 }])
  const item = (await mailOf(thread.id, 'ann'))!
  expect(item).toMatchObject({ kind: 'email', title: 'The keys', mail: { v: 1, hash: hash(1), state: 'waiting', files: [{ name: 'plan.pdf', content_type: 'application/pdf' }] } })
  expect(await (await owner.fetch(new URL(item.versions[0]!.url, t.hub.localUrl).pathname + new URL(item.versions[0]!.url, t.hub.localUrl).search)).json()).toMatchObject({ to: [{ address: 'ann@example.test', new: true }], text: 'Dear Ann,\n\nI bring them on day 1.', files: [{ name: 'plan.pdf', size: 13 }] })
  // The chat, and so its notifications and its copy on Discord, holds no word of it.
  const card = (await thread.messages.fetch({ limit: 1 })).first()!
  expect(card.content).toBe('An email draft waits for you')
  // Nothing to claim before he pressed.
  expect(await claim(thread.id, 'ann', 1, 1, 'claim-one')).toBe(409)
  expect(await press(thread.id, 'ann', 1, 1, 'open')).toMatchObject([200, { result: 'done' }])
  expect(await press(thread.id, 'ann', 1, 1, 'send')).toMatchObject([200, { result: 'done' }])
  expect(heard).toMatchObject([{ name: 'email', data: { do: 'open' } }, { item: 'ann', v: 1, name: 'email', data: { do: 'send', hash: hash(1) } }])
  expect((await press(thread.id, 'ann', 1, 1, 'send'))[0]).toBe(409)
  expect(await waiting(thread.id)).toEqual([])
  // Another machine cannot take it; a lost answer is asked again with the same id; a second id gets nothing.
  expect(await claim(thread.id, 'ann', 1, 1, 'claim-one', peer)).toBe(404)
  expect(await claim(thread.id, 'ann', 1, 1, 'claim-one')).toBe(200)
  expect(await claim(thread.id, 'ann', 1, 1, 'claim-one')).toBe(200)
  expect(await claim(thread.id, 'ann', 1, 1, 'claim-two')).toBe(409)
  // Only that attempt speaks for it.
  expect(await report(thread.id, 'ann', 1, 1, 'waiting', { claim: 'claim-two' })).toBe(409)
  expect(await report(thread.id, 'ann', 1, 1, 'sent', { claim: 'claim-one' })).toBe(200)
  expect(await report(thread.id, 'ann', 1, 1, 'sent', { claim: 'claim-one' })).toBe(200)
  expect((await mailOf(thread.id, 'ann'))!.mail).toMatchObject({ state: 'sent' })
  expect((await press(thread.id, 'ann', 1, 1, 'send'))[0]).toBe(409)
  expect(await claim(thread.id, 'ann', 1, 1, 'claim-one')).toBe(409)
  expect((await bots('PUT', thread.id, 'ann', draft(2))).status).toBe(409)
  // It came back later.
  expect(await report(thread.id, 'ann', 1, 1, 'bounced', { note: 'No such address' })).toBe(200)
  expect((await mailOf(thread.id, 'ann'))!.mail).toMatchObject({ state: 'bounced', note: 'No such address' })
})

test('a press its machine does not take in time is void, and nothing can claim it later', async () => {
  const thread = await session('away')
  await publish(thread.id, 'ann', 1)
  answers = false
  expect(await press(thread.id, 'ann', 1, 1, 'send')).toMatchObject([200, { result: 'unanswered' }])
  expect((await mailOf(thread.id, 'ann'))!.mail).toMatchObject({ state: 'waiting', note: `Not sent: ${machine} did not answer.` })
  expect(await claim(thread.id, 'ann', 1, 1, 'claim-one')).toBe(409)
  // Heard, but not claimed.
  answers = true
  t.hub.workspace.mail.claimMs = 700
  expect(await press(thread.id, 'ann', 1, 1, 'send', undefined, `Not sent: ${machine} did not answer.`)).toMatchObject([200, { result: 'done' }])
  await waitFor(async () => (await mailOf(thread.id, 'ann'))!.mail!.state === 'waiting')
  expect(await claim(thread.id, 'ann', 1, 1, 'claim-one')).toBe(409)
  expect(await waiting(thread.id)).toHaveLength(1)
  // A no stands also when the machine is away: it asks when it is back.
  answers = false
  expect((await press(thread.id, 'ann', 1, 1, 'refuse'))[0]).toBe(200)
  expect(await (await bots('GET', thread.id, 'ann/email')).json()).toMatchObject({ v: 1, state: 'refused' })
  expect(await waiting(thread.id)).toEqual([])
}, 60_000)

test('a press from before the hub went down is void after its minute too', async () => {
  const thread = await session('restart')
  await publish(thread.id, 'ann', 1)
  await press(thread.id, 'ann', 1, 1, 'send')
  t.hub.workspace.mail.stop()
  await t.hub.store.db.execute({ sql: 'UPDATE workspace_mail SET pressed=? WHERE thread=?', args: [Date.now() - 61_000, thread.id] })
  expect(await claim(thread.id, 'ann', 1, 1, 'claim-one')).toBe(409)
  await t.hub.workspace.mail.init()
  await waitFor(async () => (await mailOf(thread.id, 'ann'))!.mail!.state === 'waiting')
})

test('a changed draft needs a new press, and the press for the old one sends nothing', async () => {
  const thread = await session('change')
  await publish(thread.id, 'ann', 1)
  expect((await press(thread.id, 'ann', 1, 1, 'change', '  '))[0]).toBe(400)
  expect((await press(thread.id, 'ann', 1, 1, 'change', 'Say Friday'))[0]).toBe(200)
  expect(heard).toMatchObject([{ data: { do: 'change', words: 'Say Friday' } }])
  expect((await mailOf(thread.id, 'ann'))!.mail).toMatchObject({ state: 'changing', words: 'Say Friday' })
  expect([(await press(thread.id, 'ann', 1, 1, 'send'))[0], await waiting(thread.id)]).toEqual([409, []])
  await publish(thread.id, 'ann', 2)
  expect(await waiting(thread.id)).toMatchObject([{ v: 2 }])
  expect((await press(thread.id, 'ann', 1, 1, 'send'))[0]).toBe(409)
  expect((await press(thread.id, 'ann', 2, 1, 'send'))[0]).toBe(409)
  expect((await press(thread.id, 'ann', 2, 2, 'send'))[0]).toBe(200)
  // A newer reply came: not sent, and it says why.
  expect(await report(thread.id, 'ann', 2, 2, 'waiting', { note: 'Ann has written again' })).toBe(200)
  expect((await mailOf(thread.id, 'ann'))!.mail).toMatchObject({ state: 'waiting', note: 'Ann has written again' })
  // A device that has not heard of it yet does not send past it.
  expect((await press(thread.id, 'ann', 2, 2, 'send'))[0]).toBe(409)
  expect((await press(thread.id, 'ann', 2, 2, 'send', undefined, 'Ann has written again'))[0]).toBe(200)
})

test('while it may have gone, nothing ends it but his answer', async () => {
  const thread = await session('unsure')
  await publish(thread.id, 'ann', 1)
  await press(thread.id, 'ann', 1, 1, 'send')
  await claim(thread.id, 'ann', 1, 1, 'claim-one')
  const stays = async () => {
    expect((await bots('PUT', thread.id, 'ann', draft(2))).status).toBe(409)
    expect((await bots('DELETE', thread.id, 'ann')).status).toBe(409)
    expect((await owner.fetch(`/client/channels/${thread.id}`, { method: 'DELETE' })).status).toBe(409)
    expect((await owner.fetch(`/client/channels/${parent.id}`, { method: 'DELETE' })).status).toBe(409)
    await expect(thread.delete()).rejects.toMatchObject({ status: 409 })
  }
  await stays()
  expect(await report(thread.id, 'ann', 1, 1, 'unsure', { claim: 'claim-one' })).toBe(200)
  await stays()
  await thread.setArchived(true)
  expect(await waiting(thread.id)).toMatchObject([{ id: 'ann', unsure: true }])
  expect(await press(thread.id, 'ann', 1, 1, 'not-sent')).toMatchObject([200, { result: 'done' }])
  expect((await mailOf(thread.id, 'ann'))!.mail).toMatchObject({ state: 'replaced' })
  await thread.setArchived(false)
  await publish(thread.id, 'ann', 2)
  expect(await waiting(thread.id)).toMatchObject([{ v: 2 }])
  expect((await bots('DELETE', thread.id, 'ann')).status).toBe(200)
  expect(await waiting(thread.id)).toEqual([])
  expect((await t.hub.store.db.execute({ sql: 'SELECT 1 FROM workspace_mail WHERE thread=?', args: [thread.id] })).rows).toEqual([])
}, 60_000)

test('a new version that could not be kept leaves the one before waiting for him', async () => {
  const thread = await session('two at once')
  await publish(thread.id, 'ann', 1)
  // Its machine asks twice, as after a lost answer: the second read which version is there before the first was kept.
  const save = t.hub.attachments.save.bind(t.hub.attachments)
  let once = true
  const spy = vi.spyOn(t.hub.attachments, 'save').mockImplementation(async (file) => {
    if (once) {
      once = false
      await publish(thread.id, 'ann', 2)
    }
    return save(file)
  })
  try { expect((await bots('PUT', thread.id, 'ann', draft(3))).status).toBe(409) } finally { spy.mockRestore() }
  expect((await mailOf(thread.id, 'ann'))!.mail).toMatchObject({ v: 2, hash: hash(2), state: 'waiting' })
  expect(await waiting(thread.id)).toMatchObject([{ id: 'ann', v: 2 }])
  // Nor does one the disk refused.
  const batch = vi.spyOn(t.hub.store.db, 'batch').mockRejectedValueOnce(new Error('database or disk is full'))
  try { expect((await bots('PUT', thread.id, 'ann', draft(3))).status).toBe(507) } finally { batch.mockRestore() }
  expect((await mailOf(thread.id, 'ann'))!.mail).toMatchObject({ v: 2, state: 'waiting' })
  expect((await press(thread.id, 'ann', 2, 2, 'send'))[0]).toBe(200)
})

test('a server that is removed takes its drafts and their files with it', async () => {
  const guild = await t.hub.store.addGuild('Garden')
  await t.hub.store.setBotGuilds(machine, [t.config.guildId, guild.id])
  await t.hub.reload()
  const beds = await t.hub.twin.simulateChannelCreate({ guildId: guild.id, name: 'beds' })
  const thread = await t.hub.twin.simulateChannelCreate({ guildId: guild.id, name: 'Seeds', type: ChannelType.PublicThread, parentId: beds.id })
  await publish(thread.id, 'ann', 1, { attachments: [{ name: 'plan.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4 plan').toString('base64') }] })
  const left = async () => (await Promise.all([['workspace_items', 'thread'], ['workspace_versions', 'thread'], ['workspace_mail', 'thread'], ['workspace_mail_files', 'thread'], ['attachments', 'uploaded_by']].map(async ([table, column]) =>
    (await t.hub.store.db.execute({ sql: `SELECT 1 FROM ${table} WHERE ${column}=?`, args: [column === 'thread' ? thread.id : `workspace:${thread.id}`] })).rows.length)))
  expect(await left()).toEqual([1, 1, 1, 1, 2])
  const removed = await fetch(`${t.hub.localUrl}/admin/guilds/${guild.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${readSecret(t.hub.options.paths.adminToken)}` } })
  expect(removed.status).toBe(200)
  expect(await left()).toEqual([0, 0, 0, 0, 0])
})

test('a machine that never comes back does not keep a draft, or its thread, for ever', async () => {
  const thread = await session('gone for good')
  const sent = async () => (await mailOf(thread.id, 'ann'))!.mail!.state
  await publish(thread.id, 'ann', 1)
  await press(thread.id, 'ann', 1, 1, 'send')
  await claim(thread.id, 'ann', 1, 1, 'claim-one')
  answers = false
  // It may still be at it.
  expect([(await press(thread.id, 'ann', 1, 1, 'was-sent'))[0], await sent()]).toEqual([409, 'sending'])
  await t.hub.store.db.execute({ sql: 'UPDATE workspace_mail SET pressed=? WHERE thread=?', args: [Date.now() - 121_000, thread.id] })
  await thread.setArchived(true)
  expect([(await press(thread.id, 'ann', 1, 1, 'was-sent'))[0], await sent()]).toEqual([200, 'sent'])
  // What it says when it is back changes nothing, and it reads how the draft stands.
  expect(await report(thread.id, 'ann', 1, 1, 'unsure', { claim: 'claim-one' })).toBe(409)
  expect(await (await bots('GET', thread.id, 'ann/email')).json()).toMatchObject({ state: 'sent' })
  expect((await owner.fetch(`/client/channels/${thread.id}`, { method: 'DELETE' })).status).toBe(200)
}, 60_000)

test('not found in Sent, with its machine away: it is over, with no new version; a machine that comes back and finds it is still believed', async () => {
  const thread = await session('not found')
  const state = async (id: string) => (await mailOf(thread.id, id))!.mail!
  for (const id of ['ann', 'late']) {
    await publish(thread.id, id, 1)
    await press(thread.id, id, 1, 1, 'send')
    await claim(thread.id, id, 1, 1, 'claim-one')
  }
  await report(thread.id, 'ann', 1, 1, 'unsure', { claim: 'claim-one' })
  answers = false
  await press(thread.id, 'ann', 1, 1, 'not-sent')
  expect(await state('ann')).toMatchObject({ state: 'refused', note: 'Not sent, as you found. If it should still go, ask for a new draft.' })
  expect(await report(thread.id, 'ann', 1, 1, 'sent')).toBe(409)
  const pressedBefore = (ms: number) => t.hub.store.db.execute({ sql: 'UPDATE workspace_mail SET pressed=? WHERE thread=? AND id=?', args: [Date.now() - ms, thread.id, 'late'] })
  await pressedBefore(301_000)
  // Connected, it may still be at it.
  expect([(await press(thread.id, 'late', 1, 1, 'not-sent'))[0], (await state('late')).state]).toEqual([409, 'sending'])
  const machines = await t.hub.sessions.machines()
  const away = vi.spyOn(t.hub.sessions, 'machines').mockResolvedValue(machines.map((m) => ({ ...m, online: false })))
  try {
    // Away from the hub, its mail program may still be running: a minute to start and three to send.
    await pressedBefore(240_000)
    expect([(await press(thread.id, 'late', 1, 1, 'not-sent'))[0], (await state('late')).state]).toEqual([409, 'sending'])
    await pressedBefore(301_000)
    await press(thread.id, 'late', 1, 1, 'not-sent')
  } finally { away.mockRestore() }
  expect((await state('late')).state).toBe('refused')
  expect(await claim(thread.id, 'late', 1, 1, 'claim-one')).toBe(409)
  expect(await report(thread.id, 'late', 1, 1, 'sent', { claim: 'claim-two' })).toBe(409)
  expect(await report(thread.id, 'late', 1, 1, 'sent', { claim: 'claim-one' })).toBe(200)
  expect((await state('late')).state).toBe('sent')
  // What he refused before any press can never have gone.
  await publish(thread.id, 'no', 1)
  await press(thread.id, 'no', 1, 1, 'refuse')
  expect(await report(thread.id, 'no', 1, 1, 'sent')).toBe(409)
}, 60_000)

test('nobody but the owner decides, no page can ask for it, and a draft in a closed thread waits for nobody', async () => {
  const thread = await session('others')
  await publish(thread.id, 'ann', 1)
  const guest = await t.hub.store.db.execute('SELECT 1').then(() => owner.fetch(`/client/threads/${thread.id}/workspace/ann/actions`, { method: 'POST', json: { v: 1, name: 'email', data: { do: 'send', hash: hash(1) } } }))
  expect(guest.status).toBe(404)
  await expect(t.hub.workspace.mail.press(thread.id, 'ann', t.config.botUserId, { v: 1, hash: hash(1), do: 'send' })).rejects.toMatchObject({ status: 403 })
  expect(await t.hub.workspace.forms.open(t.config.botUserId)).toEqual([])
  const page = await fetch(`${t.hub.localUrl}/hub/workspace/${thread.id}/items/page`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'text/html', 'x-ws-kind': 'html' }, body: '<p>x' })
  expect(page.status).toBe(200)
  expect((await press(thread.id, 'page', 1, 1, 'send'))[0]).toBe(404)
  await thread.setArchived(true)
  expect(await waiting(thread.id)).toEqual([])
  expect((await press(thread.id, 'ann', 1, 1, 'send'))[0]).toBe(409)
  expect(heard).toEqual([])
})

test('a draft that is not whole, or holds a secret, is refused and leaves nothing', async () => {
  const thread = await session('refused')
  const files = async () => (await t.hub.store.db.execute({ sql: 'SELECT id FROM attachments WHERE uploaded_by=?', args: [`workspace:${thread.id}`] })).rows.length
  const secret = `gh${'p_'}${'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'}`
  for (const [more, status] of [[{ hash: 'x' }, 400], [{ to: [] }, 400], [{ to: [{ address: 'Ann <ann@example.test>' }] }, 400], [{ attachments: [{ name: 'a.html', type: 'text/html', data: '' }] }, 400], [{ text: `Use ${secret}` }, 422]] as Array<[object, number]>)
    expect([more, (await bots('PUT', thread.id, 'ann', draft(1, more))).status]).toEqual([more, status])
  expect([await mailOf(thread.id, 'ann'), await files()]).toEqual([undefined, 0])
})
