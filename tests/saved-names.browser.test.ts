// A saved message reads as the chat reads it: who wrote it (an agent by its machine's name) and who its words
// mention, in Bookmarks, Reminders and Scheduled, also for a chat this device has not opened.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const said = await f.demo.website.send(`<@${f.owner}> the harbour survey is in <#${f.demo.website.id}>.`)
  const owner = await pairedDevice(f.hub, 'saved-names')
  await owner.json(`/client/bookmarks/${f.demo.website.id}/${said.id}`, { method: 'PUT' })
  const at = Date.now() + 7_200_000
  await owner.json('/client/schedules', { method: 'POST', json: { kind: 'reminder', channel_id: f.demo.website.id, message_id: said.id, at } })
  await owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: f.demo.website.id, content: `<@${f.owner}> read the survey in <#${f.demo.website.id}>.`, at } })
}, 180_000)
afterAll(async () => { if (f) await f.stop() })

const texts = (p: Page) => p.locator('.reminder-text').allInnerTexts()
test.skipIf(!ready)('a saved message names its author and the people and channels in it as the chat does', async () => {
  const p = await f.page('desktop')
  try {
    // Another chat: the message itself is not loaded here.
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.inbox-button').click()
    const tabs = p.getByRole('tablist', { name: 'Inbox' })
    const saved = 'Workstation: @owner the harbour survey is in #website.'
    for (const tab of ['Bookmarks', 'Reminders']) {
      await tabs.getByRole('tab', { name: tab }).click()
      await p.locator('.reminder-text').first().waitFor()
      expect.soft(await texts(p), tab).toEqual([saved])
    }
    await p.keyboard.press('Escape')
    await p.locator('.user-panel > .agents-button').click()
    await p.getByRole('tab', { name: /^Scheduled/ }).click()
    await p.locator('.scheduled-list .reminder-text').nth(1).waitFor()
    expect.soft(await texts(p)).toEqual(['@owner read the survey in #website.', saved])
    // As the chat itself says it (its channel mention draws the # as an icon).
    await f.go(p, `#/c/${f.demo.website.id}`)
    await expect.poll(() => p.locator('.message .markdown', { hasText: 'the harbour survey is in' }).innerText()).toBe('@owner the harbour survey is in website.')
  } finally { await p.context().close() }
}, 60_000)
