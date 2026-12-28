// A chat that holds nothing but its start is read again at the greeting and after a lost line: its start stands meanwhile,
// and no outlines of messages come in over it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`the start of an empty chat stands from its first answer on, ${size}`, async () => {
  const empty = await f.demo.kimaki.guild.channels.create({ name: `berth-${size}`, type: 0, parent: f.demo.kimaki.parentId })
  const p = await f.page(size)
  let asked = 0, away = false
  const lines = new Set<{ close: () => unknown }>()
  await p.routeWebSocket('**/client/events', (line) => { if (away) return void line.close(); line.connectToServer(); lines.add(line) })
  await p.route(`**/client/channels/${empty.id}/messages?*`, async (r) => { asked++; await new Promise((done) => setTimeout(done, asked > 1 ? 900 : 0)); await r.fallback().catch(() => {}) })
  await p.addInitScript(() => {
    const w = window as unknown as { both: number; started: number }
    w.both = w.started = 0
    const look = () => {
      if (document.querySelector('.app > .chat .channel-start')) {
        w.started++
        if (document.querySelector('.app > .chat .chat-history .skeleton-bar')) w.both++
      }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  await f.go(p, `#/c/${empty.id}`)
  await p.locator('.app > .chat .channel-start').waitFor()
  await p.waitForTimeout(500)
  // The line is lost and comes back: what he may have missed is asked for.
  away = true
  for (const line of lines) await line.close()
  await p.waitForTimeout(300)
  away = false
  await expect.poll(() => asked, { timeout: 15_000 }).toBeGreaterThan(1)
  await p.waitForTimeout(1200)
  const seen = await p.evaluate(() => { const w = window as unknown as { both: number; started: number }; return { both: w.both, started: w.started > 5 } })
  expect(seen).toEqual({ both: 0, started: true })
  await p.context().close()
}, 60_000)

// Its Workspace knows the same: open over an empty chat, it goes on saying that there is nothing while the chat is read again.
test.skipIf(!behaviour)('the Workspace of an empty chat stands while the chat is read again', async () => {
  const empty = await f.demo.kimaki.guild.channels.create({ name: 'berth-files', type: 0, parent: f.demo.kimaki.parentId })
  const p = await f.page('desktop')
  let asked = 0
  await p.route(`**/client/channels/${empty.id}/messages?*`, async (r) => { asked++; await new Promise((done) => setTimeout(done, asked > 1 ? 900 : 0)); await r.fallback().catch(() => {}) })
  await f.go(p, `#/c/${empty.id}`)
  await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
  await p.locator('.workspace-pop .wsp-empty').waitFor()
  await p.evaluate(() => {
    const seen = new Set<string>()
    Object.assign(window, { seen })
    const look = () => {
      seen.add([...document.querySelectorAll('.workspace-pop :is(.wsp-empty, .page-waits)')].map((el) => (el.matches('.page-waits') ? 'waits' : 'empty')).join())
      requestAnimationFrame(look)
    }
    look()
  })
  const before = asked
  // The line is cut at the hub's end.
  for (const s of (f.hub.events as unknown as { sockets: Map<{ terminate(): void }, unknown> }).sockets.keys()) s.terminate()
  await expect.poll(() => asked, { timeout: 15_000 }).toBeGreaterThan(before)
  await p.waitForTimeout(1200)
  expect(await p.evaluate(() => [...(window as unknown as { seen: Set<string> }).seen])).toEqual(['empty'])
  await p.context().close()
}, 60_000)
