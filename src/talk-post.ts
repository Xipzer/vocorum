// Talk to a thread (voice.ts talk rooms): the Talk bot hears the person and posts what he said to the
// thread as his own message, marked talk: true, so the thread's agent answers it like a typed one.
//
//   POST /hub/talk/messages  (Bot token of the machine named "talk")
//     { channel_id, user_id, content, nonce? }
//     ─▶ he is in that thread's talk room now, from a device of his that is not revoked
//     ─▶ posted as him, with his permissions there (the same path as his own send), marked talk: true
//     ─▶ one row in talk_posts (who, from which device, which thread, which message, by which bot)
//
// Only while he is in the room and only into that thread: a turn heard just before he left is refused
// (409), never posted later. A nonce makes a retry after a lost answer the same message.

import type http from 'node:http'
import { HttpError } from './auth.ts'
import { readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { checkForSecrets } from './vault.ts'

export const TALK_MACHINE = 'talk'
const MAX_CHARS = 4000

export async function postSpoken(hub: Hub, req: http.IncomingMessage, machine: string) {
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed')
  if (machine !== TALK_MACHINE) throw new HttpError(403, 'Only the Talk bot posts what was said in a talk room')
  const body = await readJson(req)
  const channelId = body['channel_id']
  const userId = body['user_id']
  const content = body['content']
  const nonce = body['nonce']
  if (typeof channelId !== 'string' || typeof userId !== 'string') throw new HttpError(400, 'channel_id and user_id are required')
  if (typeof content !== 'string' || !content.trim() || content.length > MAX_CHARS) throw new HttpError(400, `content: 1 to ${MAX_CHARS} characters`)
  if (nonce !== undefined && (typeof nonce !== 'string' || nonce.length > 25)) throw new HttpError(400, 'nonce: at most 25 characters')
  const talker = hub.voice.talker(channelId)
  if (!talker || talker.userId !== userId) throw new HttpError(409, 'He is not in the talk room of this thread now')
  const device = await hub.store.getDevice(talker.deviceId)
  if (!device || device.revokedAt || hub.userOf(device) !== userId) throw new HttpError(409, 'He is not in the talk room of this thread now')
  checkForSecrets({ content })
  const message = await hub.api.postMessage({ userId, device }, channelId, { content, ...(nonce !== undefined && { nonce, enforce_nonce: true }) }, { spoken: true })
  await hub.store.db.execute({
    sql: 'INSERT OR IGNORE INTO talk_posts (message_id, channel_id, user_id, device_id, machine, at) VALUES (?, ?, ?, ?, ?, ?)',
    args: [message.id, channelId, userId, device.id, machine, Date.now()],
  })
  return message
}
