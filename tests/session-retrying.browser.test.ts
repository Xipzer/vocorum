// A failed run its machine will try again by itself reads "Waiting to retry" wherever a thread
// would read "failed": the channel list, the threads list, the Overview and the switcher, in
// the failure's colour still. Only where the hub says so (feature session-retrying); a plain
// failure, or an older hub, reads as before. FOLD_SHOTS takes stills in both themes.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { listedThread, rewriteState, NO_CHAT } from './helpers.ts'

let f: Fold
let retrying: ThreadChannel
let broken: ThreadChannel
const ERROR = 'Rate limited by the provider (429)'

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  retrying = await f.demo.kimaki.threads.create({ name: 'Nightly import' })
  await retrying.send('Importing the nightly batch.')
  broken = await f.demo.kimaki.threads.create({ name: 'Deploy the docs' })
  await broken.send('Deploying the docs.')
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// A request still on its way when the test closes its page is dropped with the page, not an error.
async function edited(p: Page, answer: () => Promise<void>) {
  try {
    await answer()
  } catch (e) {
    // The page's context may already be going: its answers are disposed before the page reads as closed.
    if (!p.isClosed() && !/has been disposed|has been closed/.test(String(e))) throw e
  }
}

// The hub's summaries as it sends them for these two threads: one failed and waiting to retry,
// one failed for good. `feature`: whether the hub says it marks retrying runs.
async function open(feature: boolean, theme: 'vocorum' | 'dark' = 'vocorum') {
  const p = await f.page('desktop', theme === 'dark' ? { theme: 'dark' } : {})
  await p.route('**/client/services', (r) => r.fulfill({ json: { available: false, services: [] } }))
  await rewriteState(p, state => {
    const features = state.features.filter(x => x !== 'session-retrying')
    return { ...state, features: feature ? [...features, 'session-retrying'] : features }
  })
  // How it failed is its last message, and he has not read it: the Inbox tells of no other.
  const end = String(BigInt(Date.now() + 60_000 - 1420070400000) << 22n)
  const failed = (id: string, more: Record<string, unknown>) => ({ state: 'failed', lastMessageId: end, since: new Date(Date.now() - 4 * 60_000).toISOString(), error: ERROR, ...more, id })
  const edit = (s: Record<string, unknown>) => (s['id'] === retrying.id ? { ...s, ...failed(retrying.id, { retrying: true }) } : s['id'] === broken.id ? { ...s, ...failed(broken.id, {}) } : s)
  await p.route('**/client/overview', (r) => edited(p, async () => {
    const answer = await r.fetch()
    const body = (await answer.json()) as { sessions: Array<Record<string, unknown>> }
    await r.fulfill({ response: answer, json: { ...body, sessions: body.sessions.map(edit) } })
  }))
  await p.routeWebSocket('**/client/events', (ws) => {
    const server = ws.connectToServer()
    server.onMessage((raw) => {
      const frame = JSON.parse(String(raw)) as { t: string; d: Record<string, unknown> }
      if (frame.t === 'SESSION_STATE' && !frame.d['removed']) frame.d = edit(frame.d)
      ws.send(JSON.stringify(frame))
    })
  })
  await f.go(p, NO_CHAT)
  // Failed threads are behind their channel's "N older" (LIST-009: only working, waiting or unread
  // ones are listed; the older row is marked failed). Unfolded, their own rows say how each failed.
  await listedThread(p, 'Nightly import', { channel: 'kimaki' })
  return p
}
const row = (p: Page, name: string) => p.locator('.sidebar .channel', { hasText: name })
const agentLine = (p: Page, name: string) => p.locator('.agents-panel :is(.ov-item, .run-row)', { hasText: name }).first()

test.skipIf(!behaviour)('a run waiting to retry says so in the list, Agents and the threads list, in the failure colour; a plain failure as before', async () => {
  const p = await open(true)
  // The channel list: the failure's edge for both, the words for each.
  await expect.poll(() => row(p, 'Nightly import').getAttribute('aria-description')).toBe('waiting to retry')
  expect(await row(p, 'Deploy the docs').getAttribute('aria-description')).toBe('failed')
  expect(await row(p, 'Nightly import').getAttribute('data-thread-activity')).toBe('failed')
  // Agents: under the failed ones, the retrying one says it waits to retry, before why.
  await openDashboardTab(p, 'Failed')
  await expect.poll(() => agentLine(p, 'Nightly import').innerText()).toContain(`Waiting to retry: ${ERROR}`)
  expect(await agentLine(p, 'Deploy the docs').innerText()).not.toContain('Waiting to retry')
  expect(await agentLine(p, 'Deploy the docs').innerText()).toContain(ERROR)
  // The Inbox tells it in the same words.
  await p.locator('.inbox-button').first().click()
  const told = (name: string) => p.locator('.inbox-panel .need-card', { hasText: name })
  await expect.poll(() => told('Nightly import').innerText()).toContain(`Waiting to retry: ${ERROR}`)
  expect(await told('Deploy the docs').innerText()).not.toContain('Waiting to retry')
  // The threads list of the channel: its line and its mark.
  await p.keyboard.press('Escape')
  await row(p, 'Nightly import').click()
  await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Threads', exact: true }).click()
  const card = p.locator('.panel-thread', { hasText: 'Nightly import' })
  await card.waitFor()
  expect(await card.getAttribute('data-edge')).toBe('failed')
  expect(await card.locator('.thread-open').getAttribute('aria-description')).toBe('Waiting to retry')
  expect(await card.locator('.ov-line').innerText()).toBe(`Waiting to retry: ${ERROR}`)
  expect(await p.locator('.panel-thread', { hasText: 'Deploy the docs' }).locator('.ov-line').innerText()).toBe(ERROR)
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('a hub that does not mark retrying runs: every failed run reads as failed', async () => {
  const p = await open(false)
  await expect.poll(() => row(p, 'Nightly import').getAttribute('aria-description')).toBe('failed')
  await openDashboardTab(p, 'Failed')
  await expect.poll(() => agentLine(p, 'Nightly import').innerText()).toContain(ERROR)
  expect(await agentLine(p, 'Nightly import').innerText()).not.toContain('Waiting to retry')
  await p.context().close()
}, 90_000)

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: the ${theme} theme`, async () => {
    const p = await open(true, theme)
    await openDashboardTab(p, 'Failed')
    await expect.poll(() => agentLine(p, 'Nightly import').innerText()).toContain('Waiting to retry')
    await still(p, `retrying-agents-${theme}`)
    await p.keyboard.press('Escape')
    await row(p, 'Nightly import').click()
    await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Threads', exact: true }).click()
    await p.locator('.panel-thread', { hasText: 'Nightly import' }).waitFor()
    await still(p, `retrying-threads-${theme}`)
    await p.context().close()
  }, 90_000)
