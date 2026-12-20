// Capture the real actions offered to a row or open sheet. A second window
// can change the shared record without redrawing that row in this window.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Attachment, HubState, Message } from '../web/src/api.ts'
import type { DraftFile } from '../web/src/draft.ts'
import type { Outgoing } from '../web/src/outbox.ts'

const { staged, feedback } = vi.hoisted(() => ({ staged: new Map<string, unknown[]>(), feedback: vi.fn() }))
vi.mock('../web/src/voiceDraft.ts', () => ({
  onFileDraftChange: () => {}, loadFiles: async (key: string) => staged.get(key),
  saveFiles: async (key: string, files: unknown[]) => files.length ? staged.set(key, files) : staged.delete(key),
}))
vi.mock('../web/src/haptics.ts', () => ({ sendFeedback: feedback }))
vi.mock('../web/src/SecretGuard.tsx', () => ({ heldSpans: () => false }))
vi.mock('../web/src/Sheet.tsx', () => ({ sessionActions: {} }))
vi.mock('../web/src/Avatar.tsx', () => ({}))
vi.mock('../web/src/message-cache.ts', () => ({ KEEP_CHATS: 8, changeKeptPage: () => {} }))

const channelId = '71', author = { id: '32', username: 'Reader' }, content = 'Same caption'
const photo = (id: string) => ({ id, filename: 'sample.png', size: 40, url: `/attachments/${id}/sample.png` }) as Attachment
const receipt = (nonce: string) => ({ id: '81', channel_id: channelId, author, nonce, content, attachments: [photo('111')],
  type: 0, timestamp: new Date().toISOString(), edited_timestamp: null, mentions: [], embeds: [] }) as Message
const key = (nonce: string) => `outbox:send:${nonce}`

async function open() {
  vi.resetModules()
  const { api, ApiError } = await import('../web/src/api.ts')
  const { store } = await import('../web/src/store.ts')
  const { bindInput } = await import('../web/src/input-owner.ts')
  const { unsentActions } = await import('../web/src/unsent.ts')
  vi.stubGlobal('window', { setTimeout, clearTimeout, addEventListener: () => {} })
  const state = { input_guild_id: '12', bot: { id: '20' }, me: author, users: [author], channels: [], threads: [], features: ['message-nonce'] } as unknown as HubState
  bindInput(state)
  store.data.state = state
  store.data.messages = { [channelId]: { list: [], hasMore: false, loading: false } }
  const outbox = await import('../web/src/outbox.ts')
  const post = vi.spyOn(api, 'send').mockImplementation(async (_, body) => receipt(body.nonce!))
  const rows = () => store.data.messages[channelId]!.list
  return { outbox, post, store, rows, unsentActions, ApiError }
}
let a: Awaited<ReturnType<typeof open>>
beforeEach(async () => {
  vi.useFakeTimers()
  const disk: Record<string, string> = {}
  vi.stubGlobal('localStorage', Object.defineProperties(disk, {
    getItem: { value: (k: string) => disk[k] ?? null },
    setItem: { value: (k: string, v: string) => { disk[k] = v } },
    removeItem: { value: (k: string) => { delete disk[k] } },
  }))
  vi.stubGlobal('navigator', {})
  staged.clear(); feedback.mockClear()
  a = await open()
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

const neighbour = '{"untouched":1.23456789012345e+26}'
for (const legacy of [false, true]) for (const delivery of [undefined, 'queue'] as const) {
  for (const action of ['retry', 'discard'] as const) for (const change of ['choice', 'file', 'unchanged'] as const) {
    test(`${legacy ? 'legacy' : 'current'} ${delivery ?? 'interrupt'}: visible ${action} after ${change}`, async () => {
      const nonce = '1001', owner = a.outbox.sender()!
      const fileKey = `send:${legacy ? '12:32' : owner}:${nonce}`
      const failed = { nonce, author: author.id, channelId, content, delivery, failed: 'Try again', fileKey,
        attachments: [photo('111')], ...(legacy ? {} : { owner }) }
      const slot = legacy ? 'outbox' : key(nonce)
      const write = (entry: object) => localStorage.setItem(slot, legacy ? `[${neighbour},${JSON.stringify(entry)}]` : JSON.stringify(entry))
      write(failed)
      staged.set(fileKey, ['first'])
      a.store.showWaiting(channelId)
      const controls = a.unsentActions(a.rows()[0]!)!
      expect(controls?.[action]).toBeTypeOf('function')
      if (change === 'choice') write({ ...failed, delivery: delivery ? undefined : 'queue' })
      if (change === 'file') {
        write({ ...failed, attachments: [photo('222')] })
        staged.set(fileKey, ['replacement'])
      }
      const before = localStorage.getItem(slot), bytes = staged.get(fileKey)
      controls[action]!()
      await vi.advanceTimersByTimeAsync(0)
      if (change === 'unchanged') {
        expect(a.post).toHaveBeenCalledTimes(action === 'retry' ? 1 : 0)
        if (action === 'retry') {
          const body = a.post.mock.calls[0]![1]
          expect(body).toMatchObject({ content, nonce, attachmentIds: ['111'] })
          if (delivery) expect(body).toMatchObject({ delivery })
          else expect(body).not.toHaveProperty('delivery')
        }
        expect(localStorage.getItem(slot)).toBe(legacy ? `[${neighbour}]` : null)
        expect(staged.size).toBe(0)
      } else {
        expect.soft(a.post).not.toHaveBeenCalled()
        expect.soft(localStorage.getItem(slot)).toBe(before)
        expect.soft(staged.get(fileKey)).toBe(bytes)
        expect(feedback).not.toHaveBeenCalled()
      }
    })
  }
}

for (const action of ['retry', 'discard'] as const) test(`stale ${action} cannot fall through to a different legacy send`, async () => {
  const nonce = '1002', owner = a.outbox.sender()!, fileKey = `send:${owner}:${nonce}`
  const row = { nonce, owner, author: author.id, channelId, content, failed: 'Review', attachments: [photo('111')], fileKey }
  localStorage.setItem(key(nonce), JSON.stringify(row))
  a.store.showWaiting(channelId)
  const controls = a.unsentActions(a.rows()[0]!)!
  localStorage.removeItem(key(nonce))
  const legacy = JSON.stringify([{ ...row, delivery: 'fork', fileKey: `send:12:32:${nonce}` }])
  localStorage.setItem('outbox', legacy)
  staged.set(`send:12:32:${nonce}`, ['kept'])
  controls[action]!()
  await vi.advanceTimersByTimeAsync(0)
  expect.soft(a.post).not.toHaveBeenCalled()
  expect.soft(localStorage.getItem('outbox')).toBe(legacy)
  expect(staged.get(`send:12:32:${nonce}`)).toEqual(['kept'])
})

test('a new legacy neighbour sharing the staged key prevents an old discard', () => {
  const nonce = '1003', owner = a.outbox.sender()!, fileKey = `send:${owner}:${nonce}`
  const row = { nonce, owner, author: author.id, channelId, content, failed: 'Review', attachments: [photo('111')], fileKey }
  localStorage.setItem(key(nonce), JSON.stringify(row))
  staged.set(fileKey, ['kept'])
  a.store.showWaiting(channelId)
  const controls = a.unsentActions(a.rows()[0]!)!
  const other = JSON.stringify([{ ...row, delivery: 'queue' }])
  localStorage.setItem('outbox', other)
  controls.discard()
  expect.soft(localStorage.getItem(key(nonce))).toBe(JSON.stringify(row))
  expect(localStorage.getItem('outbox')).toBe(other)
  expect(staged.get(fileKey)).toEqual(['kept'])
})

for (const other of ['removed', 'replaced'] as const) test(`caller settles when ${other} before the lock is granted`, async () => {
  const gate = Promise.withResolvers<void>()
  vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => Promise<void>) => { await gate.promise; await run() } } })
  const commit = a.outbox.send({ channelId, content, delivery: 'queue' })
  if (!commit.saved) throw new Error(commit.error)
  const outcomes: string[] = []
  void commit.answer.then(m => outcomes.push(m.id), () => outcomes.push('cancelled'))
  const original = a.outbox.waitingIn(channelId)[0]!
  const slot = key(original.nonce)
  const replacement = JSON.stringify({ ...original, delivery: 'fork', failed: 'Review this instead' })
  if (other === 'removed') localStorage.removeItem(slot)
  else localStorage.setItem(slot, replacement)
  gate.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(outcomes).toEqual(['cancelled'])
  expect(a.post).not.toHaveBeenCalled()
  expect(localStorage.getItem(slot)).toBe(other === 'removed' ? null : replacement)
})

for (const other of ['removed', 'replaced', 'retained'] as const) for (const end of ['accepted', 'refused', 'echo then HTTP', 'HTTP then echo'] as const) {
  test(`caller settles once: ${other}, ${end}`, async () => {
    const http = Promise.withResolvers<Message>()
    a.post.mockReturnValueOnce(http.promise)
    const commit = await a.outbox.sendWithFiles({ channelId, content, attachments: [photo('111')] },
      [{ key: 'tile', name: 'sample.png', library: { id: 'image' } } as DraftFile])
    if (!commit.saved) throw new Error(commit.error)
    const outcomes: string[] = []
    void commit.answer.then(m => outcomes.push(m.id), () => outcomes.push('refused'))
    const original = a.outbox.waitingIn(channelId)[0]!
    const { nonce, fileKey } = original
    const replacement: Outgoing = { ...original, failed: 'Different send', delivery: 'queue', attachments: [photo('222')] }
    if (other === 'removed') { localStorage.removeItem(key(nonce)); staged.delete(fileKey!) }
    if (other === 'replaced') { localStorage.setItem(key(nonce), JSON.stringify(replacement)); staged.set(fileKey!, ['kept']) }
    if (end === 'echo then HTTP') a.outbox.arrived(nonce, receipt(nonce))
    if (end === 'refused') http.reject(new a.ApiError(409, 'Review'))
    else http.resolve(receipt(nonce))
    await vi.advanceTimersByTimeAsync(0)
    if (end === 'HTTP then echo') a.outbox.arrived(nonce, receipt(nonce))
    expect.soft(outcomes).toEqual([end === 'refused' ? 'refused' : '81'])
    expect(a.post).toHaveBeenCalledTimes(1)
    if (other === 'replaced') {
      expect.soft(localStorage.getItem(key(nonce))).toBe(JSON.stringify(replacement))
      expect(staged.get(fileKey!)).toEqual(['kept'])
    }
    if (other === 'removed') expect(localStorage.getItem(key(nonce))).toBeNull()
  })
}
