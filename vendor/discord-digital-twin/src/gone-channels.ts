// A channel or thread that is deleted takes with it what others keep about it (a host's lists, a device's screen). They do
// that when they hear of it, so that they heard is owed as a new message is (send-once.ts): noted in the transaction that
// deletes it, and said again after a stop that came first.
import { ChannelType, GatewayDispatchEvents } from 'discord-api-types/v10'
import type { DiscordGateway } from './gateway.js'
import type { Channel, PrismaClient } from './generated/client.js'
import { channelToAPI } from './serializers.js'

export const GONE_CHANNEL_TABLES = [`CREATE TABLE IF NOT EXISTS "ChannelGone" ("id" TEXT NOT NULL PRIMARY KEY, "event" TEXT NOT NULL, "data" TEXT NOT NULL)`]

// Long enough for all who listen. Said once more after a stop within it, it changes nothing.
const HEARD_MS = 60_000
const THREADS: number[] = [ChannelType.AnnouncementThread, ChannelType.PublicThread, ChannelType.PrivateThread]
type Said = { id: string; event: string; data: string }

const said = (channel: Channel): Said => {
  const thread = THREADS.includes(channel.type)
  return {
    id: channel.id,
    event: thread ? GatewayDispatchEvents.ThreadDelete : GatewayDispatchEvents.ChannelDelete,
    data: JSON.stringify(thread ? { id: channel.id, guild_id: channel.guildId, parent_id: channel.parentId, type: channel.type } : channelToAPI(channel)),
  }
}

function tell(prisma: PrismaClient, gateway: DiscordGateway | undefined, all: Said[]) {
  for (const { event, data } of all) gateway?.broadcast(event as GatewayDispatchEvents.ThreadDelete, JSON.parse(data))
  // Not at the end of the program: what is left is said at the next start.
  setTimeout(() => void prisma.$executeRawUnsafe('DELETE FROM "ChannelGone" WHERE "id" IN (SELECT value FROM json_each(?))', JSON.stringify(all.map((s) => s.id))).catch(() => {}), HEARD_MS).unref()
}

/** A category's channels stand by themselves afterwards; a channel's threads go with it. All of it, or nothing. `before` runs
 *  between the two: once it is certain, and before anybody hears of it. */
export async function deleteChannel(prisma: PrismaClient, gateway: DiscordGateway | undefined, channel: Channel, before?: () => Promise<void>): Promise<void> {
  const children = await prisma.channel.findMany({ where: { parentId: channel.id } })
  const left = children.filter((c) => !THREADS.includes(c.type)), all = [...children.filter((c) => THREADS.includes(c.type)), channel].map(said)
  await prisma.$transaction([
    ...all.map((s) => prisma.$executeRawUnsafe('INSERT OR REPLACE INTO "ChannelGone" ("id", "event", "data") VALUES (?, ?, ?)', s.id, s.event, s.data)),
    ...(left.length ? [prisma.channel.updateMany({ where: { id: { in: left.map((c) => c.id) } }, data: { parentId: null } })] : []),
    ...all.map((s) => prisma.channel.delete({ where: { id: s.id } })),
  ])
  await before?.()
  for (const moved of left) gateway?.broadcast(GatewayDispatchEvents.ChannelUpdate, channelToAPI({ ...moved, parentId: null }))
  tell(prisma, gateway, all)
}

/** At start. Answers those said again; one that is there again meanwhile is not gone. */
export async function announceGone(prisma: PrismaClient, gateway: DiscordGateway, before?: (id: string, guildId: string | null) => Promise<void>): Promise<number> {
  const owed = await prisma.$queryRawUnsafe<Said[]>('SELECT "id", "event", "data" FROM "ChannelGone"')
  if (!owed.length) return 0
  const back = new Set((await prisma.channel.findMany({ where: { id: { in: owed.map((s) => s.id) } }, select: { id: true } })).map((c) => c.id))
  const gone = owed.filter((s) => !back.has(s.id))
  for (const s of gone) await before?.(s.id, (JSON.parse(s.data) as { guild_id?: string | null }).guild_id ?? null)
  tell(prisma, gateway, gone)
  if (back.size) await prisma.$executeRawUnsafe('DELETE FROM "ChannelGone" WHERE "id" IN (SELECT value FROM json_each(?))', JSON.stringify([...back]))
  return gone.length
}
