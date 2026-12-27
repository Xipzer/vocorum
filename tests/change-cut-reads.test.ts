// Changes that ended with the line they went out on may each have been made: the page reads what the hub has, once for all of them.

import { afterEach, expect, test, vi } from 'vitest'
import { call, type HubState } from '../web/src/api.ts'
import { UNSURE } from '../web/src/failure.ts'
import { store } from '../web/src/store.ts'

const saved = store.data
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); store.data = saved })

test('five changes cut within a second are one read of the state and of the open chat, and a later one is another', async () => {
  vi.useFakeTimers()
  const state = { bot: { id: '10' }, me: { id: '11' }, device: { id: '12' }, guild: { id: '13' }, channels: [], threads: [] } as unknown as HubState
  store.data = { ...saved, online: true, state }
  const read = vi.spyOn(store, 'loadState').mockResolvedValue(), chat = vi.spyOn(store, 'loadMessages').mockResolvedValue(undefined as never)
  const { shown } = store as unknown as { shown: Map<string, number> }
  shown.set('20', 1)
  try {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: UNSURE, reason: 'no-connection' }), { status: 502 }))
    const cut = (n: number) => expect(call(`/client/channels/${n}`, { method: 'PATCH', json: {}, signal: new AbortController().signal })).rejects.toMatchObject({ status: 0, message: UNSURE })
    for (let n = 0; n < 5; n++) {
      await cut(n)
      await vi.advanceTimersByTimeAsync(150)
    }
    await vi.advanceTimersByTimeAsync(5_000)
    expect([read.mock.calls.length, chat.mock.calls.length]).toEqual([1, 1])
    await cut(5)
    await vi.advanceTimersByTimeAsync(5_000)
    expect([read.mock.calls.length, chat.mock.calls.length]).toEqual([2, 2])
    // The hub is gone meanwhile: with it back all is read anyway.
    await cut(6)
    store.data = { ...store.data, online: false }
    await vi.advanceTimersByTimeAsync(5_000)
    expect(read).toHaveBeenCalledTimes(2)
  } finally { shown.delete('20') }
})
