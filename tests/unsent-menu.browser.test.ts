// A row of his own that the hub does not have is not a message yet. A right click gave it its own menu (Retry, Copy
// Text, Delete), but "More", the toolbar and the keys offered a message's: Edit, React, Pin, Reminder, Copy Link and
// Delete each failed. And picked among others for Delete, it had the whole Delete refused.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const rows = (p: Page) => p.locator('.sheet .sheet-item')
const labels = async (p: Page) => { await rows(p).first().waitFor(); return (await rows(p).allInnerTexts()).map((s) => s.trim()) }
const shut = async (p: Page) => { await p.keyboard.press('Escape'); await p.locator('.sheet').waitFor({ state: 'detached' }) }

async function refused(p: Page, words: string) {
  await p.route('**/client/channels/*/messages', (r) => r.request().method() === 'POST' ? r.fulfill({ status: 403, json: { error: 'You cannot send messages here' } }) : r.fallback())
  const box = p.locator('.composer textarea').first()
  await box.fill(words)
  await box.press('Enter')
  const row = p.locator('.chat-history .message.unsent', { hasText: words })
  await row.waitFor()
  return row
}

test.skipIf(!behaviour)('one menu for an unsent message: by right click, by More and by key, and no toolbar of a message', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const row = await refused(p, 'This one is refused')
    await row.click({ button: 'right' })
    const own = await labels(p)
    expect(own).toContain('Copy Text')
    expect(own.at(-1)).toBe('Delete')
    await shut(p)
    await row.hover()
    await p.waitForTimeout(200)
    expect(await row.locator('.message-actions').count()).toBe(0)
    await row.getByRole('button', { name: 'More actions' }).dispatchEvent('click')
    expect(await labels(p)).toEqual(own)
    await shut(p)
    for (const key of ['e', 'p', '+', 'r', 'Delete']) {
      await row.focus()
      await row.press(key)
      expect(await labels(p), key).toEqual(own)
      await shut(p)
    }
    await row.click({ button: 'right' })
    await rows(p).filter({ hasText: /^Delete$/ }).click()
    await row.waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('while he picks messages, one that was not sent cannot be picked', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const box = p.locator('.composer textarea').first()
    await box.fill('A sent one of mine')
    await box.press('Enter')
    const sent = p.locator('.chat-history .message:not(.sending)', { hasText: 'A sent one of mine' })
    await sent.waitFor()
    await refused(p, 'Another one refused')
    await sent.click({ button: 'right' })
    await rows(p).filter({ hasText: 'Select Messages' }).click()
    await p.getByRole('checkbox', { name: /A sent one of mine/ }).waitFor()
    expect(await p.getByRole('checkbox', { name: /Another one refused/ }).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
