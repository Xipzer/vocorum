// has:link and the app's Links rows. The hub's index says which messages have a link; the app
// draws a row for each link it finds in them (web/src/text.ts, linksOf). The two must agree on
// what a link is, or a result comes back with no row to show.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { hasLink } from '../src/search.ts'
import { linksOf } from '../web/src/text.ts'
import type { Message } from '../web/src/api.ts'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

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

const words = (content: string) => ({ content })
// An agent's message keeps its words in components.
const card = (content: string) => ({ flags: 1 << 15, components: [{ type: 17, components: [{ type: 10, content }] }] })

// What is sent, and whether the app has a Links row for it.
const SENT: Array<[name: string, message: object, link: boolean]> = [
  ['a bare address', words('Docs at https://example.com/docs.'), true],
  ['an address in angle brackets', words('<https://example.com/b>'), true],
  ['words that link', words('[the docs](https://example.com/c)'), true],
  ['an address as inline code', words('Run `curl http://127.0.0.1:8080/app/` first'), false],
  ['an address in a code block', words('Start it:\n```\nhttp://localhost:3000\n```'), false],
  ['code, then a real address', words('Run `curl http://127.0.0.1:8080/` then open https://example.com/live'), true],
  ['an address in a card', card('Report: https://example.com/report'), true],
  ['an address as code in a card', card('Try `http://localhost:5173` in a browser'), false],
  ['an address between two marks that are not one code', { flags: 1 << 15, components: [{ type: 10, content: 'A ` at https://example.com/one' }, { type: 10, content: 'and ` alone' }] }, true],
  ['a preview with its own address', { embeds: [{ title: 'A post', url: 'https://example.com/post' }] }, true],
  ["an address only in a preview's words", { embeds: [{ title: 'Note', description: 'see https://example.com/inside' }] }, false],
  ['a scheme with nothing after it', words('the scheme is https:// and nothing else'), false],
  ['an address cut off in its host', words('Take over the work from https://exam'), false],
  ['an address cut off with dots', words('see https://example.com/chan… and <http://localhos…>'), false],
  ['a machine by its bare name, with a path', words('http:' + '//counter/status'), true],
  ['this computer', words('open http://localhost:3000'), true],
  ['a picture in a gallery', { flags: 1 << 15, components: [{ type: 12, items: [{ media: { url: 'https://example.com/a.png' } }] }] }, false],
]

test('has:link answers the messages the app has a Links row for, and no other', async () => {
  const thread = await general.threads.create({ name: 'Links' })
  const names = new Map<string, string>()
  for (const [name, message] of SENT) names.set((await thread.send(message as never)).id, name)
  await t.hub.search.flush()

  // The app's own rule says which of them have a row.
  const shown = (await phone.json<{ messages: Message[] }>(`/client/channels/${thread.id}/messages`)).messages
  expect(shown.length).toBe(SENT.length)
  const rows = new Map(shown.map((m) => [names.get(m.id)!, linksOf(m).length > 0]))
  expect(SENT.map(([name]) => [name, rows.get(name)])).toEqual(SENT.map(([name, , link]) => [name, link]))

  const found = await phone.json<{ total: number; results: Array<{ message: Message }> }>(`/client/search?q=${encodeURIComponent(`has:link in:${thread.id}`)}`)
  const answered = new Set(found.results.map((r) => names.get(r.message.id)))
  expect(SENT.map(([name]) => name).filter((name) => answered.has(name))).toEqual(SENT.filter(([, , link]) => link).map(([name]) => name))
  expect(found.total).toBe(SENT.filter(([, , link]) => link).length)
  // Every result has at least one row.
  for (const r of found.results) expect([names.get(r.message.id), linksOf(r.message).length > 0]).toEqual([names.get(r.message.id), true])
})

test('the hub and the app agree on what a link is, text by text', () => {
  const texts = [
    'https://example.com',
    'see https://example.com/a, then more',
    'a dot after it https://example.com.',
    '(https://example.com/x)',
    '[a](https://a)',
    '[a](<https://example.com/in angle brackets>)',
    '[not a link] (https://)',
    '<https://a>',
    'https://a',
    'https://ab',
    'https://ab/c',
    'https://localhost',
    'https://localhosting',
    'http://[::1]/x',
    'https://exam…',
    'HTTPS://EXAMPLE.COM/upper',
    'http://localhost:3000',
    'ftp://example.com',
    'https://',
    'https:// example.com',
    '<@123> https://example.com/after-a-mention',
    '`https://example.com`',
    '``https://example.com``',
    '`a line ends\nhttps://example.com/on-the-next` line',
    '```\nhttps://example.com\n``` and `https://example.com/b`',
    '```\nhttps://example.com\n``` and https://example.com/b',
    '``` a block never closed https://example.com/open',
    '`code never closed https://example.com/open',
    'a ` b https://example.com/between ` c',
    '',
  ]
  const messages: Array<{ content: string; components: unknown[]; embeds: unknown[] }> = [
    ...texts.map((content) => ({ content, components: [], embeds: [] })),
    // A section's words count; a button's address is not in the message's words.
    { content: '', components: [{ type: 9, components: [{ type: 10, content: 'In a section https://example.com/s' }], accessory: { type: 2, style: 5, label: 'Open', url: 'https://example.com/button' } }], embeds: [] },
    { content: '', components: [{ type: 1, components: [{ type: 2, style: 5, label: 'Open', url: 'https://example.com/button' }] }], embeds: [] },
    { content: '', components: [{ type: 9, components: [], accessory: { type: 10, content: 'beside https://example.com/accessory' } }], embeds: [] },
    // Code opened in the words and closed in a component is two lines; in two components, one.
    { content: 'open `', components: [{ type: 10, content: 'closed ` https://example.com/x' }], embeds: [] },
    { content: '', components: [{ type: 10, content: 'open `' }, { type: 10, content: 'closed ` https://example.com/x' }], embeds: [] },
    { content: '', components: [{ type: 10, content: 'open `https://example.com/x' }, { type: 10, content: 'closed `' }], embeds: [] },
    { content: '', components: [], embeds: [{ url: 'HTTPS://EXAMPLE.COM' }] },
    { content: '', components: [], embeds: [{ url: 'mailto:someone@example.com' }] },
    { content: '', components: [], embeds: [{ title: 'https://example.com/title', description: 'https://example.com/words' }] },
    { content: '`https://example.com/code`', components: [], embeds: [{ url: 'https://example.com/code' }] },
  ]
  const app = (m: (typeof messages)[number]) => linksOf(m as never).length > 0
  expect(messages.map((m) => [m, hasLink(m as never)])).toEqual(messages.map((m) => [m, app(m)]))
  // Both answers are in the list, or it proves nothing.
  expect(messages.filter(app).length).toBeGreaterThan(8)
  expect(messages.filter((m) => !app(m)).length).toBeGreaterThan(8)
})
