// A bot's page of a chat (GET /channels/:id/messages): what Discord gives for before, after and limit, and only that
// page is read. All of a long chat was, for its last five messages too, and the server stood still meanwhile.
import { StatementSync } from 'node:sqlite'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { ChannelType } from 'discord-api-types/v10'
import { DigitalDiscord } from 'discord-digital-twin/src'
import { snowflakeDate } from 'discord-digital-twin/src/snowflake'

let discord: DigitalDiscord, channel: string
// Ids have 18 digits until July 2022 and 19 since: the first 60 here end where the others begin.
const ids = Array.from({ length: 120 }, (_, i) => String(1_000_000_000_000_000_000n + BigInt(i - 60) * 50_000_000n + 7n))

beforeAll(async () => {
  discord = new DigitalDiscord({
    guild: { name: 'Server' },
    channels: [{ name: 'general', type: ChannelType.GuildText }, { name: 'other', type: ChannelType.GuildText }],
    users: [{ username: 'sam' }, { username: 'robin' }],
  })
  await discord.start()
  const channels = await discord.prisma.channel.findMany({ orderBy: { name: 'asc' } })
  const people = await discord.prisma.user.findMany({ where: { bot: false } })
  channel = channels[0]!.id
  for (const [i, id] of ids.entries()) await discord.prisma.message.create({ data: { id, channelId: i === 30 ? channels[1]!.id : channel, authorId: people[i % 2]!.id, content: `message ${i}`, timestamp: snowflakeDate(id) } })
})
afterEach(() => void vi.restoreAllMocks())
afterAll(() => discord.stop())

const page = async (query = '') => {
  const res = await fetch(`${discord.restUrl}/v10/channels/${channel}/messages${query}`, { headers: { authorization: `Bot ${discord.botToken}` } })
  expect(res.status).toBe(200)
  return ((await res.json()) as Array<{ content: string; author: { username: string } }>).map((m) => Number(m.content.split(' ')[1]))
}
// Message 30 is in the other channel.
const down = (from: number, count: number) => Array.from({ length: 120 }, (_, i) => from - i).filter((i) => i >= 0 && i !== 30).slice(0, count)
const up = (from: number, count: number) => Array.from({ length: 120 }, (_, i) => from + i).filter((i) => i < 120 && i !== 30).slice(0, count)

test('the newest first, the oldest first after a message, over the border from 18 to 19 digits', async () => {
  expect(await page()).toEqual(down(119, 50))
  expect(await page('?limit=5')).toEqual(down(119, 5))
  expect(await page('?limit=500')).toEqual(down(119, 100))
  expect(await page(`?limit=20&before=${ids[70]}`)).toEqual(down(69, 20))
  expect(await page(`?limit=20&after=${ids[50]}`)).toEqual(up(51, 20))
  expect(await page(`?before=${ids[64]}&after=${ids[55]}`)).toEqual(up(56, 8))
  expect(await page(`?limit=3&before=${ids[1]}`)).toEqual([0])
  expect(await page(`?after=${ids[119]}`)).toEqual([])
})

test('a place where no message is, or one of another channel, is a place too', async () => {
  expect(await page(`?limit=2&before=${BigInt(ids[70]!) - 1n}`)).toEqual([69, 68])
  expect(await page(`?limit=2&after=${BigInt(ids[70]!) + 1n}`)).toEqual([71, 72])
  expect(await page(`?limit=2&before=${ids[30]}`)).toEqual([29, 28])
  expect(await page(`?limit=2&after=${ids[30]}`)).toEqual([31, 32])
})

test('no more is read than the page', async () => {
  let rows = 0
  const all = StatementSync.prototype.all
  vi.spyOn(StatementSync.prototype, 'all').mockImplementation(function (this: StatementSync, ...args) {
    const found = all.apply(this, args)
    if (/FROM `main`.`Message`/.test(this.sourceSQL)) rows += found.length
    return found
  })
  await page('?limit=5')
  expect(rows).toBe(5)
})
