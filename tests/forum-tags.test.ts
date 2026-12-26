// Forum tags as on Discord: a bot sets a forum's available_tags and makes a post with
// applied_tags; people see them in /client/state; moderated tags need Manage Threads.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { ChannelType, Client, GatewayIntentBits, type ForumChannel, type Guild } from 'discord.js'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let owner: TestDevice
let robin: TestDevice
let guild: Guild

beforeAll(async () => {
  t = await startTestHub()
  const minted = await t.hub.store.addBot('desktop')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  guild = await bot.guilds.fetch(t.config.guildId)
  owner = await pairedDevice(t.hub)
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'robin' } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'robin@example.test' })
  await t.hub.reload()
  robin = new TestDevice(t.hub, { 'tailscale-user-login': 'robin@example.test' })
  await robin.pair(invite.code)
})

afterAll(async () => {
  await bot.destroy()
  await t.cleanup()
})

const state = (device: TestDevice) => device.json('/client/state')

test('a bot sets a forum\'s tags and posts with tags; people see them', async () => {
  const forum = (await guild.channels.create({ name: 'ideas', type: ChannelType.GuildForum, availableTags: [{ name: 'bug', emoji: { id: null, name: '🐛' } }] })) as ForumChannel
  expect(forum.availableTags.map((tag) => tag.name)).toEqual(['bug'])
  const bug = forum.availableTags[0]!.id
  await forum.setAvailableTags([...forum.availableTags, { name: 'feature' }, { name: 'staff pick', moderated: true }])
  expect(forum.availableTags.map((tag) => [tag.name, tag.moderated])).toEqual([['bug', false], ['feature', false], ['staff pick', true]])
  // A tag keeps its id when the list is saved again.
  expect(forum.availableTags[0]!.id).toBe(bug)
  const feature = forum.availableTags[1]!.id

  const post = await forum.threads.create({ name: 'Crash on start', message: { content: 'It crashes when I open it' }, appliedTags: [bug] })
  expect(post.appliedTags).toEqual([bug])
  // The opening message has the post's id, as on Discord.
  expect((await post.fetchStarterMessage())?.content).toBe('It crashes when I open it')
  await post.setAppliedTags([bug, feature])
  expect(post.appliedTags).toEqual([bug, feature])

  const seen = await waitFor(async () => {
    const s = await state(owner)
    const p = s.threads.find((c: { id: string }) => c.id === post.id)
    return p?.applied_tags?.length === 2 ? { s, p } : null
  })
  expect(seen.s.channels.find((c: { id: string }) => c.id === forum.id).available_tags).toEqual([
    { id: bug, name: 'bug', moderated: false, emoji_id: null, emoji_name: '🐛' },
    { id: feature, name: 'feature', moderated: false, emoji_id: null, emoji_name: null },
    expect.objectContaining({ name: 'staff pick', moderated: true }),
  ])
  expect(seen.p.applied_tags).toEqual([bug, feature])
  const { messages } = await owner.json(`/client/channels/${post.id}/messages`)
  expect(messages[0]).toMatchObject({ id: post.id, content: 'It crashes when I open it' })

  // Discord's limits: tags must be the forum's, at most 5 on a post and 20 on a forum.
  await expect(post.setAppliedTags(['123'])).rejects.toThrow()
  await expect(forum.setAvailableTags(Array.from({ length: 21 }, (_, i) => ({ name: `t${i}` })))).rejects.toThrow()
})

test('only people with Manage Threads apply a moderated tag; only Manage Channels edits the tags', async () => {
  const forum = (await guild.channels.create({ name: 'help', type: ChannelType.GuildForum, availableTags: [{ name: 'question' }, { name: 'answered', moderated: true }] })) as ForumChannel
  const [question, answered] = forum.availableTags.map((tag) => tag.id) as [string, string]
  const post = (body: object) => robin.fetch(`/client/channels/${forum.id}/threads`, { method: 'POST', json: { name: 'How do I start?', content: 'Where is the guide?', ...body } })

  expect((await post({ applied_tags: [answered] })).status).toBe(403)
  expect((await post({ applied_tags: ['42'] })).status).toBe(400)
  const made: any = await (await post({ applied_tags: [question] })).json()
  expect(made.thread.applied_tags).toEqual([question])
  const patch = (device: TestDevice, id: string, body: object) => device.fetch(`/client/channels/${id}/settings`, { method: 'PATCH', json: body })
  // Robin owns the post: other tags yes, the moderated one no.
  expect((await patch(robin, made.thread.id, { applied_tags: [question, answered] })).status).toBe(403)
  expect((await patch(robin, made.thread.id, { applied_tags: [] })).status).toBe(200)
  // The owner (Manage Threads) marks it answered; Robin may not take that off.
  expect(await (await patch(owner, made.thread.id, { applied_tags: [answered] })).json()).toMatchObject({ applied_tags: [answered] })
  expect((await patch(robin, made.thread.id, { applied_tags: [] })).status).toBe(403)
  expect((await patch(robin, made.thread.id, { applied_tags: [answered, question] })).status).toBe(200)

  // Editing the forum's tags needs Manage Channels.
  expect((await patch(robin, forum.id, { available_tags: [{ name: 'mine' }] })).status).toBe(403)
  const edited: any = await (await patch(owner, forum.id, { available_tags: [{ id: question, name: 'questions', emoji_name: '❓' }, { name: 'idea' }] })).json()
  expect(edited.available_tags).toEqual([{ id: question, name: 'questions', moderated: false, emoji_id: null, emoji_name: '❓' }, expect.objectContaining({ name: 'idea', moderated: false })])
  await waitFor(() => forum.availableTags.length === 2 && forum.availableTags[0]!.name === 'questions')
})

test('a bot starts a post with files, with words or without; the files are on its first message', async () => {
  const forum = (await guild.channels.create({ name: 'pictures', type: ChannelType.GuildForum })) as ForumChannel
  const notes = Buffer.from('what we saw')
  const post = await forum.threads.create({ name: 'The harbour', message: { content: 'From this morning', files: [{ attachment: notes, name: 'notes.txt', description: 'Notes' }] } })
  const first = (await post.fetchStarterMessage())!
  expect(first.content).toBe('From this morning')
  expect(first.attachments.map((file) => [file.name, file.size, file.description])).toEqual([['notes.txt', notes.length, 'Notes']])
  const said = (await owner.json(`/client/channels/${post.id}/messages`)).messages.find((m: { id: string }) => m.id === post.id)
  expect(await (await owner.fetch(new URL(said.attachments[0].url, 'http://hub').pathname)).text()).toBe('what we saw')
  const bare = await forum.threads.create({ name: 'Only a file', message: { files: [{ attachment: notes, name: 'notes.txt' }] } })
  expect((await bare.fetchStarterMessage())!.attachments.size).toBe(1)
  await expect(forum.threads.create({ name: 'Nothing', message: { content: ' ' } })).rejects.toThrow(/first message/)
  const other = { name: 'Nothing', message: {} }
  await expect(guild.client.rest.post(`/channels/${forum.id}/threads`, { body: other, files: [{ key: 'picture', name: 'notes.txt', data: notes }] })).rejects.toThrow(/first message/)
})
