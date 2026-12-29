import { expect, test, vi } from 'vitest'
import { lineOf, plain, summary, topicText, untilTime } from '../web/src/text.ts'
import { isSpoiler, shownFileName } from '../web/src/spoiler-file.ts'
import { PREVIEW_MAX, previewText } from '../src/preview-text.ts'

const preview = (content: string) => ({ content, attachments: [], flags: 0, components: [] })

test('saved and confirmation excerpts resolve only live tags with the current access', () => {
  const source = String.raw`\@here \<@7> <\@!7> \<#8> \<@&9> ` + '`<@7> <#8> \\@here`' + ' <@7> <#8>'
  const literal = '@here <@7> <@!7> <#8> <@&9> <@7> <#8> \\@here'
  for (const access of ['first', null, 'new']) {
    const user = vi.fn(() => access && `${access} user`)
    const channel = vi.fn(() => access && `${access} channel`)
    const expected = literal + (access ? ` @${access} user #${access} channel` : ' @someone #channel')
    expect(plain(source, user, channel)).toBe(expected)
    expect(user.mock.calls).toEqual([['7']])
    expect(channel.mock.calls).toEqual([['8']])
    expect(summary(preview(source), user, channel)).toBe(expected)
  }
})

test('plain text keeps escaped punctuation and code literally without looking up example IDs', () => {
  const resolve = vi.fn(() => 'Not public')
  const source = String.raw`\*literal\* \<@!7> \\\<#8> \@everyone` + '\n``x `<@4>` **markup**``\n```txt\n<#2>\n```'
  expect(plain(source, resolve, resolve)).toBe('*literal* <@!7> \\<#8> @everyone x `<@4>` **markup**')
  expect(resolve).not.toHaveBeenCalled()
})

test('plain and summary round-trip literal slot characters in text, code and resolved names', () => {
  const symbol = '\u{f0000}'
  const source = `\\@here ${symbol} \`${symbol} <#3>\` <@7> <#8>`
  const user = () => `reader${symbol}`
  const channel = () => `notes${symbol}`
  const expected = `@here ${symbol} ${symbol} <#3> @reader${symbol} #notes${symbol}`
  expect(plain(source, user, channel)).toBe(expected)
  expect(summary(preview(source), user, channel)).toBe(expected)
})

test('plain masks before clipping and bounds repeated escape and code input', () => {
  const user = vi.fn(() => 'Not public')
  const line = ['FIXTURE', 'PASSWORD'].join('_') + '=' + 'sample'.repeat(4)
  expect(plain('\\@here\n'.padStart(16_000 - 18, ' ') + line)).toBe('@here FIXTURE_PASSWORD=•')
  expect(plain('\\'.repeat(40_000) + '<@1>', user)).toBe('\\'.repeat(8000))
  expect(plain('`<#1> ' + 'x'.repeat(40_000) + '`', user, user)).toMatch(/^<#1> x/)
  expect(plain('`'.repeat(40_000) + '<@2>', user).length).toBeLessThanOrEqual(16_000)
  expect(user).not.toHaveBeenCalled()
})

test('a reply keeps escaped names, IDs, roles, channels and broadcasts literal without resolving them', () => {
  const resolve = vi.fn(() => 'Not visible')
  const m = preview(String.raw`\@owner \@here \@everyone \<@12> \<@!34> \<@&56> \<#78>
**<\@12>** <\#78> \*literal\*`)
  const raw = m.content
  expect(summary(m, resolve, resolve)).toBe('@owner @here @everyone <@12> <@!34> <@&56> <#78> <@12> <#78> *literal*')
  expect(resolve).not.toHaveBeenCalled()
  expect(m.content).toBe(raw)
})

test('each pair of backslashes leaves one slash and only an odd remainder escapes a mention', () => {
  for (let n = 0; n <= 6; n++) {
    const prefix = '\\'.repeat(n), slashes = '\\'.repeat(Math.floor(n / 2))
    const user = vi.fn(() => 'Reader'), channel = vi.fn(() => 'notes')
    const body = [`${prefix}<@!1>`, `${prefix}<#2>`, `${prefix}@here`, `${prefix}<@&3>`].join(' ')
    expect(summary(preview(body), user, channel)).toBe([
      slashes + (n % 2 ? '<@!1>' : '@Reader'), slashes + (n % 2 ? '<#2>' : '#notes'), slashes + '@here', slashes + '<@&3>',
    ].join(' '))
    expect(user).toHaveBeenCalledTimes(n % 2 ? 0 : 1)
    expect(channel).toHaveBeenCalledTimes(n % 2 ? 0 : 1)
  }
})

test('a reply never resolves mention-shaped code, even beside live mentions or in a component', () => {
  const user = vi.fn((id: string) => id === '1' ? 'Reader' : 'Hidden user')
  const channel = vi.fn((id: string) => id === '2' ? 'notes' : 'Hidden channel')
  const text = '**<@1>** `\\@here <@3> <#4> **raw**`\n``use `<@5>` here``\n```txt\n<@6> <#7>\n```\n<#2>'
  expect(summary({ ...preview(''), components: [{ type: 10, content: text }] }, user, channel))
    .toBe('@Reader \\@here <@3> <#4> **raw** use `<@5>` here #notes')
  expect(user.mock.calls).toEqual([['1']])
  expect(channel.mock.calls).toEqual([['2']])
})

test('summary keeps unresolved fallbacks and masks before cutting a preview containing escapes', () => {
  const m = preview(String.raw`\<@1> <@1> <@!1> \<#2> <#2> <@&3> \@here`)
  expect(summary(m)).toBe('<@1> @someone @someone <#2> #channel <@&3> @here')
  expect(summary(m, () => null, () => null)).toBe(summary(m))
  const prefix = '\\@here\n'.padStart(16_000 - 18, ' ')
  const line = ['FIXTURE', 'PASSWORD'].join('_') + '=' + 'sample'.repeat(4)
  expect(summary(preview(prefix + line))).toBe('@here FIXTURE_PASSWORD=•')
})

test('a code span closing beyond the preview limit cannot resolve names inside it', () => {
  const user = vi.fn((id: string) => id === '1' ? 'Reader' : 'Hidden')
  const m = preview('<@1> `<@2> <#3> ' + 'x'.repeat(16_000) + '`')
  expect(summary(m, user, user)).toMatch(/^@Reader <@2> <#3> x/)
  expect(user.mock.calls).toEqual([['1']])
})

test('a preview keeps an invalid timestamp literal, including a very large negative time', () => {
  const text = 'See <t:8640000000001> and <t:-8640000000002:R>'
  expect(plain(text)).toBe(text)
})

test('a preview boundary cannot expose the beginning of a hidden value', () => {
  const prefix = 'SAFE\n'.padStart(16_000 - 18, ' ')
  const line = ['FIXTURE', 'PASSWORD'].join('_') + '=' + 'sample'.repeat(4)
  expect(plain(prefix + line)).toBe('SAFE FIXTURE_PASSWORD=•')
})

test("a project channel's topic reads as its folder, not as the bot's tags", () => {
  expect(topicText('<kimaki><directory>/home/alice/code/site</directory><app>123456789012345678</app></kimaki>')).toBe('~/code/site')
  expect(topicText('<kimaki><directory>/Users/alice/site</directory></kimaki>')).toBe('~/site')
  expect(topicText('<kimaki><directory>/srv/site</directory><app>1</app></kimaki>')).toBe('/srv/site')
  expect(topicText('Docs live here <kimaki><directory>/home/alice</directory></kimaki>')).toBe('Docs live here ~')
  expect(topicText('<kimaki><app>1</app></kimaki>')).toBe('')
  expect(topicText('~/code/kimaki')).toBe('~/code/kimaki')
  expect(topicText('Use <b> for bold')).toBe('Use <b> for bold')
  expect(topicText(null)).toBe('')
})

test('a message with no text of its own is summed up by what its components say, else by what it carries', async () => {
  const { summary } = await import('../web/src/text.ts')
  const base = { content: '', attachments: [], flags: 0, components: [] }
  expect(summary({ ...base, content: '**Done** <@1>' }, () => 'alice')).toBe('Done @alice')
  expect(summary({ ...base, components: [{ type: 17, components: [{ type: 10, content: '## Deploy' }, { type: 9, components: [{ type: 10, content: 'All **green**' }], accessory: { type: 2, label: 'Open' } }] }] })).toBe('Deploy All green')
  expect(summary({ ...base, attachments: [{ filename: 'a.png', content_type: 'image/png' }, { filename: 'b.png', content_type: 'image/png' }] as never })).toBe('Image and 1 more')
  expect(summary({ ...base, flags: 1 << 13, attachments: [{ filename: 'v.ogg', content_type: 'audio/ogg', duration_secs: 75 }] as never })).toBe('Voice message, 1:15')
  // The same length as the note's player reads (X014: player 0:06, reply 0:05 for a 5.3 s take).
  expect(summary({ ...base, flags: 1 << 13, attachments: [{ filename: 'v.ogg', content_type: 'audio/ogg', duration_secs: 5.3 }] as never })).toBe('Voice message, 0:06')
  expect(summary(base)).toBe('Message')
})

test('a one-line preview keeps list markers: typed numbers and bullets, items run on with " · "', async () => {
  const { plain, summary } = await import('../web/src/text.ts')
  const base = { content: '', attachments: [], flags: 0, components: [] }
  expect(summary({ ...base, content: '6. B\n7. A\n8. Yes? Does it **work**\n14. C\n18. D\n20. E' })).toBe('6. B · 7. A · 8. Yes? Does it work · 14. C · 18. D · 20. E')
  expect(plain('My answers:\n- one\n* two\n\n- three\nThanks')).toBe('My answers: • one · • two · • three Thanks')
  expect(plain('1. a\n  - b\n2. c')).toBe('1. a · • b · 2. c')
  expect(plain('> 3. quoted')).toBe('3. quoted')
  expect(plain('## Plan\n-# small print\n> quote\n**bold** 2 * 3')).toBe('Plan small print quote bold 2 * 3')
  expect(plain('*just italic*')).toBe('just italic')
})

test('a page in a window that is not shown still tells the app it loaded', async () => {
  const { atNextFrame } = await import('../web/src/fresh.ts')
  vi.useFakeTimers()
  try {
    // A hidden window: frames never come. The app waits 20 s for the page's word before it gives the interface up.
    let told = 0
    atNextFrame(() => told++, () => {}, (cb, ms) => setTimeout(cb, ms))
    vi.advanceTimersByTime(900)
    expect(told).toBe(0)
    vi.advanceTimersByTime(200)
    expect(told).toBe(1)
    // On screen the frame comes first, and the second does not tell it again.
    let frames: (() => void)[] = []
    told = 0
    atNextFrame(() => told++, (cb) => frames.push(cb), (cb, ms) => setTimeout(cb, ms))
    frames[0]!()
    vi.advanceTimersByTime(2000)
    expect(told).toBe(1)
  } finally {
    vi.useRealTimers()
  }
})

test('a page tells the app it loaded only once its own tree has committed', async () => {
  const { onceMounted, uiMounted } = await import('../web/src/fresh.ts')
  // The splash in index.html is in #root before any script runs: it is not the app.
  let told = 0
  onceMounted(() => told++, (fn) => fn())
  await new Promise((r) => setTimeout(r, 20))
  expect(told).toBe(0)
  uiMounted()
  await new Promise((r) => setTimeout(r, 0))
  expect(told).toBe(1)
})

test('a page moves to a newer build only when that costs the person nothing', async () => {
  const { entryOf, mayReload } = await import('../web/src/fresh.ts')
  expect(entryOf('<head><script src="/theme.js"></script><script type="module" crossorigin src="/assets/index-AbC123.js"></script></head>')).toBe('/assets/index-AbC123.js')
  expect(entryOf('<script type="module" src="/src/main.tsx"></script>')).toBeNull()
  const minute = 60_000
  // Hidden: yes, unless a call, recording or upload would be cut off.
  expect(mayReload({ hidden: true, busy: false, sinceTouch: 0, sinceShown: 10 * minute })).toBe(true)
  expect(mayReload({ hidden: true, busy: true, sinceTouch: 10 * minute, sinceShown: 10 * minute })).toBe(false)
  // In view and in use: no. Untouched for five minutes: yes.
  expect(mayReload({ hidden: false, busy: false, sinceTouch: 20_000, sinceShown: 10 * minute })).toBe(false)
  expect(mayReload({ hidden: false, busy: false, sinceTouch: 5 * minute, sinceShown: 10 * minute })).toBe(true)
  // Just come back to the page and not yet touched it: yes. Touched since arriving: no.
  expect(mayReload({ hidden: false, busy: false, sinceTouch: 2 * minute, sinceShown: 1_000 })).toBe(true)
  expect(mayReload({ hidden: false, busy: false, sinceTouch: 400, sinceShown: 1_000 })).toBe(false)
  expect(mayReload({ hidden: false, busy: false, sinceTouch: 2 * minute, sinceShown: 4_000 })).toBe(false)
  // An app back at the front: yes, unless he is writing in a box or a call, recording or upload runs.
  const { mayReloadOnResume } = await import('../web/src/fresh.ts')
  expect(mayReloadOnResume({ busy: false, typing: false })).toBe(true)
  expect(mayReloadOnResume({ busy: false, typing: true })).toBe(false)
  expect(mayReloadOnResume({ busy: true, typing: false })).toBe(false)
  // A moment away (a system menu or dialog had focus) is not a return; a switch to another app is.
  expect(mayReloadOnResume({ busy: false, typing: false, hiddenMs: 400 })).toBe(false)
  expect(mayReloadOnResume({ busy: false, typing: false, hiddenMs: 2_000 })).toBe(true)
  // An app on a computer whose window has been hidden for a while: yes, unless he would find something cut off or gone.
  const { mayReloadCaught } = await import('../web/src/fresh.ts')
  const caught = { bare: 20_000, busy: false, typing: false, loses: false, sinceTouch: 20_000 }
  expect(mayReloadCaught(caught)).toBe(true)
  for (const not of [{ bare: 15_000 }, { busy: true }, { typing: true }, { loses: true }, { sinceTouch: 5_000 }]) expect(mayReloadCaught({ ...caught, ...not })).toBe(false)

  const { mayReloadAway } = await import('../web/src/fresh.ts')
  const away = { gone: true, busy: false, typing: false, loses: false }
  expect(mayReloadAway(away)).toBe(true)
  expect(mayReloadAway({ ...away, gone: false })).toBe(false)
  expect(mayReloadAway({ ...away, busy: true })).toBe(false)
  expect(mayReloadAway({ ...away, typing: true })).toBe(false)
  expect(mayReloadAway({ ...away, loses: true })).toBe(false)
})

test("a linked session's line names this session, the threads he can see, and calls the rest another session", async () => {
  const { sessionLine } = await import('../web/src/text.ts')
  const user = (id: string) => (id === '7' ? 'alice' : null)
  const channel = (id: string) => (id === '200000000000000002' ? 'Release notes page' : null)
  const line = (text: string) => sessionLine(text, '100000000000000001', user, channel)
  expect(line('Reporting to <#100000000000000001>: ready.')).toBe('Reporting to this session: ready.')
  expect(line('Thanks <#200000000000000002>, <@7>.')).toBe('Thanks #Release notes page, @alice.')
  expect(line('Asked <#300000000000000003> for the build.')).toBe('Asked another session for the build.')
  expect(line('Asked <#300000000000000003>.')).not.toMatch(/<#|#channel|\u0001/)
})

test("a message head shows its time as Discord's does: the time today, Yesterday at the time, else the date and the time", async () => {
  const { clock, headTime, shortDate } = await import('../web/src/text.ts')
  const now = new Date(2026, 11, 1, 12, 0)
  const at = (d: Date) => d.toISOString()
  const today = new Date(2026, 11, 1, 0, 19), yesterday = new Date(2026, 10, 30, 19, 38), before = new Date(2026, 10, 28, 7, 5)
  expect(headTime(at(today), now)).toBe(clock(at(today)))
  expect(headTime(at(yesterday), now)).toBe(`Yesterday at ${clock(at(yesterday))}`)
  expect(headTime(at(before), now)).toBe(`${shortDate(before)} ${clock(at(before))}`)
  // Across a month and a year.
  expect(headTime(at(new Date(2026, 11, 31, 23, 0)), new Date(2027, 0, 1, 1, 0))).toMatch(/^Yesterday at /)
})

test("a message's links: from its words and its components, named by their words or their preview, never from code", async () => {
  const { linksOf } = await import('../web/src/text.ts')
  const base = { content: '', embeds: [], components: [] }
  expect(linksOf({ ...base, content: 'See https://example.com/a, then <https://example.com/b> and [the **docs**](https://example.com/c). Again https://example.com/a' })).toEqual([
    { url: 'https://example.com/a' },
    { url: 'https://example.com/b' },
    { url: 'https://example.com/c', title: 'the docs' },
  ])
  // An address written as code is not a link.
  expect(linksOf({ ...base, content: 'Run `curl http://127.0.0.1:8080/app/` or\n```\nhttp://localhost:3000\n```\nthen open https://example.com/live' })).toEqual([{ url: 'https://example.com/live' }])
  // An agent's message keeps its words in components.
  expect(linksOf({ ...base, components: [{ type: 17, components: [{ type: 10, content: 'Report: https://example.com/report' }] }] } as never)).toEqual([{ url: 'https://example.com/report' }])
  // Its preview lends the title and the picture; an embed's own address counts when the words have none.
  expect(linksOf({ ...base, content: 'https://example.com/post', embeds: [{ url: 'https://example.com/post', title: 'A post', thumbnail: { url: 'https://example.com/t.png', proxy_url: '/attachments/1/2/t.png?hm=x' } }, { url: 'https://example.com/other', title: 'Other' }] })).toEqual([
    { url: 'https://example.com/post', title: 'A post', picture: '/attachments/1/2/t.png?hm=x' },
    { url: 'https://example.com/other', title: 'Other' },
  ])
})

test('a line too short for an address shows none: a Discord link reads as the name it points to, or goes', async () => {
  const { linkless } = await import('../web/src/text.ts')
  const names = (id: string) => (id === '222' ? 'Voice loop and ops' : null)
  const link = (...ids: string[]) => [new URL('/channels', 'https://discord.com').href, ...ids].join('/')
  expect(linkless(`Latency notes from ${link('111', '222')}`, names)).toBe('Latency notes from #Voice loop and ops')
  expect(linkless(`See <${link('111', '222', '333')}> first`, names)).toBe('See #Voice loop and ops first')
  // A channel the client does not know, another site's address, and one cut short go, with their brackets.
  expect(linkless(`Notes (${link('111', '999')}) for later`, names)).toBe('Notes for later')
  expect(linkless('See https://hub.example.com/#/c/222/333, then http://192.0.2.7:4100/#/c/222', names)).toBe('See #Voice loop and ops, then #Voice loop and ops')
  expect(linkless('Read https://example.com/a/b, then reply', names)).toBe('Read, then reply')
  expect(linkless(`Continuing from the previous thread (${link('2049')}`, names)).toBe('Continuing from the previous thread')
  expect(linkless('No address here', names)).toBe('No address here')
})

// batch450 D1: a one-line preview (the DM list, notifications, reply previews) never shows a
// spoiler's words: it says Spoiler, as the chat hides them until tapped. Code keeps its bars.
test('plain hides a spoiler behind the word Spoiler, and leaves bars in code alone', () => {
  expect(plain('the code is ||hunter2|| for the gate')).toBe('the code is Spoiler for the gate')
  expect(plain('||<@1> knows|| and ||**bold** too||', () => 'Sam')).toBe('Spoiler and Spoiler')
  expect(plain('a ||two\nlines|| b')).toBe('a Spoiler b')
  expect(plain('||a ||b|| c||')).toBe('Spoiler b Spoiler')
  expect(plain('`a || b || c` stays')).toBe('a || b || c stays')
  expect(plain('\\||not a spoiler\\||')).toBe('||not a spoiler||')
})

// batch450 D3: a DM line's words are cut at 200 code points between tokens, never through a
// mention, emoji, timestamp or link; a spoiler or code span cut short is closed again.
const pad = (n: number) => 'x'.repeat(n)

test('a short message is kept whole', () => {
  expect(previewText('Fitting it Monday.')).toBe('Fitting it Monday.')
  expect(previewText(pad(PREVIEW_MAX))).toBe(pad(PREVIEW_MAX))
})

test('the cut never halves a token', () => {
  expect(previewText(`${pad(190)} <@123456789012345678> after`)).toBe(`${pad(190)} `)
  expect(previewText(`${pad(195)} <:latch:123456789012345678> after`)).toBe(`${pad(195)} `)
  expect(previewText(`${pad(195)} <t:1766000000:R> after`)).toBe(`${pad(195)} `)
  expect(previewText(`${pad(180)} https://example.com/a/very/long/path after`)).toBe(`${pad(180)} `)
  expect(previewText(`${'😀'.repeat(250)}`)).toBe('😀'.repeat(200))
})

test('a spoiler or code span cut short is closed, so the line keeps it hidden or literal', () => {
  const spoiled = previewText(`${pad(190)} ||the code is hunter2 for the gate||`)
  expect(spoiled.endsWith('||')).toBe(true)
  expect(plain(spoiled)).toBe(`${pad(190)} Spoiler`)
  expect(plain(previewText(`${pad(190)} \`a <@1> b and more code\``))).toBe(`${pad(190)} a <@1> b`)
})

// A message with no words previews as what it carries; a spoilered file (the SPOILER_ name, the
// flag or `spoiler`, as Media's isSpoiler) is named Spoiler, never by its file name or its kind.
test('a spoilered file previews as Spoiler, whichever way it is marked', () => {
  const base = { content: '', attachments: [], flags: 0, components: [] }
  const file = (more: object) => ({ id: '1', size: 1, url: 'x', filename: 'gate-code.pdf', content_type: 'application/pdf', ...more })
  expect(summary({ ...base, attachments: [file({})] as never })).toBe('gate-code.pdf')
  expect(summary({ ...base, attachments: [file({ filename: 'SPOILER_gate-code.pdf' })] as never })).toBe('Spoiler')
  expect(summary({ ...base, attachments: [file({ flags: 1 << 3 })] as never })).toBe('Spoiler')
  expect(summary({ ...base, attachments: [file({ spoiler: true })] as never })).toBe('Spoiler')
  expect(summary({ ...base, attachments: [file({ filename: 'SPOILER_plan.png', content_type: 'image/png' })] as never })).toBe('Spoiler')
  expect(summary({ ...base, attachments: [file({ spoiler: true }), file({ id: '2', filename: 'notes.pdf' })] as never })).toBe('Spoiler and 1 more')
})

// The one rule for a spoilered file's name in the app (web/src/spoiler-file.ts), on its own: however
// the file was marked, a line that names it says Spoiler; any other file keeps its name. (Here and
// not in a file of its own: the leaf imports the Attachment type from api.ts, so its test is an app
// test, and this file is already listed as one in both tsconfigs.)
test('a file is a spoiler by its SPOILER_ name, its flag or the hub\'s mark, and a line names it Spoiler', () => {
  const file = (more: object = {}) => ({ id: '1', size: 1, url: 'x', filename: 'gate-code.pdf', ...more })
  expect(isSpoiler(file())).toBe(false)
  expect(isSpoiler(file({ filename: 'SPOILER_gate-code.pdf' }))).toBe(true)
  expect(isSpoiler(file({ flags: 1 << 3 }))).toBe(true)
  expect(isSpoiler(file({ spoiler: true }))).toBe(true)
  // Another flag, or the word inside the name, is not the mark.
  expect(isSpoiler(file({ flags: 1 << 2 }))).toBe(false)
  expect(isSpoiler(file({ filename: 'not-a-SPOILER_.pdf' }))).toBe(false)
  expect(shownFileName(file())).toBe('gate-code.pdf')
  for (const marked of [{ filename: 'SPOILER_gate-code.pdf' }, { flags: 1 << 3 }, { spoiler: true }]) expect(shownFileName(file(marked))).toBe('Spoiler')
})

test('a time ahead says its day only where the hour alone would read as another day', () => {
  const now = new Date(2026, 11, 22, 14, 0).getTime(), HOUR = 3_600_000
  const says = (hours: number) => untilTime(now + hours * HOUR, now)
  expect(says(1)).toMatch(/^\D?0?3[:.]00|^15[:.]00/)
  expect(says(19)).toMatch(/^0?9[:.]00/)
  // A mute of 24 hours, made at 14:00, is not "until 14:00".
  for (const far of [24, 67]) expect(says(far)).toMatch(/^\p{L}+/u)
  expect(says(24 * 10)).toMatch(/\b1\b/)
})

test('a preview names what a file is: an M4A a bot sent as video/mp4 is a sound', () => {
  const line = (filename: string, content_type?: string) => summary({ content: '', attachments: [{ id: '1', filename, content_type, size: 9, url: '/x' }], flags: 0, components: [] } as never)
  expect([line('episode.M4A', 'video/mp4'), line('clip.mp4', 'video/mp4'), line('song.mp3', 'audio/mpeg'), line('plan.png', 'image/png'), line('notes.pdf', 'application/pdf')]).toEqual(['Audio', 'Video', 'Audio', 'Image', 'notes.pdf'])
})

test('a line that ends in "…" is given what a screen can show, some words at a time', () => {
  vi.stubGlobal('screen', { width: 390, height: 900 })
  try {
    const words = 'one word after the other and then some more '.repeat(200).trim(), line = lineOf(words)
    expect(line.join('')).toBe(`${words.slice(0, 300)}…`)
    expect(Math.max(...line.map((piece) => piece.length))).toBeLessThan(60)
    // Between words only: letters belong together, and so does an emoji made of several.
    for (const piece of line.slice(0, -1)) expect(piece).toMatch(/\s$/)
    expect(lineOf('Short.')).toEqual(['Short.'])
    expect(lineOf('')).toEqual([])
    const rocket = `${'a'.repeat(299)}🚀 and on`
    expect(lineOf(rocket).join('')).toBe(`${'a'.repeat(299)}…`)
  } finally { vi.unstubAllGlobals() }
})
