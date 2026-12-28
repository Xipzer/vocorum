// History can be the first confirmation of a send. Only the storage and
// transport are synthetic: use the store's page acceptance and real outbox.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, ApiError, type Attachment, type HubState, type Message } from '../web/src/api.ts'
import { bindInput } from '../web/src/input-owner.ts'
import { store } from '../web/src/store.ts'
import { arrived, drain, send, sendWithFiles, waitingIn } from '../web/src/outbox.ts'
import type { DraftFile } from '../web/src/draft.ts'

const { staged, cached } = vi.hoisted(() => ({ staged: new Map<string, unknown[]>(), cached: vi.fn() }))
vi.mock('../web/src/voiceDraft.ts', () => ({
  onFileDraftChange: () => {},
  saveFiles: async (key: string, files: unknown[]) => files.length ? staged.set(key, files) : staged.delete(key),
  loadFiles: async (key: string) => staged.get(key),
}))
vi.mock('../web/src/message-cache.ts', () => ({ KEEP_CHATS: 8, messagesRead: async () => true, keptRead: async () => {}, lendScreen: async () => {}, keptPage: cached, keptWhole: () => false, keepPage: () => {}, removeKeptMessages: () => {} }))
vi.mock('../web/src/haptics.ts', () => ({ sendFeedback: () => {} }))
vi.mock('../web/src/SecretGuard.tsx', () => ({ heldSpans: () => false }))
vi.mock('../web/src/Sheet.tsx', () => ({ sessionActions: {} }))
vi.mock('../web/src/Avatar.tsx', () => ({}))

const channel = '71', me = { id: '32', username: 'Reader' }
const photo = { id: '111', filename: 'view.png', size: 40, url: '/attachments/111/view.png' } as Attachment
const row = (id: string, fields: Partial<Message> = {}) => ({
  id, channel_id: channel, author: me, content: '', type: 0, timestamp: new Date().toISOString(),
  edited_timestamp: null, attachments: [], embeds: [], mentions: [], ...fields,
}) as Message
const page = (...messages: Message[]) => ({ messages, hasMore: false })
const rows = () => store.data.messages[channel]!.list
const refresh = () => store.loadMessages(channel, { refresh: true, inPlace: true })

beforeEach(() => {
  vi.useFakeTimers()
  const disk: Record<string, string> = {}
  vi.stubGlobal('localStorage', Object.defineProperties(disk, {
    getItem: { value: (key: string) => disk[key] ?? null },
    setItem: { value: (key: string, v: string) => { disk[key] = v } },
    removeItem: { value: (key: string) => { delete disk[key] } },
  }))
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  vi.stubGlobal('navigator', {})
  const state = { me, users: [me], bot: { id: '20' }, input_guild_id: '12', channels: [], threads: [], features: ['message-nonce'] } as unknown as HubState
  bindInput(state)
  store.data.state = state
  store.data.messages = { [channel]: { list: [], hasMore: false, loading: false } }
  store.senders.splice(0, store.senders.length, { waitingIn, arrived })
  staged.clear()
  cached.mockReset()
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

async function submit(text = false) {
  const http = Promise.withResolvers<Message>()
  const post = vi.spyOn(api, 'send').mockReturnValue(http.promise)
  const result = text ? send({ channelId: channel, content: 'Original' }) : await sendWithFiles(
    { channelId: channel, content: '', delivery: 'fork', attachments: [photo] },
    [{ key: 'tile', name: photo.filename, library: { id: 'image' } } as DraftFile],
  )
  if (!result.saved) throw new Error(result.error)
  const receipt = row('81', { nonce: waitingIn(channel)[0]!.nonce, content: text ? 'Original' : '', attachments: text ? [] : [photo] })
  const answers: string[] = []
  void result.answer.then(m => answers.push(m.id))
  const snapshot = () => ({ pending: waitingIn(channel).length, staged: staged.size, local: rows().filter(m => m.local).length, answers: [...answers] })
  expect(post).toHaveBeenCalledTimes(1)
  return { http, post, receipt, snapshot }
}

for (const order of ['photo', 'text', 'page then echo', 'late edit', 'lost reply', 'interrupted first', 'retained'] as const) {
  test(`accepted refresh wins before HTTP: ${order}`, async () => {
    const { http, post, receipt, snapshot } = await submit(order === 'text')
    if (order === 'interrupted first') {
      http.reject(new ApiError(0, 'Offline'))
      await vi.advanceTimersByTimeAsync(0)
      expect(snapshot().pending).toBe(1)
    }
    vi.spyOn(api, 'messages').mockResolvedValue(page(receipt))
    await refresh()
    expect.soft(snapshot()).toEqual({ pending: 0, staged: 0, local: 0, answers: [receipt.id] })
    expect.soft(rows().map(m => m.id)).toEqual([receipt.id])
    if (order === 'page then echo') store['receiveMessage'](receipt)
    if (order === 'late edit') store['receiveMessage']({ ...receipt, content: 'Edited' })
    else if (order !== 'retained') store.removeMessages(channel, [receipt.id])
    if (order === 'lost reply') http.reject(new ApiError(0, 'Lost'))
    else if (order !== 'interrupted first') http.resolve(receipt)
    await vi.advanceTimersByTimeAsync(0)
    expect.soft(rows().map(m => m.content)).toEqual(order === 'late edit' ? ['Edited'] : order === 'retained' ? [''] : [])
    expect.soft(snapshot().pending).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(post).toHaveBeenCalledTimes(1)
  })
}

for (const source of ['older', 'gap', 'jump', 'first page'] as const) test(`accepted ${source} settles the matching sender`, async () => {
  const { http, receipt, snapshot } = await submit()
  const current = store.data.messages[channel]!
  current.list.unshift(row('90'))
  current.hasMore = true
  vi.spyOn(api, 'messages').mockResolvedValue(page(receipt))
  if (source === 'older') await store.loadMessages(channel, { older: true })
  if (source === 'gap') {
    current.list.unshift(row('70'))
    current.gaps = [{ after: '70', before: '90' }]
    vi.spyOn(api, 'messagesAfter').mockResolvedValue(page(receipt))
    await store.fillGap(channel, '70')
  }
  if (source === 'jump') {
    vi.spyOn(api, 'messagesAfter').mockResolvedValue(page(row('90')))
    await store.loadJumpWindow(channel, receipt.id, () => true, new Set(), () => {})
  }
  if (source === 'first page') {
    delete store.data.messages[channel]
    await store.loadMessages(channel)
  }
  expect.soft(snapshot()).toEqual({ pending: 0, staged: 0, local: 0, answers: [receipt.id] })
  expect.soft(rows().filter(m => m.id === receipt.id)).toHaveLength(1)
  http.resolve(receipt)
  await drain()
})

for (const kind of ['other author', 'thread starter', 'different nonce', 'no nonce', 'voice', 'private reply', 'other author on reopen', 'thread starter on reopen'] as const) {
  test(`not a receipt: ${kind}`, async () => {
    const { http, receipt, snapshot } = await submit()
    const impostor = { ...receipt, id: '79' }
    if (kind.startsWith('other author')) impostor.author = { ...receipt.author, id: '33' }
    if (kind.startsWith('thread starter')) impostor.channel_id = '70'
    if (kind === 'different nonce') impostor.nonce = '999'
    if (kind === 'no nonce') delete impostor.nonce
    if (kind === 'voice') impostor.flags = 1 << 13
    if (kind === 'private reply') impostor.private_reply = true
    vi.spyOn(api, 'messages').mockResolvedValue(page(impostor))
    if (kind.endsWith('on reopen')) delete store.data.messages[channel]
    await refresh()
    expect.soft(snapshot()).toEqual({ pending: 1, staged: 1, local: 1, answers: [] })
    http.resolve(receipt)
    await drain()
    expect(rows().filter(m => m.id === receipt.id)).toHaveLength(1)
  })
}

for (const kind of ['kept', 'older cut', 'closed gap', 'aborted initial', 'timed out', 'viewer change'] as const) {
  test(`unaccepted history cannot drain a pending send: ${kind}`, async () => {
    const { http, receipt, snapshot } = await submit()
    const late = Promise.withResolvers<ReturnType<typeof page>>()
    const read = vi.spyOn(api, 'messages').mockReturnValueOnce(late.promise)
    const current = store.data.messages[channel]!
    let load: Promise<unknown>
    if (kind === 'older cut') {
      current.list.unshift(row('90')); current.hasMore = true
      load = store.loadMessages(channel, { older: true })
      store.data.messages[channel] = { ...current, list: current.list.slice(1) }
    } else if (kind === 'closed gap') {
      current.gaps = [{ after: '70', before: '90' }]
      load = store.fillGap(channel, '70', true)
      store.data.messages[channel] = { ...current, gaps: [] }
    } else if (kind === 'kept' || kind === 'aborted initial') {
      delete store.data.messages[channel]
      if (kind === 'kept') cached.mockReturnValue([receipt])
      load = store.loadMessages(channel)
      await vi.advanceTimersByTimeAsync(0)
      expect(read).toHaveBeenCalledOnce()
      if (kind === 'aborted initial') {
        read.mockResolvedValueOnce(page())
        await refresh()
        expect(read.mock.calls[0]![2]?.aborted).toBe(true)
      } else expect(rows()[0]).toBe(receipt)
    } else {
      load = refresh().catch(() => {})
      if (kind === 'timed out') {
        await vi.advanceTimersByTimeAsync(10_001)
        expect(read.mock.calls[0]![2]?.aborted).toBe(true)
      } else store['accountEpoch']++
    }
    late.resolve(kind === 'kept' ? page() : page(receipt))
    await load
    expect.soft(snapshot()).toMatchObject({ pending: 1, staged: 1, answers: [] })
    expect.soft(rows().some(m => !m.local && m.id === receipt.id)).toBe(false)
    http.resolve(receipt)
    await drain()
  })
}
