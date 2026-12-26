// Code by ~Xipzer
import { afterAll, beforeAll, expect, test } from 'vitest'
import { AttachmentBuilder, Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { ftsExpression, parseQuery, SearchIndex, snippet } from '../src/search.ts'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let phone: TestDevice
let general: TextChannel

beforeAll(async () => {
  t = await startTestHub()
  const minted = await t.hub.store.addBot('laptop')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  phone = await pairedDevice(t.hub)
  const state = await phone.json('/client/state')
  general = (await bot.channels.fetch(state.channels.find((c: { name: string }) => c.name === 'general').id)) as TextChannel
})

afterAll(async () => {
  await bot.destroy()
  await t.cleanup()
})

const search = async (q: string) => {
  await t.hub.search.flush()
  return phone.json(`/client/search?q=${encodeURIComponent(q)}`)
}

test('query parsing', () => {
  const query = parseQuery('footer "short turns" from:Kimaki in:#general has:file before:2026-12-01 mentions:me')
  expect(query).toMatchObject({ text: ['footer'], phrases: ['short turns'], from: ['kimaki'], in: ['general'], has: ['file'], mentionsMe: true })
  expect(query.before).toBe(Date.parse('2026-12-01T00:00:00Z'))
  expect(ftsExpression(query)).toBe('"footer"* AND "short turns"')

  for (const query of ['during:+275760-09-13', 'before:-271821-04-20', 'after:+275760-09-13']) expect(parseQuery(query, 'Europe/London')).toMatchObject({ before: null, after: null })
  const day = parseQuery('during:2026-03-29', 'Europe/London')
  expect([day.after, day.before]).toEqual([Date.parse('2026-03-29T00:00:00Z'), Date.parse('2026-03-29T23:00:00Z')])
  expect(parseQuery('after:2026-07-01', 'Europe/London').after).toBe(Date.parse('2026-07-01T23:00:00Z'))
  expect(parseQuery('before:2026-07-01', 'America/New_York').before).toBe(Date.parse('2026-07-01T04:00:00Z'))
  expect(ftsExpression(parseQuery('a"); DROP TABLE x; --'))).toBe('"a"* AND "DROP"* AND "TABLE"* AND "x"*')
})

test('search finds text, phrases, components and files, with filters, and follows edits and deletes', async () => {
  const thread = await general.threads.create({ name: 'Footer fix' })
  const answer = await thread.send('The reducer skipped turns with no text, so the footer went missing.')
  await general.send({ flags: 1 << 15, components: [{ type: 17, accent_color: 0xf59e0b, components: [{ type: 10, content: 'Deploy of kimaki.dev failed: timeout' }] }] } as never)
  await general.send({ content: 'diagram', files: [new AttachmentBuilder(Buffer.from('png'), { name: 'architecture-flow.png' })] })
  await general.send({ content: 'notes', files: [new AttachmentBuilder(Buffer.from('notes'), { name: 'release-notes.pdf' })] })
  await general.send({ content: 'demo', files: [new AttachmentBuilder(Buffer.from('mp4'), { name: 'walkthrough.mp4' })] })
  await phone.json(`/client/channels/${general.id}/messages`, { method: 'POST', json: { content: 'why is the footer missing?' } })

  expect((await search('footer')).total).toBe(2)

  const local = (zone: string, at: number) => new Date(at + (zone === 'Pacific/Kiritimati' ? 14 : 0) * 3_600_000).toISOString().slice(0, 10)
  for (const zone of ['Pacific/Kiritimati', 'Nowhere/Else']) {
    const { total } = await phone.json(`/client/search?q=${encodeURIComponent(`footer during:${local(zone, Date.now())}`)}&zone=${encodeURIComponent(zone)}`)
    expect(total).toBe(2)
  }
  expect((await search('foot')).total).toBe(2)
  const phrase = await search('"no text"')
  expect(phrase.results.map((r: { message: { id: string } }) => r.message.id)).toEqual([answer.id])
  expect(phrase.results[0].channel).toMatchObject({ id: thread.id, name: 'Footer fix', parent_id: general.id })
  expect(phrase.results[0].snippet).toContain('**no text**')
  expect((await search('deploy timeout')).total).toBe(1)
  expect((await search('architecture')).total).toBe(1)

  expect((await search('has:file')).results.map((r: { message: { content: string } }) => r.message.content)).toEqual(['notes'])
  expect((await search('has:image')).results.map((r: { message: { content: string } }) => r.message.content)).toEqual(['diagram'])
  expect((await search('has:video')).results.map((r: { message: { content: string } }) => r.message.content)).toEqual(['demo'])
  expect((await search('has:media')).results.map((r: { message: { content: string } }) => r.message.content)).toEqual(['demo', 'diagram'])
  expect((await search('has:attachment')).total).toBe(3)
  expect((await phone.json('/client/state')).features).toContain('search-media')
  expect((await search('footer from:me')).total).toBe(1)
  expect((await phone.json('/client/state')).features).toContain('search-tools')
  expect((await search('footer author:bot')).results.map((r: { message: { id: string } }) => r.message.id)).toEqual([answer.id])
  expect((await search('footer author:user')).total).toBe(1)
  expect((await search('footer from:me author:bot')).total).toBe(0)
  expect((await search('footer from:Kimaki')).total).toBe(1)
  expect((await search(`footer in:${thread.id}`)).total).toBe(1)

  expect((await search('footer in:#general')).total).toBe(2)
  expect((await search('footer before:2000-01-01')).total).toBe(0)

  await general.send({ flags: 1 << 15, components: [{ type: 10, content: 'The gate' }, { type: 17, spoiler: true, components: [{ type: 10, content: 'opens with hunter2' }] }] } as never)
  const covered = await search('hunter2')
  expect(covered.results.map((r: { snippet: string }) => r.snippet)).toEqual(['The gate\nSpoiler'])

  await general.send({ flags: 1 << 15, files: [new AttachmentBuilder(Buffer.from('x'), { name: 'zebra.txt' })], components: [{ type: 10, content: 'Look at this' }, { type: 13, file: { url: 'attachment://zebra.txt' } }] } as never)
  expect((await search('zebra')).results.map((r: { snippet: string }) => r.snippet)).toEqual(['Look at this\n**zebra**.txt'])

  const files = ['heron-a.txt', 'heron-b.png', 'heron-c.txt'].map((name) => new AttachmentBuilder(Buffer.from('x'), { name }))
  await general.send({ flags: 1 << 15, files, components: [{ type: 10, content: 'Three of them' }, { type: 13, spoiler: true, file: { url: 'attachment://heron-a.txt' } }, { type: 12, items: [{ spoiler: true, media: { url: 'attachment://heron-b.png' } }] }, { type: 17, spoiler: true, components: [{ type: 13, file: { url: 'attachment://heron-c.txt' } }] }] } as never)
  const named = (await search('heron')).results.map((r: { snippet: string }) => r.snippet)
  expect(named).toHaveLength(1)
  expect(named[0]).toMatch(/^Three of them\nSpoiler/)
  expect(named[0]).not.toMatch(/heron/)

  await answer.edit('Rewritten answer about the reducer only.')
  expect((await search('"no text"')).total).toBe(0)
  expect((await search('rewritten')).total).toBe(1)
  await answer.delete()
  expect((await search('rewritten')).total).toBe(0)
  expect((await search('')).total).toBe(0)
})

test('relevance ranks text only on request, within the same channel and across pages', async () => {
  const room = await general.threads.create({ name: 'Timetables' })
  const frequent = await room.send('Tram tram tram tram')
  const recent = await room.send('A tram from the station to the harbour departs at noon')
  await general.send('Tram tram tram tram tram')
  await t.hub.search.flush()
  const first = async (options: string) => (await phone.json(`/client/search?q=tram&channel_id=${room.id}${options}`)).results[0].message.id
  expect(await first('')).toBe(recent.id)
  expect(await first('&order=relevance')).toBe(frequent.id)
  expect(await first('&order=relevance&offset=1')).toBe(recent.id)
  expect(await first('&order=oldest')).toBe(frequent.id)
})

test('the search location bounds explicit channel alternatives and includes child threads', async () => {
  const room = await general.guild.channels.create({ name: 'orchard', type: 0 })
  const thread = await room.threads.create({ name: 'Harvest' })
  await general.send('Conference pears')
  await room.send('Conference agenda')
  await thread.send('Conference attendees')
  await t.hub.search.flush()
  const within = (id: string, words: string) => phone.json(`/client/search?channel_id=${id}&q=${encodeURIComponent(words)}`)
  expect((await within(room.id, 'conference')).total).toBe(2)
  expect((await within(room.id, 'conference in:general')).total).toBe(0)
  expect((await within(room.id, `conference in:general in:${thread.id}`)).total).toBe(1)
  expect((await search('conference in:general in:orchard')).total).toBe(3)
  expect((await within(thread.id, 'conference')).total).toBe(1)
  expect((await phone.fetch(`/client/search?q=conference&channel_id=${room.id}&guild_id=${room.guildId}`)).status).toBe(400)
  expect((await phone.fetch('/client/search?q=conference&channel_id=0')).status).toBe(404)
})

test('a voice note is not a file: has:file leaves it out, and audio sent as a file stays', async () => {
  const room = await general.threads.create({ name: 'Voice notes' })
  const upload = async (name: string) => {
    const form = new FormData()
    form.append('file', new Blob([Buffer.from('OggS fake')], { type: 'audio/ogg' }), name)
    return (await phone.json('/client/uploads', { method: 'POST', body: form })).id as string
  }
  const note = await phone.json(`/client/channels/${room.id}/messages`, { method: 'POST', json: { content: '', attachmentIds: [await upload('voice-message.ogg')], voice: true } })
  const recording = await phone.json(`/client/channels/${room.id}/messages`, { method: 'POST', json: { content: 'the interview', attachmentIds: [await upload('interview.ogg')] } })
  expect(note.flags & (1 << 13)).toBe(1 << 13)
  expect(recording.flags & (1 << 13)).toBe(0)
  const ids = async (q: string) => (await search(`${q} in:${room.id}`)).results.map((r: { message: { id: string } }) => r.message.id)
  expect(await ids('has:file')).toEqual([recording.id])

  expect(await ids('has:attachment')).toEqual([recording.id, note.id])
  expect(await ids('voice-message')).toEqual([note.id])

  const both = await phone.json(`/client/channels/${room.id}/messages`, { method: 'POST', json: { content: '', attachmentIds: [await upload('voice-message.ogg'), await upload('interview.ogg')], voice: true } })
  expect(await ids('has:file')).toEqual([both.id, recording.id])
})

test('an M4A from a bot comes as video/mp4: Search has it with the files, also one it kept as a video before', async () => {
  const room = await general.threads.create({ name: 'Sounds' })

  const file = (brand: string, name: string) => new AttachmentBuilder(Buffer.concat([Buffer.from([0, 0, 0, 28]), Buffer.from(`ftyp${brand}`), Buffer.alloc(16)]), { name })
  const sound = await room.send({ files: [file('M4A ', 'episode.m4a')] })
  const film = await room.send({ files: [file('isom', 'clip.mp4')] })
  expect([sound, film].map((m) => m.attachments.first()!.contentType)).toEqual(['video/mp4', 'video/mp4'])
  const ids = async (q: string) => (await search(`${q} in:${room.id}`)).results.map((r: { message: { id: string } }) => r.message.id)
  expect(await ids('has:file')).toEqual([sound.id])
  expect(await ids('has:video')).toEqual([film.id])

  const db = t.hub.store.db
  await db.execute({ sql: 'UPDATE message_index SET has_video = 1, has_file = 0 WHERE id = CAST(? AS INTEGER)', args: [sound.id] })
  await db.execute("DELETE FROM search_meta WHERE key = 'sounds'")
  expect(await ids('has:video')).toEqual([film.id, sound.id])
  const index = new SearchIndex(t.hub)
  await index.start()
  await index.flush()
  await index.stop()
  expect(await ids('has:file')).toEqual([sound.id])
  expect(await ids('has:video')).toEqual([film.id])
  expect((await db.execute("SELECT value FROM search_meta WHERE key = 'sounds'")).rows).toHaveLength(1)
})

test('an address cut off in a quote is no link, also in an index from before', async () => {
  const room = await general.threads.create({ name: 'Quoted addresses' })
  const cut = await room.send('Take over the work from https://exam')
  const whole = await room.send('Read https://example.com/guide first')
  const ids = async () => (await search(`has:link in:${room.id}`)).results.map((r: { message: { id: string } }) => r.message.id)
  expect(await ids()).toEqual([whole.id])
  const db = t.hub.store.db
  await db.execute({ sql: 'UPDATE message_index SET has_link = 1 WHERE id = CAST(? AS INTEGER)', args: [cut.id] })
  await db.execute("DELETE FROM search_meta WHERE key = 'cut-links'")
  expect(await ids()).toEqual([whole.id, cut.id])
  const index = new SearchIndex(t.hub)
  await index.start()
  await index.flush()
  await index.stop()
  expect(await ids()).toEqual([whole.id])
})

test('mentions of the owner reach the inbox and the unread counts', async () => {
  const owner = t.config.ownerUserId
  const ask = await general.send(`<@${owner}> the migration needs your decision`)
  await t.hub.search.flush()
  const inbox = await phone.json('/client/inbox')
  expect(inbox.mentions[0]).toMatchObject({ message: { id: ask.id }, channel: { id: general.id }, read: false })
  expect((await phone.json('/client/state')).mentions[general.id]).toBe(1)
  expect((await search('mentions:me')).total).toBe(1)
  await phone.fetch('/client/read', { method: 'PUT', json: { read: { [general.id]: ask.id } } })
  expect((await phone.json('/client/state')).mentions[general.id]).toBeUndefined()
  expect((await phone.json('/client/inbox')).mentions[0].read).toBe(true)
})

test('pins: the owner and bots pin, the list follows, and has:pin searches them', async () => {
  const note = await general.send('Project note: deploy with pnpm release')
  await phone.json(`/client/channels/${general.id}/pins/${note.id}`, { method: 'PUT' })
  const pinned = await phone.json(`/client/channels/${general.id}/pins`)
  expect(pinned.messages.map((m: { id: string; pinned: boolean }) => [m.id, m.pinned])).toEqual([[note.id, true]])
  const system = await waitFor(async () => (await phone.json(`/client/channels/${general.id}/messages`)).messages.find((m: { type: number }) => m.type === 6))
  expect(system.message_reference.message_id).toBe(note.id)
  expect((await search('has:pin deploy')).total).toBe(1)

  const botNote = await general.send('Bot pinned this')
  await botNote.pin()
  const fetched = await general.messages.fetchPins()
  expect(fetched.items.map((p) => p.message.id).sort()).toEqual([note.id, botNote.id].sort())
  await botNote.unpin()
  await phone.json(`/client/channels/${general.id}/pins/${note.id}`, { method: 'DELETE' })
  expect((await phone.json(`/client/channels/${general.id}/pins`)).messages).toEqual([])
})

test('the index is rebuilt from the twin after a restart', async () => {
  await t.hub.store.db.execute('DELETE FROM message_index')
  await t.hub.store.db.execute('DELETE FROM message_fts')
  await t.hub.store.db.execute('DELETE FROM search_meta')
  await t.hub.search.start()
  expect((await search('migration decision')).total).toBe(1)
})

test('an index from before version 4 (a copy of the text, text ids) is replaced, and searches still work', async () => {
  await t.hub.search.stop()
  const db = t.hub.store.db
  for (const table of ['message_index', 'message_fts', 'message_mentions']) await db.execute(`DROP TABLE IF EXISTS ${table}`)
  await db.execute('CREATE TABLE message_index (message_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, author_id TEXT NOT NULL, bot INTEGER NOT NULL, ts INTEGER NOT NULL, has_file INTEGER NOT NULL, has_image INTEGER NOT NULL, has_link INTEGER NOT NULL, mentions_owner INTEGER NOT NULL, pinned INTEGER NOT NULL)')
  await db.execute("CREATE VIRTUAL TABLE message_fts USING fts5(body, message_id UNINDEXED, tokenize = 'unicode61 remove_diacritics 2')")
  await db.execute("INSERT INTO message_fts (rowid, body, message_id) VALUES (1, 'stale text', '1')")
  await db.execute("UPDATE search_meta SET value = '3' WHERE key = 'version'")
  ;(t.hub.search as unknown as { stopped: boolean }).stopped = false
  await t.hub.search.start()
  await t.hub.search.flush()
  const columns = (await db.execute('PRAGMA table_info(message_index)')).rows.map((r) => String(r['name']))
  expect(columns).toContain('id')
  expect(columns).not.toContain('mentions_owner')
  expect((await db.execute("SELECT sql FROM sqlite_master WHERE name = 'message_fts'")).rows[0]!['sql']).toMatch(/content=''/)
  expect((await search('stale')).total).toBe(0)
  const found = await search('migration decision')
  expect(found.total).toBe(1)
  expect(found.results[0].snippet).toMatch(/\*\*migration\*\*/)
})

test('a search highlight cannot split a hidden value and reveal it', () => {
  const line = ['FIXTURE', 'PASSWORD'].join('_') + '=' + 'sample'.repeat(4)
  expect(snippet(`Before\n${line}\nAfter`, parseQuery('sample after'))).toBe('Before\nFIXTURE_PASSWORD=••••••\n**After**')
})

test('snippets mark prefix hits and phrases, and cut long text around the first hit', () => {
  expect(snippet('Deployed the hub and ran the tests', parseQuery('deploy test'))).toBe('**Deployed** the hub and ran the **tests**')
  expect(snippet('it said no text here', parseQuery('"no text"'))).toBe('it said **no text** here')
  expect(snippet('Café opened', parseQuery('cafe'))).toBe('**Café** opened')
  expect(snippet('1. **Redirects file** at the host. 2. **Copy pages**', parseQuery('redirect'))).toBe('1. **Redirects** file at the host. 2. Copy pages')
  const long = Array.from({ length: 60 }, (_, i) => `w${i}`).join(' ')
  const cut = snippet(long, parseQuery('w40'))!
  expect(cut.startsWith('…')).toBe(true)
  expect(cut.endsWith('…')).toBe(true)
  expect(cut).toContain('**w40**')
  expect(cut.split(' ').length).toBe(16)
})

test('a snippet keeps a mention whole and the marks around uncut text', () => {

  expect(snippet('<@123456789> could you check the sample names?', parseQuery('sample'))).toBe('<@123456789> could you check the **sample** names?')
  expect(snippet('(see <#42>) the sample is ready.', parseQuery('sample'))).toBe('(see <#42>) the **sample** is ready.')
  const long = `${Array.from({ length: 30 }, (_, i) => `w${i}`).join(' ')} <@123456789> ${Array.from({ length: 30 }, (_, i) => `v${i}`).join(' ')}`
  const cut = snippet(long, parseQuery('v2'))!
  expect(cut.startsWith('…')).toBe(true)
  expect(cut).toContain('<@123456789> v0 v1 **v2**')
  expect(cut).not.toMatch(/(^|[^@<!&#\d])\d{9}>/)
})

test('a snippet distinguishes literal tags from live ones even when both code edges are clipped', () => {
  const query = parseQuery('grove')
  expect(snippet('`<@71> <#72>` Grove <@71> <#72>', query)).toBe('\\<@71> \\<#72> **Grove** <@71> <#72>')
  expect(snippet('\\<@71> \\\\<#72> Grove', query)).toBe('\\<@71> \\\\<#72> **Grove**')
  expect(snippet('`raw_value <#72>`', parseQuery('raw_value'))).toBe('**raw\\_value** \\<#72>')
  for (const ticks of ['`', '``', '```']) {
    const source = `${ticks}one two three <@!71> Grove <#72> four five six seven${ticks}`
    expect(snippet(source, query, 4)).toBe('…\\<@!71> **Grove** \\<#72> four…')
  }
})

test('a word with a dot or a slash in it is found whole', async () => {
  const texts = {
    file: 'Changed web/src/store.ts and its test',
    apart: 'The store sells tshirts, 1 for 5, open at 2',
    version: 'Released v1.2.5 to the phones',
    address: 'The box answers on 192.0.2.15 again',
    near: 'Moved App.tsx into web and src into a store',
    said: "It doesn't start",
  }
  const made: Array<[string, string]> = []
  for (const [name, content] of Object.entries(texts)) made.push([name, (await general.send({ content })).id])
  const found: Record<string, string[]> = {}
  for (const q of ['store.ts', 'store.t', 'src/store', 'web/src/store.ts', '1.2.5', 'v1.2', '192.0.2.1', "doesn't", 'store.ts test', 'ts store']) {
    const { results } = await search(q) as { results: Array<{ message: { id: string } }> }
    found[q] = made.filter(([, id]) => results.some((r) => r.message.id === id)).map(([name]) => name)
  }
  expect(found).toEqual({
    'store.ts': ['file'], 'store.t': ['file'], 'src/store': ['file'], 'web/src/store.ts': ['file'],
    '1.2.5': [], 'v1.2': ['version'], '192.0.2.1': ['address'], "doesn't": ['said'], 'store.ts test': ['file'], 'ts store': ['file', 'apart', 'near'],
  })
  expect(ftsExpression(parseQuery('store.ts pear'))).toBe('"store ts"* AND "pear"*')
  expect(snippet('Tsar of the store, see src/store.tsx now', parseQuery('store.ts'))).toBe('Tsar of the store, see src/**store.tsx** now')
})
