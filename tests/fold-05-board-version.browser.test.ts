// Row 5 of the fold defaults: the board on screen stays while he reads it. A newer version waits
// behind "vN is ready · Show" in the byline, so the Workspace neither changes nor widens by itself
// (a first typed block used to take it from 400px to 40% of the window). FOLD_SHOTS takes stills.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Message, ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

// The Workspace popover (phase 0) hides the old board panel and its typed blocks; phase 3 deletes them and these tests.
const OLD_BOARD_HIDDEN = true

let f: Fold
let work: ThreadChannel
let carrier: Message
let version = 1
const fence = (kind: string, value: unknown) => '```board:' + kind + '\n' + JSON.stringify(value) + '\n```'
const plain = (v: number) => `---\npanel: board\ntitle: Cache rework\nv: ${v}\n---\n## Now\nReading how the cache is filled.\n\n## Facts\n- The cache is filled on first read.\n- Entries never expire.\n- Two callers race on a cold start.\n`
const typed = (v: number) => `---\npanel: board\ntitle: Cache rework\nv: ${v}\n---\n## Now\n${fence('step', { id: 'now', label: 'Running the cache tests' })}\n\n${fence('tests', { passed: 41, failed: 2, skipped: 0, failures: [{ name: 'cold start race', message: 'two fills' }, { name: 'expiry', message: 'never expires' }] })}\n\n## Facts\n- Entries expire after ten minutes now.\n`
const file = (body: string) => ({ name: 'board.panel.md', attachment: Buffer.from(body) })

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Rework the cache' })
  for (let i = 1; i <= 6; i++) await work.send(`Note ${i}: the cache keeps every entry forever.`)
  carrier = await work.send({ content: 'Board updated', files: [file(plain(1))] })
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const region = (p: Page) => p.getByRole('region', { name: 'Agent board' })
const panelWidth = (p: Page) => p.locator('.side-panel.workspace').evaluate((el) => Math.round(el.getBoundingClientRect().width))
async function publish(body: (v: number) => string) {
  version++
  await carrier.edit({ content: 'Board updated', attachments: [], files: [file(body(version))] })
  await f.hub.events.flush()
}
async function open(size: 'desktop' | 'phone') {
  const p = await f.page(size)
  await f.go(p, `#/c/${work.id}?p=board`)
  await region(p).getByText('Two callers race on a cold start.').waitFor()
  return p
}

test.skipIf(OLD_BOARD_HIDDEN || !behaviour)('a new version waits behind "is ready" and neither changes nor widens the Workspace until asked for', async () => {
  await publish(plain)
  const p = await open('desktop')
  const width = await panelWidth(p)
  await publish(typed)
  const ready = region(p).getByRole('button', { name: `v${version} is ready · Show` })
  await ready.waitFor()
  expect(await region(p).getByText('Two callers race on a cold start.').count()).toBe(1)
  expect(await region(p).locator('.board-block').count()).toBe(0)
  expect(await panelWidth(p)).toBe(width)
  await ready.click()
  await region(p).getByText('Running the cache tests').waitFor()
  expect(await panelWidth(p)).toBeGreaterThan(width)
  expect(await region(p).getByRole('button', { name: /is ready/ }).count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(OLD_BOARD_HIDDEN || !stills)('stills: the agent publishes a version with typed blocks while he reads the board', async () => {
  for (const size of ['desktop', 'phone'] as const) {
    await publish(plain)
    const p = await open(size)
    const anchor = region(p).getByText('Two callers race on a cold start.')
    await still(p, `05-${size}-reading`, anchor)
    await publish(typed)
    await p.waitForTimeout(1500)
    await still(p, `05-${size}-published`, anchor)
    await p.context().close()
  }
}, 90_000)
