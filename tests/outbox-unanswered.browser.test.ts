// A send the hub never answers: the connection died without a word, or a phone's web view was put to
// sleep with the request open. It must come to an end, or it holds back every later message.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, ApiError, type HubState, type Message } from '../web/src/api.ts'
import { bindInput } from '../web/src/input-owner.ts'
import { store } from '../web/src/store.ts'

vi.mock('../web/src/voiceDraft.ts', () => ({ onFileDraftChange: () => {}, saveFiles: async () => {}, loadFiles: async () => undefined }))
vi.mock('../web/src/haptics.ts', () => ({ sendFeedback: () => {} }))
vi.mock('../web/src/SecretGuard.tsx', () => ({ heldSpans: () => false }))
vi.mock('../web/src/Sheet.tsx', () => ({ sessionActions: {} }))
vi.mock('../web/src/Avatar.tsx', () => ({}))
vi.mock('../web/src/message-cache.ts', () => ({ KEEP_CHATS: 8, removeKeptMessages: () => {} }))

const channelId = '71', other = '72', author = { id: '32', username: 'Reader' }
let outbox: typeof import('../web/src/outbox.ts')
let events: EventTarget
let ids = 80
const message = (channel: string, body: { content: string; nonce?: string }) => ({
  id: String(++ids), channel_id: channel, author, content: body.content, nonce: body.nonce, timestamp: new Date().toISOString(), attachments: [],
  mentions: [], embeds: [], type: 0, edited_timestamp: null,
}) as unknown as Message
const never = () => new Promise<Message>(() => {})
const said = (post: { mock: { calls: unknown[][] } }) => post.mock.calls.map(c => (c[1] as { content: string }).content)
const waiting = () => Object.keys(localStorage).filter(k => k.startsWith('outbox:send:')).length

async function begin(features = ['message-nonce']) {
  const state = { input_guild_id: '12', bot: { id: '20' }, me: author, users: [author], channels: [{ id: channelId }, { id: other }], threads: [], features } as unknown as HubState
  bindInput(state)
  store.data.state = state
  store.data.online = true
  store.data.messages = { [channelId]: { list: [], hasMore: false, loading: false }, [other]: { list: [], hasMore: false, loading: false } }
  // As the page loads it, with the window's events: a return of the connection is heard.
  vi.resetModules()
  vi.doMock('../web/src/api.ts', () => ({ api, ApiError, endStuck, within }))
  vi.doMock('../web/src/store.ts', () => ({ store }))
  vi.doMock('../web/src/input-owner.ts', () => owner)
  outbox = await import('../web/src/outbox.ts')
  store.senders.splice(0, store.senders.length, { waitingIn: outbox.waitingIn, arrived: outbox.arrived })
}
const { endStuck, within } = await import('../web/src/api.ts')
const owner = await import('../web/src/input-owner.ts')

beforeEach(() => {
  vi.useFakeTimers()
  const disk: Record<string, string> = {}
  vi.stubGlobal('localStorage', Object.defineProperties(disk, {
    getItem: { value: (k: string) => disk[k] ?? null },
    setItem: { value: (k: string, v: string) => { disk[k] = v } },
    removeItem: { value: (k: string) => { delete disk[k] } },
  }))
  events = new EventTarget()
  vi.stubGlobal('window', Object.assign(events, { setTimeout, clearTimeout }))
  vi.stubGlobal('navigator', {})
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

test('one send never answered goes again under its nonce, and the later ones after it', async () => {
  await begin()
  const post = vi.spyOn(api, 'send').mockImplementationOnce(never).mockImplementation(async (channel, body) => message(channel, body))
  outbox.send({ channelId, content: 'one' })
  outbox.send({ channelId, content: 'two' })
  outbox.send({ channelId: other, content: 'three' })
  await vi.advanceTimersByTimeAsync(15_000)
  expect(said(post)).toEqual(['one'])
  await vi.advanceTimersByTimeAsync(10_000)
  expect(said(post)).toEqual(['one', 'one', 'two', 'three'])
  expect(post.mock.calls[1]![1].nonce).toBe(post.mock.calls[0]![1].nonce)
  expect(waiting()).toBe(0)
})

test('a long message has the time a slow uplink takes', async () => {
  await begin()
  const post = vi.spyOn(api, 'send').mockImplementation(never)
  outbox.send({ channelId, content: 'x'.repeat(100_000) })
  await vi.advanceTimersByTimeAsync(69_000)
  expect(post).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(3_000)
  expect(post).toHaveBeenCalledTimes(2)
})

test('the connection comes back: what went out on the old one goes again at once', async () => {
  await begin()
  const post = vi.spyOn(api, 'send').mockImplementationOnce(never).mockImplementation(async (channel, body) => message(channel, body))
  outbox.send({ channelId, content: 'one' })
  outbox.send({ channelId: other, content: 'two' })
  await vi.advanceTimersByTimeAsync(4_000)
  expect(said(post)).toEqual(['one'])
  events.dispatchEvent(new Event('online'))
  await vi.advanceTimersByTimeAsync(0)
  expect(said(post)).toEqual(['one', 'one', 'two'])
  expect(waiting()).toBe(0)
})

test('the phone slept over a send: it goes again as he returns, though the page\'s own clock stood still', async () => {
  await begin()
  const post = vi.spyOn(api, 'send').mockImplementationOnce(never).mockImplementation(async (channel, body) => message(channel, body))
  outbox.send({ channelId, content: 'one' })
  await vi.advanceTimersByTimeAsync(0)
  const page = performance.now()
  vi.spyOn(performance, 'now').mockReturnValue(page)
  vi.setSystemTime(Date.now() + 60_000)
  events.dispatchEvent(new Event('online'))
  await vi.advanceTimersByTimeAsync(0)
  expect(said(post)).toEqual(['one', 'one'])
  expect(waiting()).toBe(0)
})

test('the page connects just after a send has gone: it is not asked twice', async () => {
  await begin()
  const answer = Promise.withResolvers<Message>()
  const post = vi.spyOn(api, 'send').mockReturnValue(answer.promise)
  outbox.send({ channelId, content: 'one' })
  await vi.advanceTimersByTimeAsync(500)
  events.dispatchEvent(new Event('online'))
  await vi.advanceTimersByTimeAsync(500)
  expect(said(post)).toEqual(['one'])
  answer.resolve(message(channelId, post.mock.calls[0]![1]))
  await vi.advanceTimersByTimeAsync(0)
  expect(said(post)).toEqual(['one'])
  expect(waiting()).toBe(0)
})

test('the message is in the chat although its request is never answered: the next one goes at once', async () => {
  await begin()
  const post = vi.spyOn(api, 'send').mockImplementationOnce(never).mockImplementation(async (channel, body) => message(channel, body))
  const first = outbox.send({ channelId, content: 'one' })
  outbox.send({ channelId, content: 'two' })
  await vi.advanceTimersByTimeAsync(100)
  if (!first.saved) throw new Error(first.error)
  const receipt = message(channelId, post.mock.calls[0]![1])
  outbox.arrived(receipt.nonce!, receipt)
  await vi.advanceTimersByTimeAsync(0)
  expect((await first.answer).id).toBe(receipt.id)
  expect(said(post)).toEqual(['one', 'two'])
  await vi.advanceTimersByTimeAsync(120_000)
  expect(said(post)).toEqual(['one', 'two'])
})

test('an answer that comes after its send went again counts once and takes no other message', async () => {
  await begin()
  const late = Promise.withResolvers<Message>()
  const post = vi.spyOn(api, 'send').mockReturnValueOnce(late.promise).mockImplementation(never)
  const first = outbox.send({ channelId, content: 'same' })
  outbox.send({ channelId, content: 'same' })
  await vi.advanceTimersByTimeAsync(22_000)
  expect(post).toHaveBeenCalledTimes(2)
  late.resolve(message(channelId, post.mock.calls[0]![1]))
  await vi.advanceTimersByTimeAsync(100)
  expect(waiting()).toBe(2)
  const receipt = message(channelId, post.mock.calls[1]![1])
  outbox.arrived(receipt.nonce!, receipt)
  await vi.advanceTimersByTimeAsync(0)
  if (!first.saved) throw new Error(first.error)
  expect((await first.answer).id).toBe(receipt.id)
  expect(waiting()).toBe(1)
})

test('a hub without nonces gets a second copy only on his word', async () => {
  await begin([])
  const post = vi.spyOn(api, 'send').mockImplementation(never)
  const read = vi.spyOn(api, 'messages')
  const sent = outbox.send({ channelId, content: 'one' })
  if (!sent.saved) throw new Error(sent.error)
  sent.answer.catch(() => {})
  await vi.advanceTimersByTimeAsync(0)
  events.dispatchEvent(new Event('online'))
  await vi.advanceTimersByTimeAsync(60_000)
  // Nothing says whether it arrived: the same words in the chat can be another message of his.
  const row = outbox.waitingIn(channelId)[0]!
  expect(row.failed).toBe('Could not confirm this send. Check the chat before retrying.')
  expect(post).toHaveBeenCalledTimes(1)
  expect(read).not.toHaveBeenCalled()
  // What he writes after it goes.
  post.mockImplementation(async (channel, body) => message(channel, body as { content: string }))
  outbox.send({ channelId, content: 'two' })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(said(post)).toEqual(['one', 'two'])
  outbox.retry(row.nonce)
  await vi.advanceTimersByTimeAsync(0)
  expect(said(post)).toEqual(['one', 'two', 'one'])
  expect(waiting()).toBe(0)
})

test('an answer cut off part of the way is a hub not reached, never the browser\'s own words', async () => {
  vi.stubGlobal('fetch', async () => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('{"id":')) },
    pull(c) { c.error(new TypeError('network error')) },
  })))
  await expect(api.message(channelId, '81')).rejects.toMatchObject({ status: 0, message: "Can't reach the hub. Check the connection and try again." })
})

test('a hub without nonces never gets a message twice because the device was full when it went', async () => {
  const disk: Record<string, string> = {}
  let full = false
  vi.stubGlobal('localStorage', Object.defineProperties(disk, {
    getItem: { value: (k: string) => disk[k] ?? null },
    setItem: { value: (k: string, v: string) => { if (full) throw new Error('Full'); disk[k] = v } },
    removeItem: { value: (k: string) => { delete disk[k] } },
  }))
  await begin([])
  const post = vi.spyOn(api, 'send').mockImplementation(never)
  for (const content of ['one', 'two']) {
    const sent = outbox.send({ channelId, content })
    if (sent.saved) sent.answer.catch(() => {})
  }
  full = true
  await vi.advanceTimersByTimeAsync(60_000)
  // Room again, and the app is started again.
  full = false
  await begin([])
  void outbox.drain()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(said(post).filter((words) => words === 'two')).toEqual(['two'])
})
