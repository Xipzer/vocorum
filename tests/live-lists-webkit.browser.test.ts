// Live lists in WebKit, the engine of the Mac and iPhone apps, which has no scroll anchoring of
// its own: a row arriving above what the reader looks at must not move it, on the Dashboard, the
// Mentions page, a side panel (Pinned messages, through the shared Panel) and the channel list.
// The hub is open on this computer (WebKit here has no TLS). Needs `pnpm build:web` and
// Playwright's WebKit.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { TextChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { webkit, type Browser, type Locator, type Page } from 'playwright-webkit'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { startTestHub, visit, waitFor, NO_CHAT } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'

const webDir = process.env['LIVE_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const webkitPath = process.env['PLAYWRIGHT_WEBKIT'] ?? (fs.existsSync(path.join(cache, 'webkit-2248/pw_run.sh')) ? path.join(cache, 'webkit-2248/pw_run.sh') : undefined)
const ready = Boolean(webkitPath) && fs.existsSync(path.join(webDir, 'index.html'))

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let owner = ''
const say = (channelId: string, content: string) => hub.twin.simulateUserMessage({ channelId, userId: owner, content })

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ tailscaleLogin: null })
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: initHub(t.paths, { localAccess: 'open' }), port: 0, webDir })
  await hub.start()
  owner = hub.options.config.ownerUserId
  demo = await startDemoBot(hub)
  // Enough of everything to scroll: sessions, mentions, pins and threads.
  for (let i = 1; i <= 14; i++) {
    const starter = await say(demo.kimaki.id, `Task ${i}, please`)
    const thread = await demo.kimaki.threads.create({ name: `Task ${String(i).padStart(2, '0')}`, startMessage: starter.id })
    await thread.send(`**Question:** Task ${i}: go ahead?`)
    await thread.send(`<@${owner}> note ${String(i).padStart(2, '0')} for you`)
    const pinned = await demo.website.send(`Pinned note ${String(i).padStart(2, '0')}`)
    await pinned.pin()
  }
  browser = await webkit.launch({ executablePath: webkitPath })
}, 180_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

async function page(): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 520 }, reducedMotion: 'reduce' })
  const p = await context.newPage()
  p.setDefaultTimeout(15_000)
  return p
}

// Scroll the list so `row` sits near the top of it, then make something arrive above; the row
// must not move.
async function steady(p: Page, scroller: Locator, row: Locator, arrive: () => Promise<void>, arrived: Locator, state: 'visible' | 'detached' = 'visible') {
  await row.waitFor()
  await p.mouse.move(2, 2)
  await row.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await scroller.evaluate((el) => (el.scrollTop -= 8))
  const before = (await row.boundingBox())!.y
  expect(await scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  await arrive()
  await arrived.waitFor({ state })
  await p.waitForTimeout(150)
  expect(Math.abs((await row.boundingBox())!.y - before)).toBeLessThan(1)
}

test.skipIf(!ready)('WebKit: Agents keeps its place when a question arrives above', async () => {
  const p = await page()
  await visit(p, `http://localhost:${hub.port}/${NO_CHAT}`)
  await openDashboardTab(p as never, 'Waiting')
  await steady(
    p,
    p.locator('.agents-panel .panel-body'),
    p.locator('.agents-panel :is(.ov-item, .run-row)', { hasText: 'Task 03' }),
    async () => {
      const starter = await say(demo.kimaki.id, 'One more question, please')
      const asked = await demo.kimaki.threads.create({ name: 'Arrived question', startMessage: starter.id })
      await asked.send('**Question:** Left or right?')
    },
    p.locator('.agents-panel :is(.ov-item, .run-row)', { hasText: 'Arrived question' }),
  )
  await p.context().close()
}, 60_000)

test.skipIf(!ready)('WebKit: the Mentions page keeps its place when a mention above is dismissed on another device', async () => {
  const p = await page()
  await visit(p, `http://localhost:${hub.port}/#/inbox`)
  await p.getByRole('radio', { name: 'All', exact: true }).click()
  await steady(
    p,
    p.locator('.inbox-panel .panel-body:has(.mentions-page)'),
    p.locator('.mentions-page .cm-row', { hasText: 'note 05' }).first(),
    async () => {
      // The page lists mentions as read when it opens; what changes it live is another device
      // dismissing one (or taking one back).
      const other = await page()
      await visit(other, `http://localhost:${hub.port}/#/inbox`)
      await other.getByRole('radio', { name: 'All', exact: true }).click()
      const row = other.locator('.mentions-page .cm-row', { hasText: 'note 14' })
      await row.hover()
      await row.getByRole('button', { name: 'Dismiss' }).click()
      await row.waitFor({ state: 'detached' })
      await other.context().close()
    },
    p.locator('.mentions-page .cm-row', { hasText: 'note 14' }),
    'detached',
  )
  await p.context().close()
}, 60_000)

test.skipIf(!ready)('WebKit: a side panel (Pinned messages) keeps its place when a pin arrives on top', async () => {
  const p = await page()
  await visit(p, `http://localhost:${hub.port}/#/c/${demo.website.id}`)
  await p.locator('.chat-header').getByRole('button', { name: 'Pinned Messages' }).click()
  const body = p.locator('.pins-panel > .panel-body')
  await steady(
    p,
    body,
    body.locator('.pin', { hasText: 'Pinned note 05' }),
    async () => {
      const pinned = await (demo.website as TextChannel).send('Arrived pin')
      await pinned.pin()
    },
    body.locator('.pin', { hasText: 'Arrived pin' }),
  )
  await p.context().close()
}, 60_000)

test.skipIf(!ready)('WebKit: the channel list keeps its place when a thread arrives above', async () => {
  const p = await page()
  await visit(p, `http://localhost:${hub.port}/#/c/${demo.website.id}`)
  const list = p.locator('.channel-list').first()
  await waitFor(async () => (await list.evaluate((el) => el.scrollHeight > el.clientHeight + 40)) || null)
  await steady(
    p,
    list,
    list.locator('.channel', { hasText: 'website' }).first(),
    async () => {
      // The agent answers in it: unread, it is listed (LIST-009 lists a read, idle thread under "N older").
      const starter = await say(demo.kimaki.id, 'Arrived thread, please')
      const arrived = await demo.kimaki.threads.create({ name: 'Arrived thread', startMessage: starter.id })
      await arrived.send('On it.')
    },
    list.locator('.channel', { hasText: 'Arrived thread' }),
  )
  await p.context().close()
}, 60_000)
