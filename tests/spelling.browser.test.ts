// Which text has its spelling checked while it is typed (web/src/spelling.ts): the message box, but not while one run of
// it without a sentence's end is so long that WebKit would hold the box after each word. Both engines (FOLD_ENGINE=webkit).

import { ChannelType, type TextChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { longRun } from '../web/src/spelling.ts'

let f: Fold
let channel: TextChannel

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const guild = await f.demo.bot.guilds.fetch(f.hub.options.config.guildId)
  channel = (await guild.channels.create({ name: 'laptop', type: ChannelType.GuildText })) as TextChannel
}, 180_000)
afterAll(async () => { await f?.stop() })

test('a long run is one without a line or a sentence that ends', () => {
  expect(longRun('')).toBe(false)
  expect(longRun('word '.repeat(200))).toBe(false)
  expect(longRun('word '.repeat(201))).toBe(true)
  expect(longRun('A sentence of some words. '.repeat(900))).toBe(false)
  expect(longRun('a line of a log\n'.repeat(900))).toBe(false)
  expect(longRun('Short. ' + '/a/path.of.names'.repeat(100))).toBe(true)
})

test.skipIf(!behaviour)('the message box is checked, and not under a pasted line that never ends', async () => {
  const p = await f.page({ width: 1180, height: 820 }, {}, {})
  await f.go(p, `#/c/${channel.id}`)
  const box = p.locator('.composer textarea')
  await box.waitFor()
  const checked = () => box.evaluate((el) => (el as HTMLTextAreaElement).spellcheck)
  expect(await checked()).toBe(true)
  await box.focus()
  await p.keyboard.insertText('{"id":7,"name":"sample"},'.repeat(100))
  await expect.poll(checked).toBe(false)
  await p.keyboard.type('more')
  expect(await checked()).toBe(false)
  await box.fill('A few words.')
  await expect.poll(checked).toBe(true)
  await p.context().close()
}, 120_000)
