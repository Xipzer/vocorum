// A form an agent leaves beside its thread calls its reader once, as a question in the chat does (src/form-calls.ts).
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { ChannelType, Client, GatewayIntentBits, type ButtonInteraction, type CategoryChannel, type Interaction, type TextChannel, type ThreadChannel } from 'discord.js'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { OpenForm } from '../src/form-types.ts'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

const machine = 'fixture-runner'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, bot: Client<true>, token: string, peer: string, parent: TextChannel

const ask = (id: string, more: object = {}) => ({ id, title: `Question ${id}`, choices: [{ label: 'Yes' }, { label: 'No' }], ...more })
const form = (...ids: string[]) => ({ title: 'Where things stand', sections: [...(ids.length ? [{ title: 'Needs you', items: ids.map((id) => ask(id)) }] : []), { title: 'Done', items: [{ id: 'fact', title: 'Nothing to answer' }] }] })
const call = (method: string, thread: string, rest: string, body: string, headers: Record<string, string> = {}, credential = token) =>
  fetch(`${t.hub.localUrl}/hub/workspace/${thread}/items/${rest}`, { method, headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json', ...headers }, body })
const publish = async (thread: string, id: string, briefing: object) => {
  const response = await call('PUT', thread, id, JSON.stringify(briefing), { 'x-ws-kind': 'briefing' })
  expect(response.status).toBe(200)
}
const settle = (thread: string, id: string, body: object, credential = token) => call('POST', thread, `${id}/form`, JSON.stringify(body), {}, credential)
const waiting = async (device = owner) => ((await device.json('/client/state')) as { forms: OpenForm[] }).forms
const send = (thread: string, id: string, v: number, picks: object, answers: object[]) => owner.fetch(`/client/threads/${thread}/workspace/${id}/actions`, { method: 'POST', json: { v, name: 'briefing', data: { briefing: 'briefing', picks, answers, text: 'Answers' } } })
const dismiss = (thread: string, id: string, v: number, dismissed: boolean, device = owner) => device.fetch(`/client/threads/${thread}/workspace/${id}/form`, { method: 'POST', json: { v, dismissed } })

async function session(name: string) {
  const thread = (await parent.threads.create({ name })) as ThreadChannel
  await thread.send('Working on it')
  await waitFor(() => t.hub.sessions.summaryOf(thread.id)?.machine === machine)
  return thread
}

beforeAll(async () => {
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-form-calls-peers-fixture'))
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
  bot.on('interactionCreate', (i: Interaction) => { if (i.isButton()) void (i as ButtonInteraction).deferUpdate() })
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = (await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })) as CategoryChannel
  parent = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
})
afterAll(async () => {
  await bot?.destroy()
  if (t) await t.cleanup()
  vi.unstubAllEnvs()
})

// What goes out, after every check that can hold it back.
type Alert = { kind: string; title: string; body: string; tag: string; url: string; channel_id: string; message_id: string | null }
let sent: Alert[] = []
beforeEach(() => {
  sent = []
  t.hub.workspace.calls.waitMs = 300
  vi.spyOn(t.hub.notifications as unknown as { handoff: (alert: Alert, only: unknown, routes: unknown, how?: { silent?: boolean }) => Promise<object> }, 'handoff').mockImplementation(async (alert, _only, _routes, how) => {
    if (!how?.silent) sent.push(alert)
    return { sent: 1, failed: 0 }
  })
})
afterEach(() => vi.restoreAllMocks())
const set = (chat: string, setting: Parameters<typeof t.hub.store.setNotificationSetting>[2]) => t.hub.store.setNotificationSetting(t.config.ownerUserId, chat, setting)
const over = async () => { await new Promise((r) => setTimeout(r, 700)); await t.hub.notifications.flush() }
const hasQuestions = () => sent.filter((a) => a.tag.startsWith('form '))

test('one alert, a minute after it was left, that leads to it; a newer version calls nobody again', async () => {
  const thread = await session('The harbour plan')
  await publish(thread.id, 'plan', form('a', 'b', 'c'))
  expect(sent).toEqual([])
  await over()
  expect(sent).toEqual([expect.objectContaining({ kind: 'needs_you', title: 'Needs you: The harbour plan (Fixture-runner)', body: 'Where things stand · 3 questions', message_id: null, channel_id: thread.id, tag: `form ${thread.id} plan`, url: `/#/c/${thread.id}?w=plan` })])
  await publish(thread.id, 'plan', form('a', 'b', 'c', 'd'))
  await over()
  expect(sent).toHaveLength(1)
  // Another one beside the same thread is another thing, also right behind the first.
  await publish(thread.id, 'second', form('a'))
  await over()
  expect(sent.map((a) => a.body)).toEqual(['Where things stand · 3 questions', 'Where things stand · 1 question'])
  // One that asks nothing calls nobody.
  await publish(thread.id, 'third', form())
  await over()
  expect(sent).toHaveLength(2)
})

test('a version that came within the minute is the one that is told', async () => {
  const thread = await session('Two at once')
  await publish(thread.id, 'plan', form('a'))
  await publish(thread.id, 'plan', form('a', 'b'))
  await over()
  expect(hasQuestions().map((a) => a.body)).toEqual(['Where things stand · 2 questions'])
})

test('nobody is called who knows of it: named in the thread since, opened, dismissed, sent or no longer needed', async () => {
  const named = await session('Named'), opened = await session('Opened'), away = await session('Dismissed'), done = await session('Not needed'), asked = await session('Asked as well')
  await publish(named.id, 'plan', form('a'))
  await named.send(`<@${t.config.ownerUserId}> have a look`)
  await publish(opened.id, 'plan', form('a'))
  expect((await owner.fetch(`/client/threads/${opened.id}/workspace/plan/seen`, { method: 'POST', json: { v: 1 } })).status).toBe(200)
  await publish(away.id, 'plan', form('a'))
  expect((await dismiss(away.id, 'plan', 1, true)).status).toBe(200)
  await publish(done.id, 'plan', form('a'))
  expect((await settle(done.id, 'plan', { state: 'closed', why: 'not needed' })).status).toBe(200)
  await asked.send('**Question:** Shall it go up tonight?')
  await waitFor(() => t.hub.sessions.summaryOf(asked.id)?.state === 'waiting')
  await publish(asked.id, 'plan', form('a'))
  await over()
  expect(hasQuestions()).toEqual([])
})

test('a question he left open long before does not keep it quiet', async () => {
  const thread = await session('Still open')
  await thread.send('**Question:** Which colour for the shed?')
  await waitFor(() => t.hub.sessions.summaryOf(thread.id)?.state === 'waiting')
  // Longer than the wait of this file.
  await new Promise((r) => setTimeout(r, 900))
  await publish(thread.id, 'plan', form('a'))
  await over()
  expect(hasQuestions().map((a) => a.channel_id)).toEqual([thread.id])
})

test('asked to look, with nobody called by it, he is called; where he is told of every message, the card did', async () => {
  const quiet = await session('Shown'), loud = await session('Shown where all is told')
  await set(loud.id, { level: 'all', muted_until: null })
  for (const thread of [quiet, loud]) expect((await call('PUT', thread.id, 'plan', JSON.stringify(form('a')), { 'x-ws-kind': 'briefing', 'x-ws-show': '1' })).status).toBe(200)
  await over()
  expect(hasQuestions().map((a) => a.channel_id)).toEqual([quiet.id])
})

test('his settings hold for it as for a question: through a mute, not where he wants nothing, nor in Do Not Disturb', async () => {
  const muted = await session('Muted'), nothing = await session('Nothing'), dnd = await session('Quiet hours')
  await set(muted.id, { level: null, muted_until: Date.now() + 3_600_000 })
  await set(nothing.id, { level: 'nothing', muted_until: null })
  for (const thread of [muted, nothing]) await publish(thread.id, 'plan', form('a'))
  await over()
  expect(hasQuestions().map((a) => a.channel_id)).toEqual([muted.id])
  vi.spyOn(t.hub.presence, 'doNotDisturb').mockReturnValue(true)
  await publish(dnd.id, 'plan', form('a'))
  await over()
  expect(hasQuestions()).toHaveLength(1)
})

test('left just before the hub started anew, it is still told, once; from long before it is not', async () => {
  const thread = await session('Over a restart'), old = await session('Long ago'), { calls } = t.hub.workspace
  calls.waitMs = 60_000
  for (const chat of [thread, old]) await publish(chat.id, 'plan', form('a'))
  await t.hub.store.db.execute({ sql: 'UPDATE workspace_form_calls SET at = at - 7200000 WHERE thread = ?', args: [old.id] })
  calls.stop()
  calls.waitMs = 100
  await calls.start()
  await over()
  expect(hasQuestions().map((a) => a.channel_id)).toEqual([thread.id])
  await calls.start()
  await over()
  expect(hasQuestions()).toHaveLength(1)
})

test('an alert a device is still owed is told while the form waits, and no more once it was answered', async () => {
  const thread = await session('Owed'), about = `form ${thread.id} plan`
  await publish(thread.id, 'plan', form('a', 'b'))
  const owed = { id: 'x', key: 'k', userId: t.config.ownerUserId, kind: 'needs_you' as const, channelId: thread.id, about, at: Date.now() }
  expect(await t.hub.notifications.again(owed)).toMatchObject({ tag: about, body: 'Where things stand · 2 questions' })
  expect((await dismiss(thread.id, 'plan', 1, true)).status).toBe(200)
  expect(await t.hub.notifications.again(owed)).toBeNull()
  expect((await waiting()).some((f) => f.thread_id === thread.id)).toBe(false)
})

test('an email draft calls once too, and says nothing of its words', async () => {
  const thread = await session('Letters')
  const draft = { hash: 'a'.repeat(64), mailbox: 'home', from: 'me@example.com', to: [{ address: 'ann@example.com' }], subject: 'The keys', text: 'They are under the mat.' }
  const response = await call('PUT', thread.id, 'ann', JSON.stringify(draft), { 'x-ws-kind': 'email' })
  expect(response.status, await response.clone().text()).toBe(200)
  await over()
  expect(hasQuestions().map((a) => a.body)).toEqual(['An email draft waits for you'])
  expect(JSON.stringify(sent)).not.toMatch(/keys|mat|ann@/)
})
