// A thread also stands in its channel: on the message it was started from (`thread`, with its name and counts) and in the
// line "X started a thread: name". Someone who sees the channel and not the thread gets both without it.
import { MessageFlags, MessageType } from 'discord-api-types/v10'
import type { Access } from './access.ts'

type Marked = { type?: number; content?: string; flags?: number; thread?: { id: string }; message_reference?: { channel_id?: string } }

export const threadIn = (message: Marked): string | null => message.thread?.id ?? (message.type === MessageType.ThreadCreated ? message.message_reference?.channel_id ?? null : null)

// One that is gone was perhaps hidden: its name in the old line is the hub owner's alone.
export const mayKnow = async (access: Access, userId: string, thread: string) => access.isHubOwner(userId) || (await access.can(userId, thread, 0n))

export function withoutThread<T extends Marked>(message: T): T {
  const { thread: _, ...rest } = message
  const bare = { ...rest, ...(message.thread && { flags: (message.flags ?? 0) & ~MessageFlags.HasThread }) } as T
  if (message.type !== MessageType.ThreadCreated) return bare
  const { message_reference: __, ...line } = bare
  return { ...line, content: '' } as T
}
