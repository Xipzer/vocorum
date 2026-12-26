// The names somebody may say in a chat, written as they should stand in the text, the likeliest first: what he says
// aloud there is written down by a recogniser that knows none of them (names-by-sound.ts puts them right).
//
//   a computer's agent wrote a voice note out ─▶ POST /hub/voice-names { message_id, text } ─▶ { text }
//   the Talk bot posts what was said          ─▶ talk-post.ts
//   a bot in a voice channel heard somebody   ─▶ POST /hub/voice-names { channel_id, user_id, text } ─▶ { text }
//
// What is written stands in the chat for all who read it, so a name is here only if every one of them may see it,
// the agent that works there as well.

import type http from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { ChannelType, MessageFlags } from 'discord-api-types/v10'
import { P, THREAD_TYPES } from './access.ts'
import { HttpError } from './auth.ts'
import { readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { namesBySound, spellNamesInTurns } from './names-by-sound.ts'
import { machineLabel } from './shown-name.ts'
import { botTokenKey } from './store.ts'

const MOST = 200
const KEPT_MS = 60_000
const LATEST = 60
// A name in what was written here: a capital inside a word, or one at its start in the middle of a sentence.
const WRITTEN = /(?<![\p{L}\p{N}_/.@#:-])\p{L}+\p{Lu}[\p{L}\p{N}]*(?![\w/.@:-])|(?<=[\p{Ll},] )\p{Lu}[\p{L}\p{N}]{2,}(?![\w/@:-])/gu
const NO_WORDS = /```[\s\S]*?(?:```|$)|`[^`]*`|<[^>]*>|https?:\S+/g
// What a bot writes under a voice note is what a recogniser heard.
const HEARD = /Transcribed message/
const COMMAND = /-(?:skill|agent|cmd)$/
const LONGEST = 100_000
// What was said does not wait longer for its names. The list goes on, for the next time.
const WAIT_MS = 150

type Who = { channelId: string; userId: string }
type List = { names: string[]; bySound: ReturnType<typeof namesBySound> }

const kept = new WeakMap<Hub, Map<string, { at: number; list: Promise<List> }>>()

export const namesFor = async (hub: Hub, who: Who): Promise<string[]> => (await listFor(hub, who)).names

/** Somebody is about to speak there: the list is ready by then. */
export const readyNames = (hub: Hub, who: Who) => void listFor(hub, who).catch(() => undefined)

/** What somebody said there, its names spelled as they are here. Without a list, or with one that is late, it is the text as it was. */
export async function spelledFor(hub: Hub, who: Who, text: string): Promise<string> {
  try {
    const list = await Promise.race([listFor(hub, who), sleep(WAIT_MS, null, { ref: false })])
    return list ? await spellNamesInTurns(text, list.bySound) : text
  } catch (error) {
    console.error('[voice-names] left as heard:', error instanceof Error ? error.message : error)
    return text
  }
}

export async function handleVoiceNames(hub: Hub, req: http.IncomingMessage, machine: string): Promise<{ text: string }> {
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed')
  const { message_id: id, channel_id: channelId, user_id: userId, text } = await readJson(req)
  if (id === undefined && typeof channelId === 'string' && typeof userId === 'string' && typeof text === 'string' && text.length <= LONGEST) {
    // It hears him there already.
    const hears = hub.botTokensIn(channelId).has(botTokenKey((req.headers.authorization ?? '').replace(/^Bot\s+/i, '')))
    if (!hears || !hub.voice.peopleIn(channelId).some((p) => p.user_id === userId)) throw new HttpError(403, 'Only a bot in this voice channel hears what is said there')
    return { text: await spelledFor(hub, { channelId, userId }, text) }
  }
  if (typeof id !== 'string' || !/^\d{1,20}$/.test(id) || typeof text !== 'string' || text.length > LONGEST) throw new HttpError(400, 'text is required, with message_id, or channel_id and user_id')
  const note = await hub.twin.prisma.message.findUnique({ where: { id }, select: { authorId: true, channelId: true, flags: true, channel: { select: { guildId: true } } } })
  if (!note?.channel.guildId || !(note.flags & MessageFlags.IsVoiceMessage) || !(await hub.machineInGuild(machine, note.channel.guildId))) throw new HttpError(404, 'Unknown voice note')
  return { text: await spelledFor(hub, { channelId: note.channelId, userId: note.authorId }, text) }
}

function listFor(hub: Hub, who: Who): Promise<List> {
  const all = kept.get(hub) ?? kept.set(hub, new Map()).get(hub)!
  const key = `${who.userId} ${who.channelId}`
  const now = Date.now()
  for (const [k, { at }] of all) if (now - at > KEPT_MS) all.delete(k)
  const had = all.get(key)
  if (had) return had.list
  const list = gather(hub, who).then((names) => ({ names, bySound: namesBySound(names) }))
  all.set(key, { at: now, list })
  list.catch(() => all.delete(key))
  return list
}

async function gather(hub: Hub, { channelId, userId }: Who): Promise<string[]> {
  const { prisma } = hub.twin
  const chat = await prisma.channel.findUnique({ where: { id: channelId } })
  if (!chat || !(await hub.access.can(userId, channelId, P.READ_MESSAGE_HISTORY))) throw new HttpError(404, 'Unknown channel')
  const [seen, channels, latest, members, commands, models] = await Promise.all([
    hub.threadReading.seenByAll(chat),
    hub.twin.channels.all(),
    prisma.message.findMany({ where: { channelId }, select: { content: true }, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }], take: LATEST }),
    chat.guildId ? prisma.guildMember.findMany({ where: { guildId: chat.guildId }, select: { nick: true, user: { select: { username: true, globalName: true } } } }) : [],
    chat.guildId ? prisma.applicationCommand.findMany({ where: { guildId: chat.guildId }, select: { name: true } }) : [],
    hub.modelCatalogues.get(userId, channelId),
  ])
  // A guest hears nothing of who and what else is here, nor of what was written before he came.
  if (!seen) return chat.name ? [chat.name] : []
  const above = channels.find((c) => c.id === chat.parentId)
  const open = channels.filter((c) => seen.has(c.id) && c.id !== chat.id && c.id !== above?.id)
  const threads = open.filter((c) => THREAD_TYPES.has(c.type)).sort((a, b) => Number(BigInt(b.lastMessageId ?? b.id) - BigInt(a.lastMessageId ?? a.id)))

  const times = new Map<string, number>()
  for (const { content } of latest) {
    if (HEARD.test(content)) continue
    for (const word of new Set(content.replace(NO_WORDS, ' ').match(WRITTEN))) times.set(word, (times.get(word) ?? 0) + 1)
  }
  const here = [...times].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).map(([word]) => word)

  const names = [
    chat.name, above?.name,
    ...members.map((m) => m.nick ?? m.user.globalName ?? m.user.username),
    // A computer is the name over its projects.
    ...open.filter((c) => c.type === ChannelType.GuildCategory).map((c) => machineLabel(hub.sessions.machineOf(c.name ?? '', c.guildId) ?? '')),
    ...here.slice(0, 40),
    ...threads.filter((c) => c.parentId === chat.parentId).slice(0, 20).map((c) => c.name),
    ...open.filter((c) => !THREAD_TYPES.has(c.type) && c.type !== ChannelType.GuildCategory).map((c) => c.name).slice(0, 60),
    ...(models?.models ?? []).slice(0, 30).map((m) => m.name.split(' · ').at(-1)),
    ...commands.filter((c) => COMMAND.test(c.name)).map((c) => c.name.replace(COMMAND, '')),
    ...threads.map((c) => c.name),
  ]
  const once = new Map<string, string>()
  for (const name of names) {
    const plain = name?.trim()
    if (plain && !once.has(plain.toLowerCase())) once.set(plain.toLowerCase(), plain)
    if (once.size === MOST) break
  }
  return [...once.values()]
}
