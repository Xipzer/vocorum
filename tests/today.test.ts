// What got done today (src/today.ts): one line for each thread whose agent ended a run, in the agent's own words, read
// off the chat at each answer. No model writes it and nothing of it is kept.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import { firstLine } from '../src/today.ts'
import type { TodayReply, TodayRun } from '../src/today-types.ts'
import { startDemoBot } from './demo-bot.ts'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, demo: Awaited<ReturnType<typeof startDemoBot>>, owner: TestDevice
const FOOTER = '-# *shop ⋅ main ⋅ 2m 30s ⋅ 31% ⋅ model*', since = Date.now() - 3_600_000
const today = () => owner.json<TodayReply>(`/client/today?since=${since}`)
const row = async (id: string) => (await today()).threads.find((r) => r.id === id)
const thread = (name: string) => demo.kimaki.threads.create({ name }) as Promise<ThreadChannel>
const say = async (to: ThreadChannel, ...lines: string[]) => { const out = []; for (const line of lines) out.push(await to.send(line)); return out }

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  demo = await startDemoBot(t.hub)
  owner = await pairedDevice(t.hub)
}, 30_000)
afterAll(async () => { await demo?.stop(); await t?.cleanup() })

test('the first thing said, as one line', () => {
  expect(firstLine('**The total no longer jumps.** I changed two files.\n\n- one\n- two')).toBe('The total no longer jumps')
  // Too short to say anything by itself: with what follows.
  expect(firstLine('Done. The search keeps its filter after Back. Tests are green.')).toBe('Done. The search keeps its filter after Back')
  // A heading, a table and code are passed over, unless there is nothing else.
  expect(firstLine('## Result\n\n| a | b |\n|---|---|\n\n```ts\nconst x = 1\n```\n\nThe harbour map loads at once, also at 3.5 times the size')).toBe('The harbour map loads at once, also at 3.5 times the size')
  expect(firstLine('## Two crates moved')).toBe('Two crates moved')
  expect(firstLine('- First the fence\n- then the gate')).toBe('First the fence')
  expect(firstLine('1. Speed: the fence is painted in a day\n2. The gate')).toBe('Speed: the fence is painted in a day')
  expect(firstLine('**1. Speed:** the fence is painted in a day')).toBe('Speed: the fence is painted in a day')
  // So are a few words in bold by themselves; a whole sentence in bold is not one.
  expect(firstLine('**To the yard**\n\n**The gate is done:** it closes by itself.')).toBe('The gate is done: it closes by itself')
  expect(firstLine('**The gate closes by itself now**\n\nI oiled it.')).toBe('The gate closes by itself now')
  expect(firstLine('**Both done**')).toBe('Both done')
  expect(firstLine('```\nonly code\n```')).toBe('')
  expect(firstLine(FOOTER)).toBe('')
  // What is behind a spoiler stays there.
  expect(firstLine('The door code is ||4711|| and it works')).not.toContain('4711')
  // Nor is a secret shown that the chat hides: joined to the line above it, its name no longer begins a line.
  expect(firstLine('The key stands in the file\nAPI_TOKEN=harbour22fence9931')).toBe('The key stands in the file API_TOKEN=••••••')
  // Nor a value that only the name above it or before it tells: out of its chat, that name may be left out.
  for (const said of ['**Password**\n\nharbour22fence9931', '## Password\n\nharbour22fence9931', '**Wifi password:** harbour22fence9931', 'The new one is set, password: harbour22fence9931']) expect(firstLine(said), said).not.toContain('harbour')
  // The name above it says more than the hidden value alone.
  expect(firstLine('**Password**\n\nharbour22fence9931')).toBe('Password')
  // Words about a password are no secret.
  expect(firstLine('The password field keeps what was typed')).toBe('The password field keeps what was typed')
  expect(firstLine('word '.repeat(80)).length).toBeLessThanOrEqual(160)
})

test('one line for each thread, its newest run first, and the rest of the day of one thread', async () => {
  expect((await owner.json('/client/state')).features).toContain('today')
  const fence = await thread('Fence and gate'), quiet = await thread('Still at work')
  await say(quiet, '-# ┣ bash _Count the posts_', 'Half of it is painted')
  await say(fence, '-# ┣ bash _Count the posts_', 'All nine posts of the fence stand. The gate is next.', FOOTER)
  expect(await waitFor(() => row(fence.id))).toMatchObject({ title: 'Fence and gate', text: 'All nine posts of the fence stand', project: 'kimaki', runs: 1 })
  const [, , said] = await say(fence, 'I look at the hinges first', '-# ┣ read _hinges.md_', 'The gate hangs and closes by itself', 'It took both hinges', FOOTER)
  const now = await waitFor(async () => { const r = await row(fence.id); return r?.runs === 2 ? r : null })
  // After its last step, not before it; and the press on the line goes to those words.
  expect(now).toMatchObject({ text: 'The gate hangs and closes by itself', message_id: said!.id })
  expect(await row(quiet.id)).toBeUndefined()
  expect((await owner.json<{ runs: TodayRun[] }>(`/client/today/${fence.id}?since=${since}`)).runs.map((r) => r.text)).toEqual(['The gate hangs and closes by itself', 'All nine posts of the fence stand'])
  expect((await today()).threads.map((r) => r.at)).toEqual((await today()).threads.map((r) => r.at).sort((a, b) => b - a))
})

test('the run of a model that tells no limit is told of too, and a line of the agent like it ends none', async () => {
  const shed = await thread('The shed')
  await say(shed, 'The shed has a new door', '-# *Boards ⋅ 5m ⋅ all dry*', 'The shed has a new lock too', '-# *master ⋅ <1s ⋅ one*')
  expect(await waitFor(() => row(shed.id))).toMatchObject({ text: 'The shed has a new door', runs: 1 })
})

test('a run that ended without a word is passed over; an edited or deleted message is never told as it was', async () => {
  const well = await thread('The well')
  const [said] = await say(well, 'The well is deep enough', FOOTER)
  await say(well, '-# ┣ bash _Look again_', FOOTER)
  expect(await waitFor(async () => { const r = await row(well.id); return r?.runs === 2 ? r : null })).toMatchObject({ text: 'The well is deep enough' })
  await said!.edit('The well is nine metres deep')
  expect(await waitFor(async () => { const r = await row(well.id); return r?.text === 'The well is deep enough' ? null : r })).toMatchObject({ text: 'The well is nine metres deep' })
  await said!.delete()
  await waitFor(async () => !(await row(well.id)))
})

test('a prompt that came from another agent is not its own words', async () => {
  const mill = await thread('The mill')
  await say(mill, '-# » **CLI:** please paint the mill\n-# from laptop · thread 123456789012345678 · session ses_abc', 'The mill is white now', FOOTER)
  expect(await waitFor(() => row(mill.id))).toMatchObject({ text: 'The mill is white now' })
  const other = await thread('The other mill')
  await say(other, '-# » **CLI:** please paint the mill', FOOTER)
  await new Promise((r) => setTimeout(r, 300))
  expect(await row(other.id)).toBeUndefined()
})

test('a run whose footer is stored after a later one of another thread is not missed', async () => {
  await today()
  t.hub.today['last'] = String(BigInt(t.hub.today['last']) + (30_000n << 22n))
  const pond = await thread('The pond')
  await say(pond, 'The pond has fish', FOOTER)
  expect(await waitFor(() => row(pond.id))).toMatchObject({ text: 'The pond has fish', runs: 1 })
})

test('what an extension knows to be in place stands for the thread; one that fails takes nothing away', async () => {
  const roof = await thread('The roof')
  await say(roof, 'I believe the roof is on', FOOTER)
  await waitFor(() => row(roof.id))
  const at = Date.now()
  t.hub.extensions.push({ id: 'broken', outcomes: async () => { throw new Error('no') } }, { id: 'yard', outcomes: async () => [{ thread: roof.id, at, text: 'The roof keeps the rain out', state: 'live' }, { thread: '1', at, text: 'nobody may see this chat', state: 'landed' }, { thread: roof.id, at: at - 1, text: 'The gate opens with password: harbour22fence9931', state: 'landed' }] })
  try {
    const all = await today()
    expect(all.threads.find((r) => r.id === roof.id)).toMatchObject({ text: 'The roof keeps the rain out', state: 'live', runs: 3 })
    const told = (await owner.json<{ runs: TodayRun[] }>(`/client/today/${roof.id}?since=${since}`)).runs.map((r) => r.text)
    expect(told.some((text) => text.startsWith('The gate opens'))).toBe(true)
    expect(told.join()).not.toContain('harbour')
    expect(JSON.stringify(all)).not.toContain('nobody may')
  } finally { t.hub.extensions.splice(-2) }
})

test('only of chats the viewer may read, and only with a time that can be', async () => {
  const shed = await thread('The shed')
  await say(shed, 'The shed is dry', FOOTER)
  await waitFor(() => row(shed.id))
  const view = t.hub.access.view.bind(t.hub.access)
  t.hub.access.view = async (id) => { const v = await view(id); return { ...v, listed: new Map([...v.listed].filter(([c]) => c !== shed.id)) } }
  try {
    expect(await row(shed.id)).toBeUndefined()
    expect((await owner.fetch(`/client/today/${shed.id}?since=${since}`)).status).toBe(404)
  } finally { t.hub.access.view = view }
  for (const wrong of ['', '?since=', '?since=x', '?since=-5', `?since=${Date.now() + 90_000}`]) expect((await owner.fetch(`/client/today${wrong}`)).status, wrong).toBe(400)
  // Before the run ended there is nothing; asked for an earlier time again, it is there.
  expect((await owner.json<TodayReply>(`/client/today?since=${Date.now() - 1}`)).threads).toEqual([])
  expect(await row(shed.id)).toBeDefined()
})
