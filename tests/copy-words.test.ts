// What Copy Text has of a message (web/src/copy-words.ts): what stood on the screen, whatever the message is made of, with its
// Markdown as it was written. The real functions; the people, roles and threads are made up.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, ApiError, type HubState, type Message } from '../web/src/api.ts'
import { copiedHere, copyWords, justText, pastedWords } from '../web/src/clipboard.tsx'
import { copyMessage, fileWords, quoteOf, wholeWords, wordsIn, wordsOf } from '../web/src/copy-words.ts'
import { store } from '../web/src/store.ts'

const SAM = '21', CREW = '91', GARDEN = '123456789012345671', GONE = '123456789012345678', BOT = { id: '20', username: 'studio', bot: true }, ME = { id: '31', username: 'reader' }
beforeEach(() => {
  store.data.state = { me: ME, bot: BOT, guild: { id: '12' }, guilds: [{ id: '12' }], machine_bots: {}, users: [{ id: SAM, username: 'sam', global_name: 'Sam' }],
    channels: [{ id: '71', guild_id: '12', type: 0, name: 'general' }], threads: [{ id: GARDEN, guild_id: '12', type: 11, name: 'Garden pages' }],
    roles: { 12: [{ id: CREW, name: 'harbour crew', color: 0 }] } } as unknown as HubState as typeof store.data.state
})
afterEach(() => { store.data.state = null; store.data.messages = {}; vi.restoreAllMocks() })

let next = 0
const said = (content: string, more: object = {}) => ({ id: String(1000 + next++), channel_id: '71', type: 0, author: ME, content, timestamp: '2026-12-27T10:03:00.000Z', edited_timestamp: null, attachments: [], embeds: [], ...more }) as Message
const wrote = (content: string, more: object = {}) => said(content, { author: BOT, ...more })
const text = (content: string) => ({ type: 10, content }), line = { type: 14 }, box = (...components: object[]) => ({ type: 17, accent_color: 0xf59e0b, components })
const cards = (...components: object[]) => wrote('', { flags: 32768, components })
const LAMPS = 'export const lamps = 3'
const file = (filename: string, content_type: string, more: object = {}) => ({ id: '55', filename, size: LAMPS.length, url: `/attachments/55/${filename}`, content_type, ...more })
/** Its words now: nothing of them has to be fetched. */
const now = (message: Message) => { const words = wordsOf(message); return typeof words === 'function' ? 'late' : words?.text ?? null }

test('names for the codes, in another program; whom they mean, for the message box and a quote', () => {
  const content = `<@${SAM}> and <@&${CREW}>: see <#71> or <#${GARDEN}>, <:anchor:101>, run </model:102>. <@${GONE}> was there.`, message = said(content)
  expect(wordsOf(message)).toEqual({
    text: '@Sam and @harbour crew: see #general or #Garden pages, :anchor:, run /model. @unknown-user was there.',
    box: `<@${SAM}> and <@&${CREW}>: see <#71> or <#${GARDEN}>, :anchor:, run /model. <@${GONE}> was there.`,
  })
  expect(quoteOf(message)).toBe(content)
  expect(now(said('On <t:1798370400:D>.'))).toMatch(/^On .*2026\.$/)
})

test('Markdown stays as it was written, and what the chat shows as code stays a code', () => {
  for (const content of [
    '## The plan\n1. **Lamps** first\n2. then the *rope*\n   - a long one\n\n> Mind the step.\n\n```ts\nif (dark) light()\n```\nIt is [the timetable](https://example.com/timetable), `npm test` is green.\n-# in small print',
    '| Boat | Seats |\n|---|---:|\n| Ida | 12 |',
    `Write \`<@${SAM}>\` for her, or \\<@${SAM}>.\n\`\`\`ts\nconst who = '<@${SAM}>'\n\`\`\``,
    'The winner is ||the small boat||, by a length.',
    'The password is `hunter2x9` until noon.\nDB_PASSWORD=plum-42-river',
  ]) expect(now(wrote(content))).toBe(content)
  expect(now(wrote('It is the shop`s page now.'))).toBe("It is the shop's page now.")
  // A name in a table's cell opens no other cell.
  store.data.state!.users[0]!.global_name = 'Sam | boats'
  expect(now(said(`| Who | Seats |\n|---|---|\n| <@${SAM}> | 2 |`))).toBe('| Who | Seats |\n|---|---|\n| @Sam \\| boats | 2 |')
})

test('a callout, a table and whatever else is made of components, without a colour, a button or a list to pick from', () => {
  expect(now(cards(box(text('**Before it goes out:** the third lamp is dark.\n- **Rope:** too short.'))))).toBe('**Before it goes out:** the third lamp is dark.\n- **Rope:** too short.')
  expect(now(wrote('<callout accent="#00d2ff">\nThe tide is **low** at noon.\n</callout>'))).toBe('The tide is **low** at noon.')
  expect(now(cards(box(text('Ida\n**Seats** 12\n**Price** 4|5'), line, text('Rose\n**Seats** 8\n**Price** ||6||'))))).toBe('|  | Seats | Price |\n| --- | --- | --- |\n| Ida | 12 | 4\\|5 |\n| Rose | 8 | ||6|| |')
  const button = { type: 2, style: 2, label: 'Order paint', custom_id: 'paint' }, pick = { type: 3, custom_id: 'boat', placeholder: 'Pick a boat', options: [{ label: 'Ida', value: 'ida' }] }
  expect(now(cards(text('First the lamps.'), box(text('Then the rope.'), line, { type: 9, components: [text('Last the paint.')], accessory: button }), { type: 1, components: [button] }, { type: 1, components: [pick] }))).toBe('First the lamps.\n\nThen the rope.\n\nLast the paint.')
  expect(now(wrote('**Question:** Which boat goes out?', { components: [{ type: 1, components: [pick] }] }))).toBe('**Question:** Which boat goes out?')
  // Covered as it came: it stays covered where it lands.
  expect(now(cards({ ...box(text('The small boat **won**.')), spoiler: true }))).toBe('||The small boat **won**.||')
  // A box of buttons, or of a picture, says nothing.
  expect(wordsOf(cards({ type: 1, components: [button] }))).toBeNull()
  expect(wordsOf(cards({ type: 12, items: [{ media: { url: 'attachment://boat.png' }, description: 'A boat' }] }))).toBeNull()
})

test('a card has its lines; the preview of a link in the words has none', () => {
  const card = { type: 'rich', url: 'https://example.com/deploys/43', title: 'Deploy 43 finished', description: `Shipped by <@${SAM}>.`, author: { name: 'Harbour CI' }, fields: [{ name: 'Branch', value: 'main' }], footer: { text: 'took a minute' } }
  expect(now(wrote('', { embeds: [card] }))).toBe('Harbour CI\nDeploy 43 finished\nShipped by @Sam.\nBranch\nmain\ntook a minute')
  expect(now(wrote('It is out.', { embeds: [card] }))).toBe('It is out.\n\nHarbour CI\nDeploy 43 finished\nShipped by @Sam.\nBranch\nmain\ntook a minute')
  const link = 'https://example.org/reading'
  for (const type of ['link', 'article', 'video', 'rich']) expect(now(said(`Read ${link}`, { embeds: [{ type, url: link, title: 'Reading list' }] })), type).toBe(`Read ${link}`)
  expect(wordsOf(wrote('', { flags: 4, embeds: [card] }))).toBeNull()
})

test('a poll, a voice note, a forwarded message and what a run says of itself', () => {
  expect(now(wrote('', { poll: { question: { text: 'Which day suits you?' }, answers: [{ answer_id: 1, poll_media: { text: 'Monday' } }, { answer_id: 2, poll_media: { text: 'Friday', emoji: { name: '🌞' } } }], expiry: null } }))).toBe('Which day suits you?\n- Monday\n- 🌞 Friday')
  expect(now(said('Meet me beside the *blue* gate.', { flags: 8192, voice_note: {} }))).toBe('Meet me beside the *blue* gate.')
  expect(now(said('', { flags: 8192, heard: 'Bring the long rope.' }))).toBe('Bring the long rope.')
  expect(now(said('Look:', { message_reference: { type: 1 }, message_snapshots: [{ message: { content: `The timetable is with <@${SAM}>.`, timestamp: '' } }] }))).toBe('Look:\n\nThe timetable is with @Sam.')
  expect(now(wrote('⚠️ **Permission Required**\n**Type:** `bash`\n**Pattern:** `vocorum devices revoke laptop`'))).toBe('Run this command? `vocorum devices revoke laptop`')
  expect(now(wrote('-# ✗ ECONNREFUSED: Unable to connect.', { components: [{ type: 1, components: [{ type: 2, style: 2, label: 'Resume', custom_id: 'run-resume:a7:network' }] }] }))).toBe('ECONNREFUSED: Unable to connect.')
  expect(now(wrote('-# clicked "Ida"'))).toBe('Chose Ida')
  expect(now(wrote('All lit.\n-# *harbour ⋅ main ⋅ 3m 11s ⋅ 62% ⋅ claude-opus-5-6#high ⋅ build*'))).toBe('All lit.\n-# *harbour ⋅ main ⋅ 3m 11s ⋅ 62% ⋅ Claude Opus 5.6 high ⋅ build*')
})

test('what another agent wrote, never what its bot put around it; of several taken together whose each is', () => {
  expect(now(wrote(`-# » **CLI:** Two of the pictures are too wide.\n-# from studio · thread ${GARDEN}`))).toBe('Two of the pictures are too wide.')
  const merged = wrote(`-# » Merged 3 queued messages\n-# **CLI** 11:24: The fern costs 12.\n-# from studio · thread ${GARDEN}\n-# **CLI** 11:25: The page is up.\n-# **Sam** 11:26: Buy it.\n-# Merged into one queued message`)
  expect(wordsOf(merged)).toEqual({
    text: '#Garden pages 11:24: The fern costs 12.\n\nAnother agent 11:25: The page is up.\n\n**Sam** 11:26: Buy it.',
    box: `<#${GARDEN}> 11:24: The fern costs 12.\n\nAnother agent 11:25: The page is up.\n\n**Sam** 11:26: Buy it.`,
  })
  // Words that look like the beginning of another one: whose is which is not known.
  expect(now(wrote('-# » Merged 2 queued messages\n-# **CLI** 11:24: One.\n-# **CLI** 11:25: Two.\n-# **CLI** 11:26: Three.'))).not.toMatch(/Merged 2/)
})

test('files name themselves only where nothing was said; a text has its own words, which are fetched', async () => {
  const zip = file('build.zip', 'application/zip'), code = file('harbour.ts', 'text/plain'), png = file('harbour.png', 'image/png')
  expect(now(wrote('The build is **here**.', { attachments: [zip] }))).toBe('The build is **here**.')
  expect(now(wrote('', { attachments: [zip, { ...zip, id: '56', filename: 'notes.pdf', content_type: 'application/pdf' }, png] }))).toBe('build.zip\nnotes.pdf')
  expect(wordsOf(wrote('', { attachments: [png] }))).toBeNull()
  expect(wordsOf(wrote('', { attachments: [{ ...zip, filename: 'SPOILER_build.zip' }] }))).toBeNull()
  vi.stubGlobal('fetch', vi.fn(async () => new Response(LAMPS)))
  const late = async (words: ReturnType<typeof wordsOf>) => (typeof words === 'function' ? (await words()).text : 'not late')
  expect(await late(wordsOf(wrote('', { attachments: [code] })))).toBe(LAMPS)
  expect(await late(wordsOf(wrote('', { attachments: [code, zip] })))).toBe(`harbour.ts\n${LAMPS}\n\nbuild.zip`)
  expect(await late(fileWords(code as never))).toBe(LAMPS)
  // Nothing is asked for before the press.
  vi.mocked(fetch).mockClear()
  wordsOf(wrote('', { attachments: [code] }))
  expect(fetch).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
})

test('no words, no Copy Text: a sticker, an empty line, a line about the chat, whose words are those of its row', () => {
  for (const message of [said(''), said(' \n'), said('', { sticker_items: [{ id: '7', name: 'Happy boat', format_type: 1 }] }), said('Every kind of words', { type: 4 }), said('', { type: 6 }), said('', { type: 7 })]) {
    expect(wordsOf(message)).toBeNull()
    expect(copyMessage(message)).toBe(false)
  }
  // One that cannot be drawn has its own words.
  expect(now(wrote('The words of the broken one', { embeds: [{ type: 'rich', title: 'x', fields: [null, null] }] }))).toBe('The words of the broken one')
})

test('a message of which a row has only the beginning is copied whole, one that is gone as far as it stands there', async () => {
  const long = `The rope is long. ${'And longer. '.repeat(30)}`, asked = vi.spyOn(api, 'message')
  const late = async (words: ReturnType<typeof wholeWords>) => (typeof words === 'function' ? (await words()).text : words?.text)
  const here = said(long)
  store.data.messages['71'] = { list: [here], hasMore: false } as unknown as (typeof store.data.messages)[string]
  expect(await late(wholeWords('71', here.id, long.slice(0, 160)))).toBe(long)
  expect(asked).not.toHaveBeenCalled()
  asked.mockResolvedValueOnce(said(long, { id: '9' }))
  expect(await late(wholeWords('71', '9', long.slice(0, 160)))).toBe(long)
  asked.mockRejectedValueOnce(new ApiError(404, 'Unknown message'))
  expect(await late(wholeWords('71', '9', 'The rope is lo'))).toBe('The rope is lo')
  asked.mockRejectedValueOnce(new ApiError(503, 'Away'))
  await expect(late(wholeWords('71', '9', 'The rope is lo'))).rejects.toThrow('Away')
  expect(wholeWords('71', '9', '')).toBeNull()
  expect(wordsIn(`Ask <@${SAM}>.`)).toEqual({ text: 'Ask @Sam.', box: `Ask <@${SAM}>.` })
  expect(wordsIn(null)).toBeNull()
})

test('words that come are asked of the clipboard in the press itself, as Safari wants it, and not waited for without end', async () => {
  vi.useFakeTimers()
  const write = vi.fn(async ([item]: Array<{ data: Record<string, Promise<Blob>> }>) => { await item!.data['text/plain'] }), said = vi.spyOn(store, 'notice').mockReturnValue(() => {}), failed = vi.spyOn(store, 'fail').mockReturnValue(() => {})
  vi.stubGlobal('ClipboardItem', class { constructor(public data: Record<string, Promise<Blob>>) {} })
  vi.stubGlobal('navigator', { ...navigator, clipboard: { write } })
  let come = (_: ReturnType<typeof justText>) => {}
  const first = copyWords(() => new Promise((done) => { come = done }))
  expect(write).toHaveBeenCalledOnce()
  expect(said).not.toHaveBeenCalled()
  come(justText('The rope'))
  expect(await first).toBe(true)
  expect(said).toHaveBeenCalledOnce()
  const never = copyWords(() => new Promise(() => {}))
  await vi.advanceTimersByTimeAsync(15_000)
  expect(await never).toBe(false)
  expect(failed).toHaveBeenCalledOnce()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('a text that was copied here is pasted with whom it means, any other as it is', () => {
  copiedHere({ text: 'Ask @Sam.\nToday', box: `Ask <@${SAM}>.\nToday` })
  expect(pastedWords('Ask @Sam.\r\nToday')).toBe(`Ask <@${SAM}>.\nToday`)
  expect(pastedWords('Ask @Sam.')).toBe('Ask @Sam.')
})
