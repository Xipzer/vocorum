// The hub ends without a word after any one of its writes while the person does each of these things (tests/hard-stop-kit.ts).
// A round tries some of the places, another ones each time; the night all of them. HARD_ONLY=<name> HARD_ALL=1 HARD_LOG=<file>.
import fs from 'node:fs'
import { beforeAll, afterAll, describe, expect, test } from 'vitest'
import { SoftAuthenticator } from './authenticator.ts'
import { inTurn } from './helpers.ts'
import { built, peace, stopped, world, type Ask, type Deed, type World } from './hard-stop-kit.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const FILE = Buffer.alloc(300_000, 'tide and pier ')
const SOON = () => Date.now() + 3_600_000
let w: World
type Body = (w: World, run: Record<string, any>) => unknown
const put = (path: string, json?: Body): Deed['do'] => (ask, w, run) => ask('PUT', fill(path, w), json?.(w, run) ?? {})
const post = (path: string, json?: Body): Deed['do'] => (ask, w, run) => ask('POST', fill(path, w), json?.(w, run) ?? {})
const patch = (path: string, json: Body): Deed['do'] => (ask, w, run) => ask('PATCH', fill(path, w), json(w, run))
const gone = (path: string): Deed['do'] => (ask, w) => ask('DELETE', fill(path, w))
const fill = (path: string, w: World) => path.replace(/:(\w+)/g, (_, name: string) => (name === 'home' ? w.home : String(w.ids[name] ?? `:${name}`)))
// Asked again where it stands, as the app does: it is the same file as long as it knows the upload.
const inParts = async (ask: Ask, _: World, run: Record<string, any>) => {
  if (!run['sent']) {
    const { id, have } = await ask('POST', `/client/uploads/parts?key=box:tray-one&size=${FILE.length}`, undefined, { 'x-filename': 'harbour.txt', 'content-type': 'text/plain', 'x-size': String(FILE.length), 'x-upload-key': 'box:tray-one' })
    let at = have as number
    while (at < FILE.length) at = (await ask('PUT', `/client/uploads/parts/${id}?at=${at}`, FILE.subarray(at, at + 150_000), { 'content-type': 'application/octet-stream' })).have
    run['sent'] = id
  }
  return ask('POST', `/client/uploads/parts/${run['sent']}/done`)
}

const DEEDS: Deed[] = [
  { name: 'sends a message', again: 'same', do: post('/client/channels/:general/messages', () => ({ content: 'The tide is in', nonce: 'one', enforce_nonce: true })) },
  { name: 'sends a message in a thread', again: 'same', do: post('/client/channels/:thread/messages', () => ({ content: 'Look at the pier', nonce: 'two', enforce_nonce: true })) },
  { name: 'answers a message and mentions somebody', again: 'same', do: post('/client/channels/:general/messages', (w) => ({ content: `<@${w.ids['mate']}> yes`, nonce: 'three', enforce_nonce: true, message_reference: { message_id: w.ids['said'] } })) },
  { name: 'forwards a message', again: 'same', do: post('/client/channels/:other/messages', (w) => ({ message_reference: { type: 1, channel_id: w.ids['general'], message_id: w.ids['said'] }, nonce: 'four', enforce_nonce: true })) },
  // The search writes what changed a second later: in peace too it is to have done so.
  { name: 'edits a message', again: 'once', settle: 2500, do: patch('/client/channels/:general/messages/:own', () => ({ content: 'The tide is out', edited_timestamp: null })) },
  { name: 'deletes a message', again: 'once', settle: 2500, do: gone('/client/channels/:general/messages/:own') },
  { name: 'deletes several', again: 'once', settle: 2500, do: post('/client/channels/:general/messages/bulk-delete', (w) => ({ message_ids: [w.ids['own'], w.ids['own2']] })) },
  { name: 'reacts', again: 'same', do: put('/client/channels/:general/messages/:said/reactions/%F0%9F%91%8D') },
  { name: 'pins a message', again: 'same', settle: 2500, do: put('/client/channels/:general/pins/:said') },
  { name: 'keeps a message', again: 'same', do: put('/client/bookmarks/:general/:said') },
  { name: 'votes', again: 'same', do: put('/client/channels/:general/messages/:poll/poll', () => ({ answers: [1] })) },
  { name: 'begins a thread at a message', again: 'same', do: post('/client/channels/:general/messages/:own/threads', () => ({ name: 'About the tide' })) },
  { name: 'posts in a forum', again: 'same', do: post('/client/channels/:forum/threads', () => ({ name: 'Lamps', content: 'Which lamp is out?', attempt: 'attempt-forum-post-01' })) },
  { name: 'renames a thread', again: 'same', do: patch('/client/channels/:thread', () => ({ name: 'Pier four' })) },
  { name: 'archives a thread', again: 'same', do: patch('/client/channels/:thread', () => ({ archived: true })) },
  { name: 'reads a chat', again: 'same', do: put('/client/read', (w) => ({ read: { [w.ids['general']]: w.ids['said'] } })) },
  { name: 'mutes a channel', again: 'same', do: put('/client/notifications/:general', () => ({ level: 'nothing', muted_until: null })) },
  { name: 'moves a favourite up', again: 'once', do: put('/client/favourites', (w) => ({ order: [...w.ids['pinned']].reverse(), previous: w.ids['pinned'] })) },
  { name: 'reminds himself', again: 'same', do: post('/client/schedules', (w) => ({ kind: 'reminder', channel_id: w.ids['general'], message_id: w.ids['said'], at: w.ids['later'], attempt: 'attempt-reminder-0001' })) },
  { name: 'schedules a message', again: 'same', do: post('/client/schedules', (w) => ({ kind: 'message', channel_id: w.ids['general'], content: 'Good morning', at: w.ids['later'], attempt: 'attempt-schedule-0001' })) },
  { name: 'has a message for later sent', again: 'same', settle: 6000, do: post('/client/schedules', (w, run) => ({ kind: 'message', channel_id: w.ids['general'], content: 'It is time', at: (run['at'] ??= Date.now() + 1500), attempt: 'attempt-schedule-0002' })) },
  { name: 'is reminded', again: 'same', settle: 6000, do: post('/client/schedules', (w, run) => ({ kind: 'reminder', channel_id: w.ids['general'], message_id: w.ids['said'], at: (run['at'] ??= Date.now() + 1500), attempt: 'attempt-reminder-0002' })) },
  { name: 'makes a server', again: 'same', do: post('/client/guilds', () => ({ name: 'Lighthouse', attempt: 'attempt-server-000001' })) },
  { name: 'makes a channel', again: 'same', do: post('/client/guilds/:home/channels', () => ({ name: 'lamps', type: 0, attempt: 'attempt-channel-00001' })) },
  { name: 'renames a channel', again: 'once', do: patch('/client/channels/:other/settings', () => ({ name: 'maps' })) },
  { name: 'moves channels', again: 'once', do: patch('/client/guilds/:home/channels', (w) => [{ id: w.ids['other'], position: 0 }, { id: w.ids['general'], position: 1 }, { id: w.ids['forum'], position: 2 }]) },
  { name: 'deletes a channel with its threads', again: 'once', do: gone('/client/channels/:general') },
  { name: 'makes a role', again: 'once', do: post('/client/guilds/:home/roles', () => ({ name: 'Keepers', color: 255 })) },
  { name: 'moves roles', again: 'once', do: patch('/client/guilds/:home/roles', (w) => [{ id: w.ids['role'], position: 2 }, { id: w.ids['role2'], position: 1 }]) },
  { name: 'gives a role', again: 'once', do: put('/client/guilds/:home/members/:mate/roles', (w) => ({ roles: [w.ids['role']] })) },
  { name: 'deletes a role', again: 'once', do: gone('/client/guilds/:home/roles/:role') },
  { name: 'removes a member', again: 'once', stays: /^\+ hub.discord_imported/, do: gone('/client/guilds/:home/members/:mate') },
  { name: 'invites somebody', again: 'once', stays: /^\+ hub.(discord_imported|pairings)/, do: post('/client/guilds/:home/invites', () => ({ username: 'robin' })) },
  { name: 'changes his picture', again: 'once', do: (ask) => ask('PUT', '/client/me/avatar', PNG, { 'content-type': 'image/png' }) },
  { name: 'changes his status', again: 'same', do: patch('/client/me', () => ({ bio: 'At the harbour', status: 'idle' })) },
  { name: 'saves a secret', again: 'once', do: post('/client/secrets', () => ({ name: 'LAMP_KEY', value: 'made-up', machines: ['laptop'] })) },
  { name: 'sends a file in parts', again: 'same', do: inParts },
  { name: 'sends a file, and a message with it', again: 'same', do: async (ask, w, run) => {
    const { id } = await inParts(ask, w, run)
    return ask('POST', `/client/channels/${w.ids['general']}/messages`, { content: 'The map', nonce: 'five', enforce_nonce: true, attachmentIds: [id] })
  } },
  // The hub sends it by itself once the file is whole.
  { name: 'has a message sent once its file is up', again: 'same', settle: 2500, do: async (ask, w, run) => {
    run['waits'] ??= await ask('POST', fill('/client/channels/:general/messages/when-uploaded', w), { content: 'The chart', nonce: 'seven', enforce_nonce: true, attachmentIds: ['box:tray-one'] })
    return inParts(ask, w, run)
  } },
  // A copy from Discord goes over the same things again and again.
  { name: 'a server comes over from Discord', again: 'same', do: async (ask, w) => {
    const put = (path: string, json: unknown) => ask('PUT', `/hub/mirror${path}`, json, { authorization: `Bot ${w.bot}` })
    const guild_id = '940000000000000001', channel_id = '940000000000000002', thread = '940000000000000003', author = { id: '940000000000000009', username: 'sam' }
    await put(`/guilds/${guild_id}`, { name: 'Side projects' })
    await put(`/channels/${channel_id}`, { guild_id, type: 0, name: 'project' })
    await put(`/channels/${thread}`, { guild_id, type: 11, name: 'Fix the footer', parent_id: channel_id, owner_id: author.id })
    await put('/messages/950000000000000001', { channel_id: thread, author, content: 'Who has the plan?', timestamp: '2026-11-24T10:00:00.000Z' })
    await put('/messages/950000000000000002', { channel_id: thread, author, content: 'I do', timestamp: '2026-11-24T10:00:01.000Z', edited_timestamp: '2026-11-24T10:01:00.000Z' })
  } },
  { name: 'removes a server', again: 'once', do: (ask, w, run) => ask('DELETE', `/admin/guilds/${w.ids['garden']}`, undefined, { authorization: `Bearer ${fs.readFileSync(`${run['dir']}/admin-token`, 'utf8').trim()}` }) },
  // The code is spent, or the phone comes in with the key it had made for it.
  { name: 'adds a phone with a code', again: 'same', do: async (ask, w, run) => {
    const key: SoftAuthenticator = (run['key'] ??= new SoftAuthenticator()), at = run['origin']
    try {
      const { challengeId, options } = await ask('POST', '/client/auth/register/options', { code: w.ids['code'] })
      return await ask('POST', '/client/auth/register/verify', { challengeId, response: key.register(options, at) })
    } catch (error) {
      if (!(error as { status?: number }).status) throw error
      const { challengeId, options } = await ask('POST', '/client/auth/login/options', {})
      return ask('POST', '/client/auth/login/verify', { challengeId, response: key.authenticate(options, at) })
    }
  } },
  ...([
    ['answers', 'POST', () => '/api/v10/channels/:general/messages', { content: 'Done', nonce: 'bot-one', enforce_nonce: true }, 'same'],
    ['writes on', 'PATCH', () => '/api/v10/channels/:general/messages/:answer', { content: 'Working, still' }, 'same'],
    ['begins a thread', 'POST', () => '/api/v10/channels/:general/threads', { name: 'Harbour work', type: 11 }, 'once'],
    ['renames its thread', 'PATCH', () => '/api/v10/channels/:thread', { name: 'Pier five' }, 'same'],
    ['deletes its message', 'DELETE', () => '/api/v10/channels/:general/messages/:answer', undefined, 'once'],
    ['reacts', 'PUT', () => '/api/v10/channels/:general/messages/:said/reactions/%F0%9F%91%8D/@me', {}, 'same'],
    ['adds somebody to a thread', 'PUT', () => '/api/v10/channels/:thread/thread-members/:mate', {}, 'same'],
  ] as const).map(([what, method, path, json, again]): Deed => ({ name: `an agent ${what}`, again, do: (ask, w) => ask(method, fill(path(), w), json, { authorization: `Bot ${w.bot}` }) })),
  { name: 'writes to somebody for the first time', again: 'same', do: async (ask, w) => {
    const { id } = await ask('POST', '/client/dms', { recipient_id: w.ids['mate'] })
    return ask('POST', `/client/channels/${id}/messages`, { content: 'Hello', nonce: 'six', enforce_nonce: true })
  } },
]

const ONLY = process.env['HARD_ONLY'], LOG = process.env['HARD_LOG'], ALL = process.env['HARD_ALL'] === '1'
const log = (line: string) => { if (LOG) fs.appendFileSync(LOG, `${line}\n`) }

describe.skipIf(!built)('the hub ends in the middle, and all is there once', () => {
  beforeAll(async () => {
    w = await world(async (ask, hub, w) => {
      const make = (name: string, type: number) => ask('POST', `/client/guilds/${w.home}/channels`, { name, type }).then((c) => c.id as string)
      const general = (await ask('GET', '/client/state')).channels.find((c: { name: string }) => c.name === 'general').id as string
      const other = await make('other', 0), forum = await make('questions', 15)
      const say = (channel: string, content: string) => ask('POST', `/client/channels/${channel}/messages`, { content }).then((m) => m.id as string)
      const mate = await hub.twin.createUser({ username: 'mate' })
      await hub.twin.addGuildMember({ userId: mate, guildId: w.home })
      const own = await say(general, 'The tide is low'), own2 = await say(general, 'The lamp is on')
      const begun = await say(general, 'Pier')
      const thread = (await ask('POST', `/client/channels/${general}/messages/${begun}/threads`, { name: 'Pier' })).id
      await say(thread, 'First')
      const said = (await hub.twin.simulateUserMessage({ channelId: general, userId: mate, content: 'Who has the key?' })).id
      const poll = (await hub.twin.simulateUserMessage({ channelId: general, userId: mate, content: '', extra: { poll: { question: { text: 'Which pier?' }, answers: [{ answer_id: 1, poll_media: { text: 'One' } }, { answer_id: 2, poll_media: { text: 'Two' } }], expiry: null } } })).id
      const answer = (await hub.twin.simulateUserMessage({ channelId: general, userId: hub.options.config.botUserId, content: 'Working' })).id
      const role = (await ask('POST', `/client/guilds/${w.home}/roles`, { name: 'Pilots' })).id, role2 = (await ask('POST', `/client/guilds/${w.home}/roles`, { name: 'Crew' })).id
      for (const id of [general, other]) await ask('PUT', `/client/favourites/${id}`)
      const pinned = (await ask('GET', '/client/state')).favourites.map((f: { channel_id?: string } | string) => (typeof f === 'string' ? f : f.channel_id))
      const garden = (await ask('POST', '/client/guilds', { name: 'Garden' })).id
      const beds = (await ask('POST', `/client/guilds/${garden}/channels`, { name: 'beds', type: 0 })).id
      const row = await say(beds, 'Sown')
      await say((await ask('POST', `/client/channels/${beds}/messages/${row}/threads`, { name: 'Sown' })).id, 'And watered')
      const code = await hub.store.createPairing('new phone', { ttlMs: 7_200_000 })
      return { answer, pinned, garden, code, general, other, forum, mate, own, own2, thread, said, poll, role, role2, later: SOON() }
    })
  }, 60_000)
  afterAll(() => { if (w) fs.rmSync(w.root, { recursive: true, force: true, maxRetries: 5 }) })

  const deeds = DEEDS.filter((d) => !ONLY || d.name.includes(ONLY))
  test.concurrent.each(ALL || ONLY ? deeds : inTurn(deeds, 6))('$name', async (deed) => {
    const was = await peace(w, deed), found: string[] = []
    log(`== ${deed.name}: ${was.steps.length} writes`)
    if (process.env['HARD_STEPS']) for (const [i, s] of was.steps.entries()) log(`   ${i + 1} ${s}`)
    const places = Array.from({ length: was.steps.length }, (_, i) => i + 1)
    for (const at of ALL ? places : inTurn(places, 4)) {
      const faults = await stopped(w, deed, was, at)
      if (faults.length) { found.push(`${deed.name}, after write ${at} (${was.steps[at - 1]}):\n  ${faults.join('\n  ')}`); log(found.at(-1)!) }
    }
    expect(found, found.join('\n')).toEqual([])
  }, 1_800_000)
})
