// Search and the Workspace stand still: a press, an answer or a list that loads leaves what he sees in its place, or takes
// it there in one move he can follow (tests/leaps-kit.ts). The hub answers late, as it may.
// Needs `pnpm build:web` and a Playwright browser.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'

const check = test.skipIf(!behaviour)
const LATE = 300
const SIZES = [['a computer', { width: 1440, height: 900 }, false], ['an iPad', { width: 1376, height: 1032 }, true], ['a phone', { width: 402, height: 874 }, true]] as const
let f: Fold, work: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  for (let i = 0; i < 6; i++) await f.demo.kimaki.send(`Lantern ${i} https://example.com/${i}`)
  const t = await f.demo.kimaki.threads.create({ name: 'A page to look at' })
  await t.send('The page is there.')
  work = t.id
  await waitFor(() => f.hub.sessions.summaryOf(work)?.machine)
  const body = `<!doctype html><meta name="viewport" content="width=device-width"><h1>Report</h1>${'<p>Words that fill the line and go on to the next one, as a report has them.</p>'.repeat(40)}`
  const r = await fetch(`${f.origin}/hub/workspace/${work}/items/report`, { method: 'PUT', body, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': 'Report' } })
  expect(r.status).toBeLessThan(300)
  await f.hub.search.flush()
}, 120_000)
afterAll(async () => { await f?.stop() })

for (const [name, size, touch] of SIZES) {
  const press = (at: Locator) => (touch ? at.tap() : at.click())
  const still = async (p: Page, what: string, within: string, go: () => Promise<unknown>) => {
    await watchLeaps(p, within)
    await go()
    await p.waitForTimeout(LATE * 2 + 500)
    const seen = await leaps(p)
    expect(seen.frames, `${name}: ${what}, frames read`).toBeGreaterThan(10)
    expect.soft(seen.found.map((l) => `${l.x}, ${l.y} px at ${l.at} ms: ${l.what}`).join('\n'), `${name}: ${what}`).toBe('')
  }
  const late = (p: Page) => p.route('**/client/**', async (r) => { await new Promise((done) => setTimeout(done, LATE)); await r.fallback().catch(() => {}) })

  check(`${name}: Search's tabs, tools and rows stand still as he goes through it`, async () => {
    const p = await f.page(size, {}, { touch })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await late(p)
      if (touch) await p.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
      else await p.keyboard.press('Control+f')
      await p.locator('.search-panel').waitFor()
      await p.waitForTimeout(1200)
      const tab = (t: string) => p.getByRole('tab', { name: t })
      for (const t of ['Media', 'Links', 'Files', 'Threads', 'Members']) await still(p, t, '.search-panel', () => press(tab(t)))
      const field = p.getByRole('textbox', { name: 'Search messages' })
      await still(p, 'the first letters', '.search-panel', () => field.pressSequentially('lan', { delay: 60 }))
      await still(p, 'the words', '.search-panel', () => field.fill('lantern'))
      await still(p, 'Messages', '.search-panel', () => press(tab('Messages')))
      if (!touch) {
        await p.locator('.search-toolbar').getByRole('button', { name: 'Sort' }).click()
        await still(p, 'Oldest', '.search-toolbar', () => p.getByRole('menuitemradio', { name: 'Oldest' }).click())
      }
      await still(p, 'Clear', '.search-panel', () => press(p.getByRole('button', { name: 'Clear search' })))
      await still(p, 'the whole server', '.search-panel', () => press(p.getByRole('button', { name: 'Search the whole server' })))
      await still(p, 'Channels', '.search-panel', () => press(tab('Channels')))
      await still(p, 'a channel', '.search-panel', () => press(p.locator('.search-place', { hasText: 'website' }).first()))
    } finally { await p.context().close() }
  }, 120_000)

  check(`${name}: a Workspace page goes to another size in one move, and its tools stand still`, async () => {
    const p = await f.page(size, {}, { touch })
    try {
      await f.go(p, `#/c/${work}`)
      await press(p.locator('.app > .chat .chat-header').getByRole('button', { name: /^Workspace/ }))
      const pane = p.locator('.workspace-pop')
      await p.frameLocator('.wsp-frame').getByRole('heading', { name: 'Report' }).waitFor()
      await p.waitForTimeout(800)
      const tool = (t: string) => pane.getByRole('button', { name: t, exact: true })
      const steps = ["Show the page's source", 'Show the page', ...(size.width < 768 ? ['Full screen', 'Smaller'] : ['Cover the chat', 'Panel size', 'Full screen', 'Exit full screen', 'Cover the chat', 'Full screen', 'Exit full screen'])]
      for (const t of steps) await still(p, t, '.workspace-pop', () => press(tool(t)))
      // At rest the page has the whole room again, by its styles alone.
      expect(await pane.locator('.wsp-body').getAttribute('style')).toBeFalsy()
      const [a, b] = await Promise.all([pane.boundingBox(), pane.locator('.wsp-body').boundingBox()])
      expect(Math.abs(a!.width - b!.width)).toBeLessThanOrEqual(2)
    } finally { await p.context().close() }
  }, 120_000)
}
