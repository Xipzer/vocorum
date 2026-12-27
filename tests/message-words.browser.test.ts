// A message without a text of its own, wherever a line says what a message says: a table or a callout, whose words are
// inside its components (src/message-words.ts), and a file. In the Messages list and on a thread's card in the same
// words, live, changed and after a reload; and in the places that ask about a message or tell of a new one.
import path from 'node:path'
import { AttachmentBuilder } from 'discord.js'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { generateSnowflake } from 'discord-digital-twin/src/snowflake'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold, robin = '', dm = ''
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const owner = await pairedDevice(f.hub, 'dm-maker')
  robin = (await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'robin' } })).user.id
  dm = (await owner.json('/client/dms', { method: 'POST', json: { user_id: robin } })).id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Said = { content?: string; components?: unknown[]; attachments?: unknown[] }
const box = (...texts: string[]) => ({ type: 17, components: texts.map((content) => ({ type: 10, content })) })
const file = (filename: string) => ({ id: generateSnowflake(), filename, content_type: 'text/csv', size: 3, url: `${f.hub.localUrl}/attachments/1/${filename}`, proxy_url: `${f.hub.localUrl}/attachments/1/${filename}` })
const write = async (channelId: string, authorId: string, said: Said, id = generateSnowflake()) => {
  await f.hub.twin.mirrorMessage({ id, channelId, authorId, content: '', timestamp: new Date(), ...said } as Parameters<typeof f.hub.twin.mirrorMessage>[0])
  return id
}

const kinds: Array<[what: string, first: () => Said, words: string, then: () => Said, now: string]> = [
  ['a table', () => ({ components: [box('## Left out', '901: a **comma**')] }), 'Left out 901: a comma', () => ({ components: [box('902: no date')] }), '902: no date'],
  ['a covered box', () => ({ components: [{ ...box('901: a comma'), spoiler: true }] }), 'Spoiler', () => ({ components: [box('901: a comma')] }), '901: a comma'],
  ['a file', () => ({ attachments: [file('rows.csv')] }), '1 file', () => ({ attachments: [file('rows.csv'), file('dates.csv')] }), '2 files'],
]
for (const [what, first, words, then, now] of kinds) test.skipIf(!behaviour)(`${what} is said in the Messages list and on a thread's card alike: as it comes, changed, and after a reload`, async () => {
  const list = await f.page('phone', {}, { ios: true }), chat = await f.page('desktop')
  try {
    const at = f.demo.website, thread = await at.threads.create({ name: `Import: ${what}`, startMessage: (await at.send(`Import: ${what}`)).id })
    const messages = async (p: Page) => {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.rail-item[aria-label="Direct Messages"]').first().tap()
    }
    const line = list.locator('.dm-list .dm-row', { hasText: 'robin' }).locator('.dm-last'), card = chat.locator(`.thread-card[href="#/c/${thread.id}"]`).first().locator('.thread-card-last')
    const text = async (of: Locator) => (await of.textContent({ timeout: 500 }).catch(() => ''))!.trim()
    const read = async () => ({ list: await text(line), card: await text(card) })
    const say = async (words: string, when: string) => {
      const both = { list: `robin: ${words}`, card: words }
      await expect.poll(read, { timeout: 5000 }).toEqual(both).catch(() => {})
      expect.soft(await read(), when).toEqual(both)
    }
    await messages(list)
    await f.go(chat, `#/c/${at.id}`)
    const ids = [await write(dm, robin, first()), await write(thread.id, f.hub.options.config.botUserId, first())] as const
    await say(words, 'as it comes')
    await write(dm, robin, then(), ids[0])
    await write(thread.id, f.hub.options.config.botUserId, then(), ids[1])
    await say(now, 'changed')
    await Promise.all([list, chat].map((p) => p.reload()))
    await messages(list)
    await say(now, 'after a reload')
  } finally { await Promise.all([list, chat].map((p) => p.context().close())) }
}, 60_000)

test.skipIf(!behaviour)('the menu of such a message, what it asks, its quote, choice and search result, and the notice of a new one say its words', async () => {
  const p = await f.page('desktop')
  try {
    const at = f.demo.website, id = await write(at.id, f.hub.options.config.botUserId, { components: [box('901: a **comma**')] }), words = '901: a comma'
    await f.go(p, `#/c/${at.id}`)
    const sheet = p.locator('.sheet'), under = sheet.locator('.sheet-sub')
    const ask = async (item?: string) => {
      await p.locator(`#m-${id}`).click({ button: 'right' })
      if (item) await p.getByRole('menuitem', { name: item, exact: true }).click()
    }
    const said = (of: Locator) => of.textContent({ timeout: 1000 }).catch(() => null)
    await ask()
    expect.soft(await said(under), 'its menu').toBe(words)
    await p.keyboard.press('Escape')
    for (const [item, asks] of [['Pin Message', 'Pin message?'], ['Delete Message', 'Delete message?']] as const) {
      await ask(item)
      await sheet.getByText(asks).waitFor()
      expect.soft(await said(under), asks).toBe(words)
      await p.keyboard.press('Escape')
      await sheet.waitFor({ state: 'detached' })
    }
    await ask('Forward')
    expect.soft(await said(p.locator('.message-quote > span')), 'its quote').toBe(words)
    await p.keyboard.press('Escape')
    await p.locator('.message-quote').waitFor({ state: 'detached' })
    await ask('Create Thread')
    const name = p.getByRole('textbox', { name: 'Thread Name' })
    expect.soft(await name.inputValue(), 'the name of a thread from it').toBe(words)
    await p.keyboard.press('Escape')
    await name.waitFor({ state: 'detached' })
    await write(dm, robin, { components: [box('902: no date')] })
    await p.locator('.notice').waitFor()
    expect.soft(await said(p.locator('.notice .notice-text')), 'the notice').toBe('902: no date')
    await p.keyboard.press('Control+Shift+F')
    await p.locator('.search-page-field input').fill(`in:${at.id}`)
    const found = p.locator(`[data-result="${id}"]`)
    await found.waitFor()
    expect.soft(await said(found.locator('.snippet')), 'a search for no words').toBe(words)
    await ask('Select Messages')
    expect.soft(await p.locator(`[data-pick-id="${id}"]`).getAttribute('aria-label'), 'its choice').toContain(`: ${words}`)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('one that has a picture too says its words in the pins and the Inbox, and opened in Mentions it keeps its lines', async () => {
  const at = f.demo.website, picture = { type: 12, items: [{ media: { url: 'attachment://tide.png' } }] }
  const sent = await at.send({ flags: 32768, components: [box(`<@${f.owner}> **The tide is low.**\n- The *rope* is too short.`), picture], files: [new AttachmentBuilder(path.resolve(import.meta.dirname, '../web/public/icon-192.png'), { name: 'tide.png' })] } as never)
  await sent.pin()
  const words = '@owner The tide is low. • The rope is too short.', shown = async (of: Locator) => (await of.innerText({ timeout: 5000 })).trim().split('\n')
  const p = await f.page('desktop', { mentionsDensity: 'all' })
  try {
    await f.go(p, `#/c/${at.id}`)
    await p.getByRole('button', { name: 'Pinned Messages', exact: true }).click()
    const pin = p.locator('.pins-panel .pin').first()
    await pin.locator('img[src*="attachments"]').waitFor()
    expect.soft(await shown(pin.locator('.pin-body')), 'the pins').toEqual([words])
    await f.go(p, '#/inbox')
    const row = p.locator('.mentions-page .cm-row', { hasText: 'The tide is low' })
    await row.locator('.cm-main').click()
    expect.soft(await shown(row.locator('.cm-body')), 'opened in Mentions').toEqual(['@owner The tide is low.', '• The rope is too short.'])
    await p.getByRole('button', { name: 'Show mention cards' }).click()
    expect.soft(await shown(p.locator(`.inbox-panel .mention-row[data-mention="${sent.id}"] .cm-text`)), 'the cards of the Inbox').toEqual([words, 'tide.png'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a thread that starts with one says it in the Threads panel, and a request named in one has its card', async () => {
  const at = f.demo.website, bot = f.hub.options.config.botUserId, p = await f.page('desktop')
  try {
    const asked = await f.hub.requests.create({ method: 'POST', route: `/client/guilds/${f.hub.options.config.guildId}/invites`, body: { username: 'sam' }, reason: 'Sam helps on the quay', origin: 'an agent' })
    const id = await write(at.id, bot, { components: [box('903: **two** rows', `[Let Sam in](${f.origin}/#/requests/${asked.id})`)] })
    const thread = await at.threads.create({ name: 'Rows to look at', startMessage: id })
    await f.go(p, `#/c/${at.id}`)
    await p.locator(`#m-${id} .inline-requests`).getByText('Sam helps on the quay').waitFor()
    await p.locator('.chat-header').getByRole('button', { name: 'Threads', exact: true }).click()
    expect(await p.locator(`.panel-thread[data-thread="${thread.id}"] .ov-line`).innerText()).toBe('903: two rows Let Sam in')
  } finally { await p.context().close() }
}, 60_000)
