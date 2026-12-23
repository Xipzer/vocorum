// Row 9 of the fold defaults: the Workspace button's dot (something there waits on him) follows the
// Workspace when it leaves the toolbar: onto More in a narrow header, and after the title on a
// phone, whose sheet lists "Workspace · needs you". FOLD_SHOTS takes the pair's stills.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
// The demo thread asks him a question with buttons: its Workspace waits on him.
const thread = () => `#/c/${f.demo.thread.id}`
const NARROW = { width: 900, height: 900 }

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const dot = (p: Page, selector: string) => p.locator(selector).first().evaluate((el) => getComputedStyle(el, '::after').content !== 'none' && getComputedStyle(el, '::after').display !== 'none')

test.skipIf(!behaviour)('in a narrow header the dot is on More, and on a phone after the title', async () => {
  const p = await f.page(NARROW)
  await f.go(p, thread())
  await p.locator('.composer textarea').waitFor()
  // A 900px window leaves the chat under 640px: the Workspace button leaves the toolbar.
  await expect.poll(() => p.locator('.chat-header button[aria-label="Workspace"]').isVisible()).toBe(false)
  // The question comes with the chat's messages, which may be a moment behind the box.
  await expect.poll(() => dot(p, '.chat-header button[aria-label="More"]')).toBe(true)
  await p.getByRole('button', { name: 'More', exact: true }).click()
  await p.getByRole('menuitem', { name: 'Workspace · needs you' }).waitFor()
  await p.context().close()

  const m = await f.page('phone')
  await f.go(m, thread())
  await m.locator('.composer textarea').waitFor()
  await expect.poll(() => dot(m, '.chat-header .chat-title')).toBe(true)
  await m.locator('.chat-header .chat-title').tap()
  await m.getByRole('button', { name: 'More options' }).tap()
  await m.getByRole('menuitem', { name: 'Workspace · needs you' }).waitFor()
  await m.context().close()
}, 60_000)

test.skipIf(!stills)('stills: a thread waiting on him, the Workspace button folded away', async () => {
  const p = await f.page(NARROW)
  await f.go(p, thread())
  await p.locator('.composer textarea').waitFor()
  await p.waitForTimeout(600)
  await still(p, '09-narrow')
  await p.context().close()
  const m = await f.page('phone')
  await f.go(m, thread())
  await m.locator('.composer textarea').waitFor()
  await m.waitForTimeout(600)
  await still(m, '09-phone')
  await m.context().close()
}, 60_000)
