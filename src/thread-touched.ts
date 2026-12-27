// When somebody last wrote in a thread: a person, or an agent's answer. The lines a bot adds about its own
// state (small text: a turn's footer, a model switched) are not that. A thread's last_message_id counts them,
// so one switch of every thread's model makes them all look new.

import type { DigitalDiscord } from '../vendor/discord-digital-twin/src/index.ts'

const MODEL_SET = 'Model set for this session:'
export const isStatusLine = (content: string) => /^\s*-# /.test(content) || content.startsWith(MODEL_SET)
// A message, a reply, a command's answer.
const WRITTEN = new Set([0, 19, 20, 23])

/** Each open thread's newest message somebody wrote, or null. */
export async function threadsTouched(prisma: DigitalDiscord['prisma']): Promise<Array<{ id: string; touched: string | null }>> {
  return prisma.$queryRawUnsafe(
    `SELECT c."id", (SELECT m."id" FROM "Message" m WHERE m."channelId" = c."id"
       AND (m."content" <> '' OR m."components" LIKE '%"content":"%' OR (SELECT u."bot" FROM "User" u WHERE u."id" = m."authorId") = 0)
       AND ltrim(m."content") NOT LIKE '-# %' AND m."content" NOT LIKE '${MODEL_SET}%'
       ORDER BY m."timestamp" DESC, m."id" DESC LIMIT 1) AS "touched"
     FROM "Channel" c WHERE c."type" IN (10, 11, 12) AND c."archived" = 0`)
}

/** Discord's rule: writing in a closed thread opens it, unless it is locked. So an agent that is woken in one
 *  he closed is seen again. History being brought in is older than the closing, and opens nothing. */
export async function reopenOnMessage(twin: DigitalDiscord, m: { id?: string; channel_id?: string; type?: number; content?: string; timestamp?: string }) {
  if (!m.id || !m.channel_id || !WRITTEN.has(m.type ?? 0) || isStatusLine(m.content ?? '')) return
  const at = Date.parse(m.timestamp ?? '')
  if (!(at > Date.now() - 300_000)) return
  const thread = await twin.prisma.channel.findUnique({ where: { id: m.channel_id }, select: { archived: true, locked: true, archiveTimestamp: true } })
  if (thread?.archived && !thread.locked && at > (thread.archiveTimestamp?.getTime() ?? 0)) await twin.simulateThreadArchive({ channelId: m.channel_id, archived: false })
}
