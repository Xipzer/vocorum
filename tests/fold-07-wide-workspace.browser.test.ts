// Row 7 of the fold defaults: on a screen 3200px wide and up a session thread opens without a
// Workspace column beside it. Since the Workspace became a popover the column cannot be chosen. FOLD_SHOTS takes the pair's stills (fold-kit.ts).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
let work: ThreadChannel
const WIDE = { width: 3440, height: 1440 }

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Port the importer' })
  for (let i = 1; i <= 10; i++) await work.send(`Ported table ${i} of the importer; its rows match the old output.`)
  await f.hub.sessions.recompute(work.id)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const workspace = (p: Page) => p.getByRole('complementary', { name: 'Workspace' })

test.skipIf(!behaviour)('a session opens without a Workspace column, and Settings no longer offers one', async () => {
  // The Workspace is a popover over the chat now (workspace-popover.browser.test.ts): the column
  // and its Settings row are gone, also where the column had been chosen before.
  const p = await f.page(WIDE, { wideWorkspace: 'on' })
  await f.go(p, `#/c/${work.id}`)
  await p.locator('.app > .chat .composer textarea').waitFor()
  await p.waitForTimeout(500)
  expect(await workspace(p).count()).toBe(0)
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('menuitem', { name: 'User settings' }).or(p.getByText('User settings')).first().click()
  await p.locator('.settings-nav-item', { hasText: 'Appearance' }).click()
  await p.getByText('Column widths').waitFor()
  expect(await p.getByRole('switch', { name: 'Workspace beside every session' }).count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!stills)('stills: a session thread opens on a 3440px screen', async () => {
  const p = await f.page(WIDE)
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.app > .chat .composer textarea').waitFor()
  const anchor = p.locator('.app > .chat .chat-header')
  await still(p, '07-channel', anchor)
  await f.go(p, `#/c/${work.id}`)
  await p.locator('.message', { hasText: 'Ported table 10' }).waitFor()
  await p.waitForTimeout(800)
  await still(p, '07-session', anchor)
  await p.context().close()
}, 60_000)
