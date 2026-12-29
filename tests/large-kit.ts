// A made-up server of the largest size Vocorum is offered for, in a hub of its own: every row the real thing has, so that what is
// measured or tested with it goes through the hub, its answers and the page as it does there. Nothing in it is anybody's.
// Any test can use it: `const large = await startLarge()`, or a smaller one of the same shape (`startLarge({ messages: 2000 })`).
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import sharp from 'sharp'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub } from './helpers.ts'

export const LARGE = { groups: 25, channels: 300, threads: 1000, open: 200, people: 3000, here: 500, roles: 60, emoji: 500, pins: 200, messages: 100_000, behind: 2000, pictures: 60 }
export type LargeSize = typeof LARGE

const SOUNDS = ['ba', 'lo', 'mi', 'ra', 'ne', 'to', 'ka', 'su', 'vi', 'del', 'or', 'en', 'pa', 'ti', 'ma', 'zo', 'fe', 'li', 'gu', 'ri', 'sha', 'no', 'be', 'yu']
const WORDS = 'the build is green again and nobody knows why it failed on the first try so we look at what changed since Monday there was one new setting for the cache that made every second run read an old file I took it out and it works now can you test this on your side before we tell the others'.split(' ')
const COLOURS = [0x5865f2, 0x57f287, 0xfee75c, 0xeb459e, 0xed4245, 0x3498db, 0xe67e22, 0x9b59b6]
const DAY = 86_400_000

/** The same every time: a number from 0 to 1 for any place in it. */
const chance = (n: number) => { const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x) }
const pick = <T>(list: readonly T[], n: number) => list[Math.floor(chance(n) * list.length)]!
export const idAt = (ms: number, n = 0) => String((BigInt(Math.floor(ms) - 1420070400000) << 22n) + BigInt(n))
const word = (n: number) => pick(SOUNDS, n) + pick(SOUNDS, n + 0.3) + (chance(n + 0.6) > 0.5 ? pick(SOUNDS, n + 0.9) : '')
/** What somebody writes: mostly a line, now and then a paragraph, a list or some code. */
export function writes(n: number) {
  const some = (from: number, count: number) => Array.from({ length: count }, (_, i) => WORDS[(from + i) % WORDS.length]).join(' ')
  const start = Math.floor(chance(n) * WORDS.length), kind = chance(n + 0.5)
  if (kind < 0.8) return some(start, 3 + Math.floor(chance(n + 0.2) * 18))
  if (kind < 0.9) return `${some(start, 40)}\n\n${some(start + 9, 30)}`
  if (kind < 0.95) return `**${some(start, 4)}**\n- ${some(start + 4, 6)}\n- ${some(start + 10, 8)}\n- \`${some(start + 2, 2)}\``
  return `${some(start, 6)}\n\`\`\`ts\nconst ${word(n)} = await read('${word(n + 1)}')\nif (!${word(n)}) return null\n\`\`\``
}

/** A picture of its own colours: as large as a photo from a phone, or as small as an emoji. */
const picture = (n: number, width: number, height: number) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="hsl(${(n * 47) % 360} 60% 45%)"/><circle cx="50%" cy="50%" r="30%" fill="hsl(${(n * 83) % 360} 70% 65%)"/></svg>`))

/** What it is made of, by id: `chat` has all the messages, `quiet` some hundred, `behind` many he has not read, `unread` a few each; `threads`
 *  begins with the open ones, the newest first. `other`: a second server, a small one, and its channels. */
export type Large = { guildId: string; owner: string; other: string; others: string[]; groups: string[]; channels: string[]; chat: string; quiet: string; behind: string; unread: string[]; threads: string[]; people: string[]; roles: string[]; emoji: string[]; messages: string[] }

/** Its rows, written beside the hub: it reads them as it starts again. */
async function fill(hub: Hub, other: string, size: LargeSize, now: number): Promise<Large> {
  const { guildId, ownerUserId: owner } = hub.options.config, born = now - 700 * DAY, iso = (ms: number) => new Date(ms).toISOString().replace('Z', '+00:00')
  const of = (count: number, make: (i: number) => string) => Array.from({ length: count }, (_, i) => make(i))
  const roles = of(size.roles, (i) => idAt(born + i, 1)), people = of(size.people, (i) => idAt(born + 1000 * i, 2))
  const groups = of(size.groups, (i) => idAt(born + i, 3)), channels = of(size.channels, (i) => idAt(born + i, 4)), threads = of(size.threads, (i) => idAt(now - 90 * DAY - i * 1000, 5))
  // The one chat with all of it goes back a year and more; each other one has some of today and yesterday.
  const chat = channels[2]!, quiet = channels[3]!, behind = channels[6]!, others = of(30, (i) => idAt(born + i, 9))
  const every = Math.min(6 * 60_000, (400 * DAY) / size.messages), messages = of(size.messages, (i) => idAt(now - (size.messages - i) * every, 6))
  const pictures = await Promise.all(of(size.pictures, (i) => idAt(born + i, 7)).map(async (id, i) => hub.attachments.save({ id, filename: `picture-${i}.jpg`, contentType: 'image/jpeg', data: await picture(i, 1600, 1200).jpeg().toBuffer(), uploadedBy: 'test' })))
  const attached = (i: number) => { const p = pictures[i % pictures.length]!; return JSON.stringify([{ id: p.id, filename: p.filename, size: p.size, url: p.url, proxy_url: p.url, content_type: p.contentType, width: 1600, height: 1200 }]) }

  const rows: Array<[string, string[], Array<Array<string | number | null>>]> = [
    ['User', ['id', 'username', 'globalName', 'bot'], people.map((id, i) => [id, `${word(i)}${i}`, i % 3 ? `${word(i + 7)} ${word(i + 9)}` : null, i % 60 === 59 ? 1 : 0])],
    ['Role', ['id', 'guildId', 'name', 'color', 'hoist', 'position', 'permissions', 'mentionable'], roles.map((id, i) => [id, guildId, `${word(i + 40)} ${i}`, i % 4 ? pick(COLOURS, i) : 0, i % 5 ? 0 : 1, i + 1, '0', 1])],
    ['GuildMember', ['guildId', 'userId', 'nick', 'roles', 'joinedAt'], people.map((id, i) => [guildId, id, i % 9 ? null : word(i + 11), JSON.stringify(roles.filter((_, r) => chance(i * 61 + r) < (r % 5 ? 0.03 : 0.015))), iso(born + i * 1000)])],
    ['Channel', ['id', 'guildId', 'type', 'name', 'parentId', 'position', 'topic', 'createdAt', 'lastMessageId', 'messageCount', 'totalMessageSent', 'archived', 'archiveTimestamp', 'ownerId', 'memberCount'], [
      ...groups.map((id, i) => [id, guildId, 4, `${word(i + 20)} ${word(i + 21)}`, null, i, null, iso(born), null, 0, 0, 0, null, null, 0]),
      ...channels.map((id, i) => [id, guildId, i % 40 === 39 ? 2 : 0, `${word(i + 60)}-${word(i + 61)}-${i}`, groups[Math.floor((i * size.groups) / size.channels)]!, i, i % 3 ? null : writes(i + 5).slice(0, 90), iso(born), null, 0, 0, 0, null, null, 0]),
      ...others.map((id, i) => [id, other, 0, `${word(i + 400)}-${i}`, null, i, null, iso(born), null, 0, 0, 0, null, null, 0]),
      ...threads.map((id, i) => [id, guildId, 11, `${word(i + 200)} ${writes(i + 300).split('\n')[0]!.slice(0, 40)}`, channels[i < size.open ? i % 40 : i % size.channels]!, 0, null, iso(now - 90 * DAY), null, 0, 0, i < size.open ? 0 : 1, iso(now - i * 600_000), people[i % size.people]!, 3]),
    ]],
  ]
  const says = (id: string, channel: string, n: number, more: { attachments?: string; pinned?: number; reply?: string } = {}) => {
    const at = iso(Number(BigInt(id) >> 22n) + 1420070400000)
    return [id, channel, people[Math.floor(chance(n + 0.7) ** 2 * size.here)]!, writes(n), at, at, more.attachments ?? '[]', more.pinned ?? 0, more.reply ? 19 : 0, more.reply ? JSON.stringify({ message_id: more.reply, channel_id: channel, guild_id: guildId }) : null]
  }
  const said = messages.map((id, i) => says(id, chat, i, { ...(i % 25 === 7 && { attachments: attached(i) }), pinned: size.pins && i % Math.max(1, Math.floor(size.messages / size.pins)) === 3 ? 1 : 0, ...(i % 30 === 11 && i > 40 && { reply: messages[i - 5]! }) }))
  // By turns, so that the newest of the list is not one group.
  for (const [k, id] of [...channels.filter((c) => c !== chat), ...threads, ...others].entries()) {
    const count = id === quiet ? 300 : id === behind ? size.behind : k < size.channels ? 12 : 4, back = k < size.channels ? chance(k) * 20 * DAY : (k - size.channels) * 600_000
    for (let j = 0; j < count; j++) said.push(says(idAt(now - back - (count - j) * 90_000, 10 + k), id, k * 31 + j))
  }
  rows.push(['Message', ['id', 'channelId', 'authorId', 'content', 'timestamp', 'createdAt', 'attachments', 'pinned', 'type', 'messageReference'], said])

  // By the library the hub itself has the file open with: two of them in one process lose one another's locks.
  const db = new DatabaseSync(hub.options.paths.twinDb)
  db.exec('BEGIN IMMEDIATE')
  for (const [table, columns, list] of rows) {
    const add = db.prepare(`INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
    for (const row of list) add.run(...row)
  }
  db.exec(`UPDATE "Channel" SET "lastMessageId" = (SELECT MAX("id") FROM "Message" WHERE "channelId" = "Channel"."id"), "messageCount" = (SELECT COUNT(*) FROM "Message" WHERE "channelId" = "Channel"."id") WHERE "guildId" IN ('${guildId}', '${other}') AND "type" != 4`)
  db.exec('UPDATE "Channel" SET "totalMessageSent" = "messageCount" WHERE "messageCount" > 0')
  db.exec('COMMIT')
  db.close()
  const emoji = of(size.emoji, (i) => idAt(born + i, 8))
  for (const [i, id] of emoji.entries()) await hub.community.saveEmoji(guildId, id, `${word(i + 500)}_${i}`, false, await picture(i, 48, 48).png().toBuffer())
  // He has read all but for one that ran on without him, and the last of each seventh.
  const unread = channels.filter((c, i) => i % 7 === 5 && c !== behind), of1 = Map.groupBy(said, (row) => String(row[1]))
  await hub.store.setRead(owner, [...of1].map(([id, list]) => [id, String(list.at(id === behind ? -Math.min(1500, list.length) : unread.includes(id) ? -4 : -1)![0])]))
  return { guildId, owner, other, others, groups, channels, chat, quiet, behind, unread, threads, people, roles, emoji, messages }
}

/** These people have the app open: each a window of their own, a third of them in one of `channels`. */
export const hereNow = (hub: Hub, people: string[], channels: string[]) => {
  const presence = hub.presence as unknown as { open: () => object[] }, own = presence.open.bind(presence)
  const theirs = people.map((userId, i) => ({ userId, deviceId: `made-up-${i}`, name: 'phone', channelId: i % 3 ? null : channels[i % channels.length]!, visible: i % 6 !== 4 }))
  presence.open = () => [...own(), ...theirs]
}

/** `webDir`: the page it serves. The hub runs in the test's own process, as every test's does. */
export async function startLarge(some: Partial<LargeSize> = {}, { webDir = path.resolve(import.meta.dirname, '../web/dist'), port = 0, now = Date.now() } = {}) {
  const t = await startTestHub(), size = { ...LARGE, ...some }, device = await pairedDevice(t.hub)
  const other = await device.json<{ id: string }>('/client/guilds', { method: 'POST', json: { name: 'Another' } })
  const of = await fill(t.hub, other.id, size, now)
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port, webDir })
  await t.hub.start()
  hereNow(t.hub, of.people.slice(0, size.here), of.channels)
  return { ...t, of, size, cookie: device.cookie!, login: LOGIN, origin: `http://localhost:${t.hub.port}`, stop: () => t.cleanup() }
}
