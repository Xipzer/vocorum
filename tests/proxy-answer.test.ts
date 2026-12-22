import { afterEach, expect, test, vi } from 'vitest'
import { ApiError, call } from '../web/src/api.ts'
import { unreached } from '../web/src/outbox.ts'

afterEach(() => vi.unstubAllGlobals())
const refused = async (status: number, body: string) => {
  vi.stubGlobal('fetch', async () => new Response(body, { status }))
  return call('/client/status').then(() => { throw new Error('answered') }, (e: unknown) => e as ApiError)
}

test('a proxy that finds no hub is said as no hub, not as its code or its page', async () => {
  for (const [status, body] of [[502, ''], [502, 'Bad Gateway'], [503, '<html><body><h1>503 Service Temporarily Unavailable</h1></body></html>'], [504, '']] as const) {
    const e = await refused(status, body)
    expect(e.message).toBe("Can't reach the hub. Check the connection and try again.")
    expect(e.status).toBe(status)
    expect(unreached(e)).toBe(true)
  }
  expect((await refused(404, '<html>nginx</html>')).message).toBe('HTTP 404')
})

test('what the hub itself says stays its own words', async () => {
  expect((await refused(503, '{"error":"The hub is restarting"}')).message).toBe('The hub is restarting')
  expect((await refused(403, '{"code":50013,"message":"Missing Permissions"}')).message).toBe("You don't have permission to do that here.")
})
