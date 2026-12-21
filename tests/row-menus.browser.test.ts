// The menus of what stands beside the messages: the rows of the channel list and the people in a chat.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const items = async (p: Page) => (await p.locator('.sheet-item').allInnerTexts()).map((x) => x.split('\n')[0]!.trim())
const pick = (p: Page, name: string) => p.getByRole('menuitem', { name, exact: true }).click()

test.skipIf(!behaviour)('Mark As Read on the open thread ends a Mark Unread', async () => {
  const p = await f.page('desktop')
  try {
    const id = f.demo.thread.id
    await f.go(p, `#/c/${id}`)
    const row = p.locator(`.sidebar [data-nav="${id}"]`)
    const last = p.locator('.message .markdown').last()
    await last.click({ button: 'right' })
    await pick(p, 'Mark Unread')
    await expect.poll(() => row.getAttribute('class')).toMatch(/\bunread\b/)
    await row.click({ button: 'right' })
    await pick(p, 'Mark As Read')
    await expect.poll(() => row.getAttribute('class')).not.toMatch(/\bunread\b/)
    // Kept: the hub has it read for the next window too.
    await expect.poll(async () => {
      const s = await p.evaluate(() => fetch('/client/state').then((r) => r.json()))
      return BigInt(s.read?.[id] ?? 0) >= BigInt([...s.threads].find((t: { id: string }) => t.id === id).last_message_id)
    }).toBe(true)
  } finally { await p.context().close() }
}, 60_000)
