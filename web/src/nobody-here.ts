// A chat that was an agent's and is nobody's here: a server brought over from Discord that no computer of this hub is in yet.
// What is written there is answered by nobody, and the line over the message box says so. Where people talk among themselves
// it never stands, nor where the agent's computer is only away: that one is in the server all the same.

import { footerRun, modelLine } from '../../src/thread-model.ts'
import { perMessage, sentAt } from './per-message.ts'
import { isToolLine } from './steps.ts'
import { byId, THREAD_TYPES, type store } from './store.ts'
import { hubNow } from './hub-clock.ts'

// A run's steps, or the line it begins or ends with.
const anAgents = perMessage((m) => Boolean(m.author.bot) && (modelLine(m.content) !== null || footerRun(m.content) !== null || m.content.split('\n').some(isToolLine)))

export function nobodyHere(d: typeof store.data, channelId: string): boolean {
  const s = d.state
  // A thread the hub does not list is known by having been opened.
  const chat = s && (byId(s.channels, channelId) ?? byId(s.threads, channelId) ?? d.opened[channelId])
  if (!s || !chat?.guild_id || !s.unattended_guilds?.includes(chat.guild_id)) return false
  const thread = THREAD_TYPES.has(chat.type)
  if (!thread && chat.type !== 0) return false
  const project = thread ? chat.parent_id && byId(s.channels, chat.parent_id) : chat
  const category = project && project.parent_id ? byId(s.channels, project.parent_id)?.name : undefined
  // Kimaki keeps its projects under a category of its name.
  return /^kimaki\b/i.test(category?.trim() ?? '') || Boolean(d.messages[channelId]?.list.some(anAgents))
}

const WEEK = 7 * 24 * 3_600_000

/** Somebody wrote last, and not long ago: an answer may still be waited for. Old chats brought over by the hundred stay quiet. */
export function awaitsAnswer(d: typeof store.data, channelId: string): boolean {
  const last = d.messages[channelId]?.list.at(-1)
  return last !== undefined && !last.author.bot && [0, 19].includes(last.type ?? 0) && hubNow() - sentAt(last) < WEEK
}
