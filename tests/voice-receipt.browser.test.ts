// Exercise the real voice sender and Store with deterministic gateway and HTTP ordering.
// Opaque marker bytes and supplied metadata: no recording, microphone or audio decoding.
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { api, ApiError, type Attachment, type HubState, type Message } from '../web/src/api.ts'
import { bindInput, inputHub } from '../web/src/input-owner.ts'
import { store } from '../web/src/store.ts'
import { sentKey, voiceKey, type VoiceDraft } from '../web/src/voiceDraft.ts'
import type { Delivery } from '../web/src/busy-contract.ts'

const { disk, feedback, fork } = vi.hoisted(() => ({ disk: new Map<string, VoiceDraft>(), feedback: vi.fn(), fork: vi.fn() }))
vi.mock('../web/src/voiceDraft.ts', async original => ({
  ...await original<typeof import('../web/src/voiceDraft.ts')>(),
  saveVoice: async (key: string, d?: VoiceDraft, from?: string) => {
    if (from && from !== key) disk.delete(from)
    if (d) disk.set(key, { ...d })
    else disk.delete(key)
  },
  listVoice: async () => [...disk.values()],
}))
vi.mock('../web/src/queue.ts', () => ({ followFork: fork }))
vi.mock('../web/src/haptics.ts', () => ({ sendFeedback: feedback }))
vi.mock('../web/src/SecretGuard.tsx', () => ({ heldSpans: () => false }))
vi.mock('../web/src/Sheet.tsx', () => ({ sessionActions: {} }))
vi.mock('../web/src/Avatar.tsx', () => ({}))
vi.mock('../web/src/message-cache.ts', () => ({ KEEP_CHATS: 8, removeKeptMessages: () => {} }))

let voice: typeof import('../web/src/voice-outbox.ts')
const author = { id: '31', username: 'Reader' }, channel = '71', reply = '33'
const marker = 'synthetic byte marker'
const upload = (id: string) => ({ id, filename: 'note.ogg', url: `/attachments/${id}/note.ogg`, size: marker.length, content_type: 'audio/ogg' }) as Attachment
const receipt = (fields: Partial<Message> & { delivery?: Delivery } = {}) => ({
  id: '91', channel_id: channel, author, content: '', flags: 1 << 13, timestamp: new Date().toISOString(), type: 19,
  edited_timestamp: null, message_reference: { message_id: reply, channel_id: channel }, attachments: [upload('111')],
  mentions: [], embeds: [], ...fields,
}) as Message
const echo = (m: Message) => store['receiveMessage'](m)
const rows = () => store.data.messages[channel]!.list
const local = () => rows().filter(m => m.local).map(m => m.nonce)
const modern = () => { store.data.state!.features = ['message-nonce'] }
const draft = (nonce: string, delivery?: Delivery): VoiceDraft => ({
  key: voiceKey(inputHub(store.data.state!), author.id, channel), nonce, delivery, reply, ping: false,
  blob: new Blob([marker]), name: 'note.ogg', meta: { durationSecs: 1, waveform: '' },
})
const held = async (note: VoiceDraft) => {
  const started = Promise.withResolvers<void>(), response = Promise.withResolvers<Message>()
  const post = vi.spyOn(api, 'send').mockImplementationOnce(() => { started.resolve(); return response.promise })
  const result = voice.deliverVoice(note)
  await started.promise
  return { key: sentKey(note.key, note.nonce!), post, result, response }
}

beforeAll(async () => {
  await import('../web/src/outbox.ts')
  vi.stubGlobal('window', {})
  try { voice = await import('../web/src/voice-outbox.ts') } finally { vi.unstubAllGlobals() }
})
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  vi.stubGlobal('navigator', {})
  vi.stubGlobal('localStorage', { setItem: () => {}, getItem: () => null })
  const state = { input_guild_id: '12', bot: { id: '20' }, me: author, users: [author], channels: [{ id: channel, type: 0 }], threads: [], features: [] } as unknown as HubState
  bindInput(state)
  store.data.state = state
  store.data.messages = { [channel]: { list: [receipt({ id: reply, flags: 0, attachments: [] })], hasMore: false, loading: false } }
  vi.spyOn(api, 'upload').mockResolvedValue(upload('111'))
  feedback.mockClear(); fork.mockClear()
})
afterEach(async () => {
  for (const key of disk.keys()) await voice.discardVoice(key)
  await vi.advanceTimersByTimeAsync(701)
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers()
})

for (const delivery of [undefined, 'queue', 'fork'] as const) {
  test(`other nonce-less recording leaves the original retryable: ${delivery ?? 'interrupt'}`, async () => {
    const note = draft('501', delivery)
    const { post, result, response, key } = await held(note)
    echo(receipt({ attachments: [upload('222')], delivery }))
    const pending = local()
    response.reject(new ApiError(0, 'Lost'))
    expect.soft(await result).toBe('unsent')
    expect.soft(pending).toEqual(['501'])
    expect.soft(voice.voiceJustSent('91')).toBe(false)
    const saved = disk.get(key)
    expect(saved).toMatchObject({ key, nonce: '501', reply, ping: false, attachment: '111', wanted: false })
    expect(await saved!.blob.text()).toBe(marker)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(post).toHaveBeenCalledTimes(1)
    post.mockResolvedValueOnce(receipt({ id: '92', nonce: '501', delivery }))
    expect(await voice.deliverVoice(saved!)).toBe('sent')
    expect(post).toHaveBeenCalledTimes(2)
    expect(api.upload).toHaveBeenCalledTimes(1)
    for (const [id, body] of post.mock.calls) {
      expect(id).toBe(channel)
      expect(body).toMatchObject({ nonce: '501', enforce_nonce: true, voice: true, attachmentIds: ['111'], message_reference: { message_id: reply }, allowed_mentions: { replied_user: false } })
      expect(Reflect.get(body, 'delivery')).toBe(delivery)
    }
    expect(disk.size).toBe(0)
  })

  test(`a unique older hub attachment confirms despite HTTP loss: ${delivery ?? 'interrupt'}`, async () => {
    const { result, response, post } = await held(draft('502', delivery))
    echo(receipt({ delivery }))
    response.reject(new ApiError(0, 'Lost'))
    expect(await result).toBe('sent')
    expect(local()).toEqual([])
    expect(disk.size).toBe(0)
    expect(post).toHaveBeenCalledTimes(1)
  })
}

test('a late legacy receipt selects the second failed take by its uploaded attachment', async () => {
  const post = vi.spyOn(api, 'send').mockRejectedValue(new ApiError(409, 'Review'))
  const first = draft('601'), second = draft('602')
  await voice.deliverVoice(first)
  vi.mocked(api.upload).mockResolvedValueOnce(upload('222'))
  await voice.deliverVoice(second)
  echo(receipt({ attachments: [upload('222')] }))
  expect(local()).toEqual(['601'])
  expect([...disk.keys()]).toEqual([sentKey(first.key, '601')])
  expect(post).toHaveBeenCalledTimes(2)
})

test('a duplicate legacy upload identity cannot choose either failed note', async () => {
  vi.spyOn(api, 'send').mockRejectedValue(new ApiError(409, 'Review'))
  await voice.deliverVoice(draft('603'))
  await voice.deliverVoice(draft('604'))
  echo(receipt())
  expect(local()).toEqual(['603', '604'])
  expect(disk.size).toBe(2)
})

test('a gateway-confirmed recording cannot be reuploaded on a stale file-gone answer', async () => {
  modern()
  const { response, result, post } = await held(draft('605', 'queue'))
  const m = receipt({ nonce: '605', delivery: 'queue' })
  echo(m)
  store.removeMessages(channel, [m.id])
  post.mockResolvedValueOnce(m)
  response.reject(new ApiError(400, 'Expired', 'file-gone'))
  expect(await result).toBe('sent')
  expect(api.upload).toHaveBeenCalledTimes(1)
  expect(post).toHaveBeenCalledTimes(1)
  expect(rows().some(row => row.id === m.id)).toBe(false)
})

test('a genuine file-gone repair transfers legacy matching to the replacement', async () => {
  const post = vi.spyOn(api, 'send').mockRejectedValueOnce(new ApiError(400, 'Expired', 'file-gone'))
  const replacement = Promise.withResolvers<Message>(), started = Promise.withResolvers<void>()
  post.mockImplementationOnce(() => { started.resolve(); return replacement.promise })
  vi.mocked(api.upload).mockResolvedValueOnce(upload('111')).mockResolvedValueOnce(upload('222'))
  const result = voice.deliverVoice(draft('606'))
  await started.promise
  echo(receipt({ id: '90' }))
  const before = local()
  echo(receipt({ attachments: [upload('222')] }))
  replacement.reject(new ApiError(0, 'Lost'))
  expect(await result).toBe('sent')
  expect(before).toEqual(['606'])
  expect(local()).toEqual([])
  expect(post.mock.calls.map(([, body]) => [body.nonce, body.attachmentIds])).toEqual([['606', ['111']], ['606', ['222']]])
})

for (const scenario of ['missing nonce', 'wrong reply', 'wrong delivery', 'missing file', 'wrong owner', 'wrong nonce'] as const) {
  test(`voice receipt refuses ${scenario}`, async () => {
    if (scenario === 'missing nonce') modern()
    const { response, result, key } = await held(draft('503', 'queue'))
    const foreign = receipt({ delivery: scenario === 'wrong delivery' ? 'fork' : 'queue' })
    if (scenario === 'wrong reply') foreign.message_reference = { message_id: '44', channel_id: channel }
    if (scenario === 'missing file') foreign.attachments = []
    if (scenario === 'wrong owner') foreign.author = { ...foreign.author, id: '75' }
    if (scenario === 'wrong nonce') foreign.nonce = '999'
    echo(foreign)
    response.reject(new ApiError(409, 'Review'))
    expect(await result).toBe('unsent')
    expect(local()).toEqual(['503'])
    expect(disk.get(key)?.failed).toBe('Review')
  })
}

for (const order of ['delete', 'edit', 'loss after delete', 'answer first'] as const) test(`voice receipt order: ${order}`, async () => {
  modern()
  const { response, result, post } = await held(draft('504', 'fork'))
  const m = receipt({ nonce: '504', delivery: 'fork' })
  if (order !== 'answer first') {
    echo(m)
    if (order === 'edit') echo({ ...m, content: 'Later transcript' })
    else store.removeMessages(channel, [m.id])
  }
  if (order === 'loss after delete') response.reject(new ApiError(0, 'Lost'))
  else response.resolve(m)
  expect(await result).toBe('sent')
  if (order === 'answer first') echo(m)
  expect(rows().filter(row => row.id === m.id).map(row => row.content)).toEqual(order === 'edit' ? ['Later transcript'] : order === 'answer first' ? [''] : [])
  expect(disk.size).toBe(0)
  expect(post).toHaveBeenCalledTimes(1)
  expect(feedback.mock.calls.filter(([, phase]) => phase === 'success')).toHaveLength(1)
  if (order !== 'loss after delete') expect(fork).toHaveBeenCalledExactlyOnceWith(channel, m.id)
})
