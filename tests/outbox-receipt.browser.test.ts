// Deterministic browser-storage and transport boundaries. Use the real send, retry,
// gateway reconciliation, durable mutations and delete methods without a live hub.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, ApiError, type Attachment, type HubState, type Message } from '../web/src/api.ts'
import { bindInput } from '../web/src/input-owner.ts'
import { store } from '../web/src/store.ts'
import { arrived, discard, drain, retry, send, sendWithFiles, waitingIn } from '../web/src/outbox.ts'
import type { DraftFile } from '../web/src/draft.ts'

const { staged, upload } = vi.hoisted(() => ({ staged: new Map<string, unknown[]>(), upload: vi.fn() }))
vi.mock('../web/src/voiceDraft.ts', () => ({
  onFileDraftChange: () => {},
  saveFiles: async (key: string, files: unknown[]) => files.length ? staged.set(key, files) : staged.delete(key),
  loadFiles: async (key: string) => staged.get(key),
}))
vi.mock('../web/src/photos.ts', () => ({ photoLibrary: async () => ({ upload: () => ({ done: upload() }) }) }))
vi.mock('../web/src/haptics.ts', () => ({ sendFeedback: () => {} }))
vi.mock('../web/src/SecretGuard.tsx', () => ({ heldSpans: () => false }))
vi.mock('../web/src/Sheet.tsx', () => ({ sessionActions: {} }))
vi.mock('../web/src/Avatar.tsx', () => ({}))
vi.mock('../web/src/message-cache.ts', () => ({ KEEP_CHATS: 8, removeKeptMessages: () => {} }))

const channelId = '71', author = { id: '32', username: 'Reader' }
const photo = (id: string): Attachment => ({ id, filename: 'sample.png', size: 40, url: `/attachments/${id}/sample.png` }) as Attachment
const message = (fields: Partial<Message> & { delivery?: string } = {}) => ({
  id: '81', channel_id: channelId, author, content: '', timestamp: new Date().toISOString(), attachments: [photo('111')],
  mentions: [], embeds: [], type: 0, edited_timestamp: null, ...fields,
}) as Message
const files = [{ key: 'one', name: 'sample.png', library: { id: 'library-photo' } }] as DraftFile[]
const commit = (delivery?: 'queue' | 'fork') => sendWithFiles({ channelId, content: '', attachments: [photo('111')], descriptions: { '111': 'blue' }, delivery }, files)
const rows = () => store.data.messages[channelId]!.list
const echo = (receipt: Message) => store['receiveMessage'](receipt)

beforeEach(() => {
  vi.useFakeTimers()
  const disk: Record<string, string> = {}
  vi.stubGlobal('localStorage', Object.defineProperties(disk, {
    getItem: { value: (k: string) => disk[k] ?? null },
    setItem: { value: (k: string, v: string) => { disk[k] = v } },
    removeItem: { value: (k: string) => { delete disk[k] } },
  }))
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  vi.stubGlobal('navigator', {})
  const state = { input_guild_id: '12', bot: { id: '20' }, me: author, users: [author], channels: [], threads: [], features: ['message-nonce'] } as unknown as HubState
  bindInput(state)
  store.data.state = state
  store.data.messages = { [channelId]: { list: [], hasMore: false, loading: false } }
  store.senders.splice(0, store.senders.length, { waitingIn, arrived })
  staged.clear()
  upload.mockReset()
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

for (const deleted of [true, false]) test(`replacement upload after a manual retry: ${deleted ? 'other window deleted' : 'still owned'}`, async () => {
  const started = Promise.withResolvers<void>(), replacement = Promise.withResolvers<Attachment>()
  upload.mockImplementation(() => { started.resolve(); return replacement.promise })
  const post = vi.spyOn(api, 'send').mockRejectedValueOnce(new ApiError(409, 'Review'))
    .mockRejectedValueOnce(new ApiError(400, 'Expired', 'file-gone')).mockResolvedValue(message({ attachments: [photo('222')], delivery: 'queue' }))
  const sent = await commit('queue')
  if (!sent.saved) throw new Error(sent.error)
  await expect(sent.answer).rejects.toThrow('Review')
  await drain()
  const nonce = waitingIn(channelId)[0]!.nonce
  expect(post).toHaveBeenCalledTimes(1)
  retry(nonce)
  await started.promise
  if (deleted) {
    // Delete acts on the other window's list. A still has its own local sending row.
    vi.spyOn(store, 'dropNonce').mockImplementationOnce(() => {})
    discard(nonce)
    expect(staged.size).toBe(0)
  }
  replacement.resolve(photo('222'))
  await drain()
  expect(post.mock.calls.map(([, body]) => body)).toEqual((deleted ? ['111', '111'] : ['111', '111', '222']).map(id => expect.objectContaining({
    nonce, delivery: 'queue', attachmentIds: [id], descriptions: { [id]: 'blue' },
  })))
  expect(waitingIn(channelId)).toEqual([])
  expect(staged.size).toBe(0)
  expect(rows().map(row => row.id)).toEqual(deleted ? [] : ['81'])
})

for (const result of ['late', 'lost', 'edit'] as const) test(`gateway confirmation beats ${result} HTTP response`, async () => {
  const reply = Promise.withResolvers<Message>()
  const post = vi.spyOn(api, 'send').mockReturnValue(reply.promise)
  const sent = await commit('fork')
  if (!sent.saved) throw new Error(sent.error)
  const m = message({ nonce: waitingIn(channelId)[0]!.nonce, delivery: 'fork' })
  echo(m)
  expect((await sent.answer).id).toBe(m.id)
  expect(rows().map(r => r.id)).toEqual([m.id])
  if (result === 'edit') echo({ ...m, content: 'Revised' })
  else store.removeMessages(channelId, [m.id])
  if (result === 'lost') reply.reject(new ApiError(0, 'Lost'))
  else reply.resolve(m)
  await drain()
  expect(rows().map(r => r.content)).toEqual(result === 'edit' ? ['Revised'] : [])
  expect(post).toHaveBeenCalledTimes(1)
  expect(staged.size).toBe(0)
  expect(waitingIn(channelId)).toEqual([])
})

// 'no file': a different message of his, with no file, no caption and no nonce (astra/commit265 case 3).
for (const other of ['photo', 'delivery', 'reply', 'no file'] as const) test(`nonce-less ${other} cannot acknowledge a different pending photo`, async () => {
  const reply = Promise.withResolvers<Message>()
  const post = vi.spyOn(api, 'send').mockReturnValue(reply.promise)
  const sent = await commit('queue')
  if (!sent.saved) throw new Error(sent.error)
  const nonce = waitingIn(channelId)[0]!.nonce
  let accepted: string | undefined
  void sent.answer.then(m => { accepted = m.id })
  echo(message({ id: '82', delivery: other === 'delivery' ? 'fork' : 'queue', attachments: other === 'no file' ? [] : [photo(other === 'photo' ? '333' : '111')],
    ...(other === 'reply' && { message_reference: { message_id: '61', channel_id: channelId } }) }))
  reply.reject(new ApiError(0, 'Lost'))
  // Flush the lost answer without requesting another drain or firing the retry timer.
  await vi.advanceTimersByTimeAsync(0)
  expect.soft([accepted, waitingIn(channelId).length, staged.size, rows().filter(r => r.local).length]).toEqual([undefined, 1, 1, 1])
  echo(message({ nonce, delivery: 'queue' }))
  expect((await sent.answer).id).toBe('81')
  expect(staged.size).toBe(0)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(post).toHaveBeenCalledTimes(1)
})

test('an old hub can confirm its matching text after a lost reply without another send', async () => {
  store.data.state!.features = []
  const post = vi.spyOn(api, 'send').mockRejectedValue(new ApiError(0, 'Lost'))
  vi.spyOn(api, 'messages').mockResolvedValue({ messages: [message({ content: 'Hello', attachments: [] })], hasMore: false })
  const sent = send({ channelId, content: 'Hello' })
  if (!sent.saved) throw new Error(sent.error)
  await drain()
  await drain()
  expect((await sent.answer).id).toBe('81')
  expect(post).toHaveBeenCalledTimes(1)
})

for (const kind of ['exact', 'other photo', 'other delivery', 'two candidates', 'mixed history'] as const) test(`older photo recovery: ${kind}`, async () => {
  store.data.state!.features = []
  const post = vi.spyOn(api, 'send').mockRejectedValueOnce(new ApiError(0, 'Lost')).mockResolvedValue(message({ delivery: 'queue' }))
  const candidates = [message({ delivery: kind === 'other delivery' ? 'fork' : 'queue', attachments: [photo(kind === 'other photo' ? '333' : '111')] })]
  if (kind === 'two candidates') candidates.push(message({ id: '82', delivery: 'queue' }))
  if (kind === 'mixed history') candidates.push(message({ id: '82', nonce: '300', delivery: 'fork' }))
  vi.spyOn(api, 'messages').mockResolvedValue({ messages: candidates, hasMore: false })
  const sent = await commit('queue')
  if (!sent.saved) throw new Error(sent.error)
  const outcome = sent.answer.then(m => m.id, () => 'review')
  await drain()
  await drain()
  expect(post).toHaveBeenCalledTimes(1)
  const matched = kind === 'exact' || kind === 'mixed history'
  expect(await outcome).toBe(matched ? '81' : 'review')
  if (!matched) {
    expect(staged.size).toBe(1)
    const pending = waitingIn(channelId)[0]!
    expect(pending.failed).toBeTruthy()
    retry(pending.nonce)
    await drain()
    expect(post.mock.calls[1]?.[1]).toMatchObject({ nonce: pending.nonce, delivery: 'queue', attachmentIds: ['111'] })
  }
  expect(staged.size).toBe(0)
})

test('a replaced durable intent cannot be overwritten or submitted by the stale repair', async () => {
  const started = Promise.withResolvers<void>(), replacement = Promise.withResolvers<Attachment>()
  upload.mockImplementation(() => { started.resolve(); return replacement.promise })
  const post = vi.spyOn(api, 'send').mockRejectedValueOnce(new ApiError(409, 'Review'))
    .mockRejectedValueOnce(new ApiError(400, 'Expired', 'file-gone')).mockResolvedValue(message({ delivery: 'queue' }))
  const sent = await commit('queue')
  if (!sent.saved) throw new Error(sent.error)
  await expect(sent.answer).rejects.toThrow('Review')
  await drain()
  const { nonce } = waitingIn(channelId)[0]!
  retry(nonce)
  await started.promise
  const key = `outbox:send:${nonce}`
  const changed = JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), delivery: 'fork', failed: 'Check this version' })
  localStorage.setItem(key, changed)
  replacement.resolve(photo('222'))
  await drain()
  expect(post).toHaveBeenCalledTimes(2)
  expect(localStorage.getItem(key)).toBe(changed)
  expect(staged.size).toBe(1)
})

test('an HTTP answer without a nonce cannot also consume the next identical send', async () => {
  const next = Promise.withResolvers<Message>()
  const post = vi.spyOn(api, 'send').mockResolvedValueOnce(message({ content: 'Again', attachments: [] })).mockReturnValueOnce(next.promise)
  const first = send({ channelId, content: 'Again' }), second = send({ channelId, content: 'Again' })
  if (!first.saved || !second.saved) throw new Error('missing send')
  await first.answer
  expect.soft(waitingIn(channelId)).toHaveLength(1)
  next.resolve(message({ id: '82', content: 'Again', attachments: [] }))
  await drain()
  expect(post).toHaveBeenCalledTimes(2)
  expect((await second.answer).id).toBe('82')
})

test('the local gateway still wins when another window retired the record first', async () => {
  const reply = Promise.withResolvers<Message>()
  const post = vi.spyOn(api, 'send').mockRejectedValueOnce(new ApiError(409, 'Review')).mockReturnValueOnce(reply.promise)
  const sent = await commit()
  if (!sent.saved) throw new Error(sent.error)
  await expect(sent.answer).rejects.toThrow('Review')
  await drain()
  const { nonce, fileKey } = waitingIn(channelId)[0]!
  retry(nonce)
  expect(post).toHaveBeenCalledTimes(2)
  localStorage.removeItem(`outbox:send:${nonce}`)
  staged.delete(fileKey!)
  const receipt = message({ nonce })
  echo(receipt)
  store.removeMessages(channelId, [receipt.id])
  reply.resolve(receipt)
  await drain()
  expect(rows()).toEqual([])
  expect(post).toHaveBeenCalledTimes(2)
})
