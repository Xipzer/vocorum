// Talk to a thread (voice.ts talk rooms): the Talk bot hears the person and posts what he said to the
// thread as his own message, marked talk: true, so the thread's agent answers it like a typed one.
//
//   POST /hub/talk/messages  (Bot token of the machine named "talk")
//     { channel_id, user_id, content, nonce?, joins?, unheard?, line? }
//     ─▶ he is in that thread's talk room now, from a device of his that is not revoked
//     ─▶ posted as him, with his permissions there (the same path as his own send), marked talk: true
//     ─▶ one row in talk_posts (who, from which device, which thread, which message, by which bot)
//
// Only while he is in the room and only into that thread: a turn heard just before he left is refused
// (409), never posted later. A nonce makes a retry after a lost answer the same message.
//
// `joins`: he only paused in his last turn (that message) and goes on. The hub writes one message with its words and
// these in its place, both or neither. Only for a turn this bot posted for him, there, from the same device, in the
// last minute, that nobody has answered or reacted to; the line a run begins with is no answer. Else 409.

// `unheard`: the agent's answers he has not heard, or not from the quoted words on. What he has read meanwhile is
// left out (voice.ts hasRead); the rest goes to that thread's bot with this one message (`obligation.with.unheard`,
// docs/delivery.md), and to nobody who reads the chat.
//
// The answer has `away` where nobody answers him now, and why: "Desk is asleep or off". That comes to the bot as TALK_AWAY
// {channel_id, why} where it is found out later, and with why: null once the computer is back.
//
// `line`: this Talk reads an answer aloud up to a line with --- alone. The bot is told the same way.

import type http from 'node:http'
import { HttpError } from './auth.ts'
import type { Grow } from './client-api.ts'
import { readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { TALK_MACHINE } from './machine-names.ts'
import { checkForSecrets } from './vault.ts'
import { spelledFor } from './voice-names.ts'

export { TALK_MACHINE }
const MAX_CHARS = 4000
const JOINS_MS = 60_000
const MOST_UNHEARD = 8
const RUN_BEGINS = /^-# \*using [^\n]*\*\s*$/

export async function postSpoken(hub: Hub, req: http.IncomingMessage, machine: string) {
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed')
  if (machine !== TALK_MACHINE) throw new HttpError(403, 'Only the Talk bot posts what was said in a talk room')
  const body = await readJson(req)
  const channelId = body['channel_id']
  const userId = body['user_id']
  const heard = body['content']
  const nonce = body['nonce']
  if (typeof channelId !== 'string' || typeof userId !== 'string') throw new HttpError(400, 'channel_id and user_id are required')
  if (typeof heard !== 'string' || !heard.trim() || heard.length > MAX_CHARS) throw new HttpError(400, `content: 1 to ${MAX_CHARS} characters`)
  if (nonce !== undefined && (typeof nonce !== 'string' || nonce.length > 25)) throw new HttpError(400, 'nonce: at most 25 characters')
  const talker = hub.voice.talker(channelId)
  if (!talker || talker.userId !== userId) throw new HttpError(409, 'He is not in the talk room of this thread now')
  const device = await hub.store.getDevice(talker.deviceId)
  if (!device || device.revokedAt || hub.userOf(device) !== userId) throw new HttpError(409, 'He is not in the talk room of this thread now')
  const joins = body['joins']
  if (joins !== undefined && typeof joins !== 'string') throw new HttpError(400, 'joins: a message id')
  const unheard = notHeard(body['unheard']).filter(({ id }) => !hub.voice.hasRead(channelId, id)).slice(-MOST_UNHEARD)
  const line = body['line']
  if (line !== undefined && typeof line !== 'boolean') throw new HttpError(400, 'line: true or false')
  const spelled = await spelledFor(hub, { channelId, userId }, heard)
  const content = spelled.length > MAX_CHARS ? heard : spelled
  checkForSecrets({ content })
  const grow = joins === undefined ? undefined : longer(hub, joins, content, { channelId, userId, deviceId: device.id, machine })
  const message = await hub.api.postMessage({ userId, device }, channelId, { content, ...(nonce !== undefined && { nonce, enforce_nonce: true }) }, { spoken: true, grow, unheard: unheard.map(({ from }) => from), line })
  await hub.store.db.execute({
    sql: 'INSERT OR IGNORE INTO talk_posts (message_id, channel_id, user_id, device_id, machine, at) VALUES (?, ?, ?, ?, ?, ?)',
    args: [message.id, channelId, userId, device.id, machine, Date.now()],
  })
  const away = await hub.voice.nobody(channelId)
  return away ? { ...message, away } : message
}

function notHeard(value: unknown): Array<{ id: string; from: string }> {
  if (value === undefined) return []
  const ok = (u: unknown) => typeof u === 'object' && u !== null && /^\d{1,20}$/.test(String((u as { id?: unknown }).id)) && typeof (u as { from?: unknown }).from === 'string' && (u as { from: string }).from.length <= 100
  if (!Array.isArray(value) || value.length > 40 || !value.every(ok)) throw new HttpError(400, 'unheard: up to 40 of { id, from }')
  return value
}

// The hearing may have ended the first half like a sentence.
const joined = (first: string, rest: string) => `${/^\p{Ll}/u.test(rest) ? first.replace(/\.$/, '') : first} ${rest}`

function longer(hub: Hub, id: string, rest: string, by: { channelId: string; userId: string; deviceId: string; machine: string }): Grow {
  const refuse = () => new HttpError(409, 'That turn is over')
  return async () => {
    const { rows: [post] } = await hub.store.db.execute({
      sql: 'SELECT at FROM talk_posts WHERE message_id = ? AND channel_id = ? AND user_id = ? AND device_id = ? AND machine = ?',
      args: [id, by.channelId, by.userId, by.deviceId, by.machine],
    })
    const first = post && Date.now() - Number(post['at']) < JOINS_MS ? await hub.twin.prisma.message.findUnique({ where: { id } }) : null
    if (!first) throw refuse()
    const content = joined(first.content, rest)
    if (content.length > MAX_CHARS) throw refuse()
    checkForSecrets({ content })
    return {
      content,
      inPlaceOf: {
        id,
        check: (old, later) => {
          if (!old || old.content !== first.content || old.editedTimestamp || old.pinned || old.reactions.length || later.some((m) => !m.bot || !RUN_BEGINS.test(m.content))) throw refuse()
        },
      },
    }
  }
}
