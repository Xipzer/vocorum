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
