// A read whose answer went with the line is asked again on the new one, but only for the account that asked.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { HubState } from '../web/src/api.ts'

const saved = new Map<string, string>()
let asked: string[]
beforeEach(() => {
  vi.resetModules()
  saved.clear()
  asked = []
  vi.stubGlobal('localStorage', { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k) })
  // The first question of each is never answered; the next one is.
  vi.stubGlobal('fetch', (path: string, { method = 'GET', signal }: RequestInit) => {
    asked.push(`${method} ${path}`)
    if (asked.length > 1) return Promise.resolve(new Response('{"found":1}'))
    return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('ended'))))
  })
})
afterEach(() => vi.unstubAllGlobals())

const hub = (id: string) => ({ me: { id }, bot: { id: '20' }, input_guild_id: '12' }) as unknown as HubState
async function page() {
  const { bindInput } = await import('../web/src/input-owner.ts')
  bindInput(hub('31'))
  return { bindInput, ...await import('../web/src/api.ts') }
}

test('asked again for the same account', async () => {
  const { call, lineLost, lineBack } = await page()
  const answer = call('/client/search?q=heron')
  await vi.waitFor(() => expect(asked).toHaveLength(1))
  lineLost(); lineBack()
  expect(await answer).toEqual({ found: 1 })
  expect(asked).toEqual(['GET /client/search?q=heron', 'GET /client/search?q=heron'])
})

test.each(['in another window', 'in this one'])('not asked again once somebody else has signed in %s', async (where) => {
  const { bindInput, call, lineLost, lineBack } = await page()
  const answer = call('/client/search?q=heron').then(() => 'answered', (e: { status: number }) => e.status)
  await vi.waitFor(() => expect(asked).toHaveLength(1))
  lineLost()
  if (where === 'in this one') bindInput(hub('32'))
  else saved.set('input:active', 'other')
  lineBack()
  expect(await answer).toBe(0)
  expect(asked).toHaveLength(1)
})

test('a read that nothing comes back to is asked once more, and then says that it did not load', async () => {
  vi.useFakeTimers()
  try {
    vi.stubGlobal('fetch', (path: string, { method = 'GET', signal }: RequestInit) => {
      asked.push(`${method} ${path}`)
      return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('ended'))))
    })
    const { awayBy, call } = await page()
    awayBy(() => false)
    let said: unknown = null
    void call('/client/search?q=heron').catch((e) => { said = e })
    await vi.advanceTimersByTimeAsync(40_000)
    expect([asked.length, said]).toEqual([1, null])
    await vi.advanceTimersByTimeAsync(120_000)
    expect(asked).toHaveLength(2)
    expect(said).toBeInstanceOf(Error)
  } finally { vi.useRealTimers() }
})

test('one that has begun to come takes as long as it needs', async () => {
  vi.useFakeTimers()
  try {
    vi.stubGlobal('fetch', (path: string, { signal }: RequestInit) => {
      asked.push(path)
      const body = new ReadableStream<Uint8Array>({ start(to) {
        signal?.addEventListener('abort', () => to.error(new Error('ended')))
        setTimeout(() => { to.enqueue(new TextEncoder().encode('{"found":1}')); to.close() }, 200_000)
      } })
      return Promise.resolve(new Response(body))
    })
    const { call } = await page()
    const answer = call('/client/search?q=heron')
    await vi.advanceTimersByTimeAsync(210_000)
    expect(await answer).toEqual({ found: 1 })
    expect(asked).toHaveLength(1)
  } finally { vi.useRealTimers() }
})

test('a phone that slept over the limit gives a read its time once more', async () => {
  vi.useFakeTimers()
  try {
    let answer: ((r: Response) => void) | undefined
    vi.stubGlobal('fetch', (path: string, { signal }: RequestInit) => {
      asked.push(path)
      return new Promise<Response>((done, reject) => { answer = done; signal?.addEventListener('abort', () => reject(new Error('ended'))) })
    })
    const { awayBy, call } = await page()
    awayBy(() => false)
    let said: unknown = null
    void call('/client/search?q=heron').then((v) => { said = v }, (e) => { said = e })
    await vi.advanceTimersByTimeAsync(20_000)
    // The page's timers stand still meanwhile, and the one that is past goes as he looks again.
    vi.setSystemTime(Date.now() + 600_000)
    await vi.advanceTimersByTimeAsync(26_000)
    expect(said).toBe(null)
    answer!(new Response('{"found":1}'))
    await vi.advanceTimersByTimeAsync(10)
    expect([said, asked.length]).toEqual([{ found: 1 }, 1])
  } finally { vi.useRealTimers() }
})
