// A message's hover toolbar on a computer, as Discord's: its quick reactions are the emoji he used
// last, made up from the usual three when there are fewer. (They were always 👍 ✅ 👀.) And in Dark,
// Discord's own theme, a message jumped to is tinted as Discord tints it: 16% of the accent (was 29%).

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const quick = async (storage: Record<string, string>) => {
  const p = await f.page('desktop', storage)
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const row = p.locator('.message:not(.system)').last()
    await row.hover()
    await row.locator('.message-actions .quick').first().waitFor()
    return { labels: await row.locator('.message-actions .quick').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label'))), tint: await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--highlight-bg').replace(/\s+/g, ' ').trim()) }
  } finally { await p.context().close() }
}

test.skipIf(!behaviour)('the hover toolbar offers the three emoji used last, the usual three making up the number', async () => {
  expect((await quick({})).labels).toEqual(['React 👍', 'React ✅', 'React 👀'])
  expect((await quick({ 'emoji:recent': JSON.stringify(['🎉', '🔥']) })).labels).toEqual(['React 🎉', 'React 🔥', 'React 👍'])
  expect((await quick({ 'emoji:recent': JSON.stringify(['🎉', '🔥', '👀', '😀']) })).labels).toEqual(['React 🎉', 'React 🔥', 'React 👀'])
}, 90_000)

test.skipIf(!behaviour)('Dark tints a jumped-to message at 16% of the accent, as Discord', async () => {
  // As computed: the accent's own numbers stand in it, and the alpha may come without its leading zero.
  expect((await quick({ theme: 'dark' })).tint).toMatch(/^rgb\(88 101 242 \/ 0?\.161\)$/)
}, 60_000)
