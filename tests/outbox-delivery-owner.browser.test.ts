// Two client instances share persistence, not the in-flight send, active
// viewer or chat. No expired-file repair: these are ordinary message POSTs.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Attachment, HubState, Message } from '../web/src/api.ts'
import type { DraftFile } from '../web/src/draft.ts'
import type { Outgoing } from '../web/src/outbox.ts'

const { staged, save } = vi.hoisted(() => ({ staged: new Map<string, unknown[]>(), save: vi.fn() }))
vi.mock('../web/src/voiceDraft.ts', () => ({
  onFileDraftChange: () => {}, loadFiles: async (key: string) => staged.get(key),
  saveFiles: async (key: string, files: unknown[]) => {
    if (files.length) { staged.set(key, files); await save() }
    else staged.delete(key)
  },
}))
vi.mock('../web/src/haptics.ts', () => ({ sendFeedback: () => {} }))
vi.mock('../web/src/SecretGuard.tsx', () => ({ heldSpans: () => false }))
vi.mock('../web/src/Sheet.tsx', () => ({ sessionActions: {} }))
vi.mock('../web/src/Avatar.tsx', () => ({}))
vi.mock('../web/src/message-cache.ts', () => ({ KEEP_CHATS: 8, changeKeptPage: () => {} }))

const channelId = '71', me = { id: '32', username: 'Reader' }, content = 'Identical caption'
const state = (bot = '20') => ({ input_guild_id: '12', bot: { id: bot }, me, users: [me], channels: [{ id: channelId }], threads: [], features: ['message-nonce'] }) as unknown as HubState
const key = (o: Outgoing) => `outbox:send:${o.nonce}`
const photo = (id: string) => ({ id, filename: 'same.png', size: 40, url: `/attachments/${id}/same.png` }) as Attachment

async function client() {
  vi.resetModules()
  const { api, ApiError } = await import('../web/src/api.ts')
  const { store } = await import('../web/src/store.ts')
  const { bindInput } = await import('../web/src/input-owner.ts')
  const outbox = await import('../web/src/outbox.ts')
  const bind = (s: HubState) => {
    bindInput(s)
    store.data.state = s
    store.data.messages = { [channelId]: { list: [], hasMore: false, loading: false } }
  }
  const post = vi.spyOn(api, 'send').mockImplementation(async (_, body) => ({
    id: '81', channel_id: channelId, author: me, content, nonce: body.nonce, attachments: (body.attachmentIds ?? []).map(photo),
    type: 0, timestamp: new Date().toISOString(), edited_timestamp: null, mentions: [], embeds: [],
  }) as Message)
  const send = (delivery: 'queue' | 'fork', id: string) => outbox.sendWithFiles({
    channelId, content, delivery, attachments: [photo(id)], descriptions: { [id]: `caption ${id}` }, reply: { id: '65', ping: false },
  }, [{ key: `file-${id}`, name: 'same.png', library: { id: `photo-${id}` } } as DraftFile])
  const failed = async (delivery: 'queue' | 'fork', id: string) => {
    post.mockRejectedValueOnce(new ApiError(409, 'Review'))
    const result = await send(delivery, id)
    if (!result.saved) throw new Error(result.error)
    await expect(result.answer).rejects.toThrow('Review')
    await outbox.drain()
    return outbox.waitingIn(channelId).find(o => o.attachments?.[0]?.id === id)!
  }
  return { api, ApiError, post, bind, outbox, failed, send }
}

let a: Awaited<ReturnType<typeof client>>, b: typeof a
let afterRead: ((key: string) => void) | undefined
beforeEach(async () => {
  a = await client(); b = await client()
  vi.useFakeTimers()
  save.mockReset(); staged.clear()
  const disk: Record<string, string> = {}
  vi.stubGlobal('localStorage', Object.defineProperties(disk, {
    getItem: { value: (key: string) => { const value = disk[key] ?? null; afterRead?.(key); return value } },
    setItem: { value: (key: string, value: string) => { disk[key] = value } },
    removeItem: { value: (key: string) => { delete disk[key] } },
  }))
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  vi.stubGlobal('navigator', {})
  a.bind(state()); b.bind(state())
})
afterEach(() => { afterRead = undefined; vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

for (const way of ['queue', 'fork'] as const) {
  const other = way === 'queue' ? 'fork' : 'queue'
  for (const cut of ['selection', 'lock', 'storage', 'permission'] as const) {
    for (const change of ['cancel', 'replace', 'unchanged', 'owner'] as const) {
      test(`${way} retry, ${cut}: ${change} leaves a second identical caption alone`, async () => {
        const first = await a.failed(way, '111'), second = await b.failed(other, '222')
        const neighbour = localStorage.getItem(key(second)), source = staged.get(second.fileKey!)
        a.post.mockClear()
        let changed = false, replacement: string | null = null
        const intervene = () => {
          changed = true
          if (change === 'cancel') b.outbox.discard(first.nonce)
          if (change === 'replace') {
            replacement = JSON.stringify({ ...first, delivery: other, attachments: [photo('333')], descriptions: { '333': 'revised' }, failed: 'Review the new file' })
            localStorage.setItem(key(first), replacement)
          }
          if (change === 'owner') b.bind(state('21'))
        }
        if (cut === 'lock') {
          const gate = Promise.withResolvers<void>()
          vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => Promise<void>) => { await gate.promise; await run() } } })
          a.outbox.retry(first.nonce)
          intervene(); gate.resolve()
        } else if (cut === 'storage' || cut === 'selection') {
          // The other window writes after A read this item, while A is
          // reading the following entry, either choosing Retry (failed)
          // or selecting the next send to dispatch (failure cleared).
          afterRead = k => {
            if (k !== key(second) || Boolean(JSON.parse(localStorage.getItem(key(first))!).failed) !== (cut === 'selection')) return
            afterRead = undefined
            intervene()
          }
          a.outbox.retry(first.nonce)
        } else {
          const permission = Promise.withResolvers<HubState>()
          const read = vi.spyOn(a.api, 'state').mockReturnValueOnce(permission.promise)
          a.post.mockRejectedValueOnce(new a.ApiError(503, 'Interrupted')).mockRejectedValueOnce(new a.ApiError(403, 'Check permission'))
          a.outbox.retry(first.nonce)
          await vi.advanceTimersByTimeAsync(1000)
          expect(read).toHaveBeenCalledOnce()
          intervene(); permission.resolve(state())
        }
        await vi.advanceTimersByTimeAsync(60_000)
        expect(changed).toBe(true)
        const attempts = cut === 'permission' ? 2 : 0
        expect.soft(a.post).toHaveBeenCalledTimes(attempts + Number(change === 'unchanged'))
        for (const [, body] of a.post.mock.calls) expect(body).toMatchObject({
          content, nonce: first.nonce, enforce_nonce: true, delivery: way, attachmentIds: ['111'], descriptions: { '111': 'caption 111' },
          message_reference: { message_id: '65' }, allowed_mentions: { replied_user: false },
        })
        if (change === 'owner' && cut === 'selection') expect(localStorage.getItem(key(first))).toBe(JSON.stringify(first))
        else if (change === 'owner') expect(localStorage.getItem(key(first))).not.toBeNull()
        else expect.soft(localStorage.getItem(key(first))).toBe(replacement)
        expect.soft(staged.has(first.fileKey!)).toBe(change === 'replace' || change === 'owner')
        expect(localStorage.getItem(key(second))).toBe(neighbour)
        expect(staged.get(second.fileKey!)).toBe(source)
      })
    }
  }
}

test('a permission refusal after another window changed owner cannot mark the old file failed', async () => {
  const first = await a.failed('fork', '111')
  const permission = Promise.withResolvers<HubState>()
  const read = vi.spyOn(a.api, 'state').mockReturnValueOnce(permission.promise)
  a.post.mockClear().mockRejectedValueOnce(new a.ApiError(503, 'Interrupted')).mockRejectedValueOnce(new a.ApiError(403, 'No permission'))
  a.outbox.retry(first.nonce)
  await vi.advanceTimersByTimeAsync(1000)
  expect(read).toHaveBeenCalledOnce()
  const before = localStorage.getItem(key(first))
  b.bind(state('21'))
  permission.resolve({ ...state(), channels: [] })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(a.post).toHaveBeenCalledTimes(2)
  expect(localStorage.getItem(key(first))).toBe(before)
  expect(staged.has(first.fileKey!)).toBe(true)
})

for (const answer of ['accepted', 'gone'] as const) test(`late ${answer} retry cannot consume another version of the same file send`, async () => {
  const first = await a.failed('queue', '111')
  const response = Promise.withResolvers<Message>()
  a.post.mockClear().mockReturnValueOnce(response.promise)
  a.outbox.retry(first.nonce)
  expect(a.post).toHaveBeenCalledTimes(1)
  const replacement = JSON.stringify({ ...first, delivery: 'fork', failed: 'Check replacement' })
  localStorage.setItem(key(first), replacement)
  if (answer === 'gone') response.reject(new a.ApiError(410, 'Deleted'))
  else response.resolve({ id: '81', channel_id: channelId, author: me, content, nonce: first.nonce, attachments: [photo('111')] } as Message)
  await vi.advanceTimersByTimeAsync(0)
  expect.soft(localStorage.getItem(key(first))).toBe(replacement)
  expect(staged.has(first.fileKey!)).toBe(true)
  expect(a.post).toHaveBeenCalledTimes(1)
})

test('a waiting lock cannot drain a newly bound account on the old retry', async () => {
  const first = await a.failed('queue', '111')
  a.post.mockClear()
  const gate = Promise.withResolvers<void>()
  vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => Promise<void>) => { await gate.promise; await run() } } })
  a.outbox.retry(first.nonce)
  a.bind(state('21'))
  const successor = { ...first, nonce: '222', owner: localStorage.getItem('input:active')!, failed: undefined, delivery: 'fork' as const, fileKey: undefined }
  localStorage.setItem(key(successor), JSON.stringify(successor))
  gate.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect.soft(a.post).not.toHaveBeenCalled()
  expect(localStorage.getItem(key(successor))).toBe(JSON.stringify(successor))
  await a.outbox.drain()
  expect(a.post).toHaveBeenCalledTimes(1)
  expect(a.post.mock.calls[0]![1]).toMatchObject({ nonce: '222', delivery: 'fork' })
})

test('a file staged across a window owner change is not published for later delivery', async () => {
  const gate = Promise.withResolvers<void>()
  save.mockReturnValueOnce(gate.promise)
  const commit = a.send('queue', '111')
  b.bind(state('21'))
  gate.resolve()
  const result = await commit
  expect.soft(result.saved).toBe(false)
  expect(a.post).not.toHaveBeenCalled()
  expect.soft(a.outbox.waitingIn(channelId)).toEqual([])
  expect(staged.size).toBe(0)
})
