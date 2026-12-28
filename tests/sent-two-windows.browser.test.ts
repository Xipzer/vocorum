// Two windows stand open and what he sends goes from one. The other hears of it live first and takes it off the list they
// share; in the one that sent it the live line is silent. The hub's answer to the send alone brings it there, and an
// answer for the newest messages that was read before the send does not take it away.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { wholeState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour).each([1, 2])('what he sent stays in the window that sent it, answer %s for the newest messages being older', async (nth) => {
  const other = await f.page('desktop'), words = `Tide at ${nth} o'clock`
  try {
    await f.go(other, `#/c/${f.demo.website.id}`)
    await other.locator('.app > .chat .message').last().waitFor()
    const p = await other.context().newPage()
    let asked = 0, held = false, letGo = () => {}
    const gate = new Promise<void>((resolve) => { letGo = resolve })
    await p.routeWebSocket('**/client/events', (ws) => {
      const hub = ws.connectToServer()
      hub.onMessage((m) => { if (!String(m).includes('"MESSAGE_CREATE"')) ws.send(m) })
    })
    // The first is asked beside the state, the second as the line greets a page whose hub kept nothing for it.
    if (nth === 2) await p.route('**/client/state', async (r) => {
      const response = await wholeState(r), { lines: _, ...state } = await response.json()
      await r.fulfill({ response, json: state })
    })
    await p.route(/\/messages\?limit=50(&read=\d+)?(&jobs=1)?$/, async (r) => {
      if (++asked !== nth) return r.fallback()
      const response = await r.fetch()
      held = true
      await gate
      await r.fulfill({ response }).catch(() => {})
    })
    await p.goto(other.url())
    const box = p.locator('.composer textarea'), row = p.locator('.app > .chat .message:not(.sending)', { hasText: words })
    await box.waitFor()
    await expect.poll(() => held, { timeout: 8000 }).toBe(true)
    await box.fill(words)
    await box.press('Enter')
    await other.locator('.app > .chat .message:not(.sending)', { hasText: words }).waitFor()
    await expect.poll(() => row.count(), { timeout: 4000 }).toBe(1)
    letGo()
    await p.waitForTimeout(1500)
    expect(await row.count()).toBe(1)
  } finally { await other.context().close() }
}, 40_000)
