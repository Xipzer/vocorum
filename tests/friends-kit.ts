// What the hub says of friends (friends-app-contract.md), made up: a state with more in it, and events between the
// hub's own ones. The rest of the page runs against the test's real hub.
import type { Page } from 'playwright-core'

const FRIENDS = new Set(['full-access-v1', 'dm-call-v1', 'add-computer-v1'])
/** Of the friends' words the hub says exactly `features`. */
export async function friendly(page: Page, features: string[], state: Record<string, unknown> = {}) {
  const line: { tell?: (t: string, d: unknown) => void } = {}
  const now = { ...state }
  await page.route((url) => url.pathname === '/client/state', async (route) => {
    const response = await route.fetch({ headers: { ...(await route.request().allHeaders()), 'x-vocorum-state': '' } })
    const json = await response.json()
    await route.fulfill({ response, json: { ...json, features: [...(json.features ?? []).filter((f: string) => !FRIENDS.has(f)), ...features], ...now } })
  })
  await page.routeWebSocket(/\/client\/events/, (client) => {
    // One count over the hub's events and the made-up ones: a hole in it would be read as a missed event.
    let s = 0
    const server = client.connectToServer()
    server.onMessage((m) => {
      const frame = JSON.parse(String(m))
      client.send(typeof frame.s === 'number' ? JSON.stringify({ ...frame, s: s++ }) : String(m))
    })
    line.tell = (t, d) => client.send(JSON.stringify({ t, d, s: s++ }))
  })
  return {
    /** The hub says it now, and in every state it is asked for. */
    say(t: string, d: unknown, patch: Record<string, unknown> = {}) {
      Object.assign(now, patch)
      line.tell!(t, d)
    },
  }
}
