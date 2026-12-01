// Row 4 of the fold defaults: while the pointer rests on the channel list its threads stay as
// they are. A thread an agent starts meanwhile joins the list when the pointer leaves, so the row
// under the pointer is still the one he was about to click. FOLD_SHOTS takes the pair's stills.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, places, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
const TITLES = ['Speed up the search index', 'Retry uploads on a flaky link', 'Dark mode for the docs', 'Trim the bundle size', 'Fix the tooltip flicker']

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (const title of TITLES) {
    const t = await f.demo.kimaki.threads.create({ name: title })
    await t.send(`Working on: ${title.toLowerCase()}.`)
  }
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const row = (p: Page, title: string) => p.locator('.sidebar .channel[data-nav]', { hasText: title })
const rows = (p: Page) => places(p, '.sidebar .channel-list .channel').then((all) => all.map((place) => place.replace(/^.* @ /, '')))
async function start(title: string) {
  const t = await f.demo.kimaki.threads.create({ name: title })
  await t.send(`Started: ${title}.`)
  await f.hub.events.flush()
  return t
}

test.skipIf(!behaviour)('a thread started while the pointer rests on the list joins it only when the pointer leaves', async () => {
  const p = await f.page()
  await f.go(p, `#/c/${f.demo.website.id}`)
  const target = row(p, 'Trim the bundle size')
  await target.waitFor()
  const box = (await target.boundingBox())!
  await p.mouse.move(box.x + 40, box.y + box.height / 2)
  await p.waitForTimeout(200)
  const before = await rows(p)
  const name = 'Answer the release questions'
  await start(name)
  await p.waitForTimeout(1500)
  expect(await row(p, name).count()).toBe(0)
  expect(await rows(p)).toEqual(before)
  // The row under the pointer is the one it was on.
  expect(await p.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('.channel')?.textContent, [box.x + 40, box.y + box.height / 2])).toContain('Trim the bundle size')
  await p.mouse.move(900, 500)
  await row(p, name).waitFor()
  await p.context().close()
}, 60_000)

test.skipIf(!stills)('stills: an agent starts a thread while his pointer rests on a row', async () => {
  const p = await f.page()
  await f.go(p, `#/c/${f.demo.website.id}`)
  const target = row(p, 'Trim the bundle size')
  await target.waitFor()
  const box = (await target.boundingBox())!
  const pointer = { x: box.x + 40, y: box.y + box.height / 2 }
  await p.mouse.move(pointer.x, pointer.y)
  await p.waitForTimeout(600)
  await still(p, '04-pointing', target, { pointer })
  await start('Answer the release questions')
  await p.waitForTimeout(1500)
  await still(p, '04-new-thread', target, { pointer })
  await p.context().close()
}, 60_000)
