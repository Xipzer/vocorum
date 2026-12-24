// A thread also stands in its channel: on the message it was started from (`thread`, with its name and counts) and in the
// line "X started a thread: name". Someone who sees the channel and not the thread gets both without it. Likewise the
// thread and the computer an agent wrote from (writers.ts).
import { MessageFlags, MessageType } from 'discord-api-types/v10'
import type { Access } from './access.ts'
import type { Hub } from './hub.ts'
import type { Writer } from './writers.ts'

type Marked = { author?: { id?: string; writer?: Writer }; last_message?: { writer?: Writer } | null; type?: number; content?: string; flags?: number; thread?: { id: string }; message_reference?: { channel_id?: string } }

const threadIn = (message: Marked): string | null => message.thread?.id ?? (message.type === MessageType.ThreadCreated ? message.message_reference?.channel_id ?? null : null)

// One that is gone was perhaps hidden: its name in the old line is the hub owner's alone.
const mayKnow = async (access: Access, userId: string, thread: string) => access.isHubOwner(userId) || (await access.can(userId, thread, 0n))

function withoutThread<T extends Marked>(message: T): T {
  const { thread: _, ...rest } = message
  const bare = { ...rest, ...(message.thread && { flags: (message.flags ?? 0) & ~MessageFlags.HasThread }) } as T
  if (message.type !== MessageType.ThreadCreated) return bare
  const { message_reference: __, ...line } = bare
  return { ...line, content: '' } as T
}

/** It names something that is not everybody's to know who reads it. */
export const marked = (message: Marked) => threadIn(message) !== null || message.author?.writer !== undefined || message.last_message?.writer !== undefined

/** An author, or the last line of a chat, as this person may have it. */
export const writerAsRead = async <T extends { writer?: Writer }>(hub: Hub, userId: string, it: T): Promise<T> => (it.writer ? { ...it, writer: await hub.writers.known(userId, it.writer) } : it)

/** A message, or a chat with its last one, as this person may have it. */
export async function asRead<T extends object>(hub: Hub, userId: string, message: T): Promise<T> {
  const thread = threadIn(message)
  const own: T & Marked = thread && !(await mayKnow(hub.access, userId, thread)) ? withoutThread(message) : message
  if (!own.author?.writer && !own.last_message?.writer) return own
  return { ...own, ...(own.author && { author: await writerAsRead(hub, userId, own.author) }), ...(own.last_message && { last_message: await writerAsRead(hub, userId, own.last_message) }) }
}
