// Row 10 of the fold defaults: with the channel list folded (and its inbox bell with it), or
// behind the back button on a phone, the header's list button counts what the bell counts outside
// this chat (mentions, sessions waiting on him or failed, requests, due reminders), not mentions
// alone. FOLD_SHOTS takes the pair's stills (fold-kit.ts).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // The demo thread asks him a question: one session waits on him, with no mention.
  await f.hub.sessions.recompute(f.demo.thread.id)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const badge = (p: Page) => p.locator('.chat-header button[aria-label="Channels"] .back-badge')
const FOLDED = { 'column:side': JSON.stringify({ width: 264, collapsed: true }) }

test.skipIf(!behaviour)('the folded list\'s button counts the session waiting on him, on a desktop and on a phone', async () => {
  const p = await f.page('desktop', FOLDED)
  await f.go(p, `#/c/${f.demo.website.id}`)
  await expect.poll(() => badge(p).textContent()).toBe('1')
  expect(await p.locator('.user-panel .inbox-button').isVisible()).toBe(false)
  // In the waiting thread itself it is not counted again.
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await expect.poll(() => badge(p).count()).toBe(0)
  await p.context().close()
  const m = await f.page('phone')
  await f.go(m, `#/c/${f.demo.website.id}`)
  await expect.poll(() => badge(m).textContent()).toBe('1')
  await m.context().close()
}, 60_000)

test.skipIf(!stills)('stills: the channel list folded while a session waits on him', async () => {
  const p = await f.page('desktop', FOLDED)
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.composer textarea').waitFor()
  await p.waitForTimeout(800)
  await still(p, '10-desktop')
  await p.context().close()
  const m = await f.page('phone')
  await f.go(m, `#/c/${f.demo.website.id}`)
  await m.locator('.composer textarea').waitFor()
  await m.waitForTimeout(800)
  await still(m, '10-phone')
  await m.context().close()
}, 60_000)
