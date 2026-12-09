// Three of Discord's small ones: Ctrl+Shift+E in the open Inbox marks its top entry read
// (KEY0099), a bookmark in the Inbox has Remind me (FIN0042), and Server settings, Members has
// a search field (SET0098). FOLD_SHOTS takes the bookmark row and the members search in both themes.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
let marked: string
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // A device's first window reads everything there is: what is sent after it is unread.
  const first = await f.page('desktop')
  await f.go(first, '#/overview')
  await first.context().close()
  marked = (await f.demo.website.send('The ferry timetable for the islands.')).id
  await f.demo.kimaki.send(`<@${f.owner}> the lighthouse survey is ready.`)
  await f.hub.search.flush()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function inbox(p: Page) {
  await f.go(p, '#/overview')
  await p.locator('.user-panel > .inbox-button').click()
  await p.locator('.inbox-panel').waitFor()
}
const bookmark = (p: Page) => p.evaluate(([c, m]) => fetch(`/client/bookmarks/${c}/${m}`, { method: 'PUT' }).then((r) => r.status), [f.demo.website.id, marked] as const)

test.skipIf(!behaviour)('Ctrl+Shift+E in the open Inbox marks its top entry read', async () => {
  const p = await f.page('desktop')
  try {
    await inbox(p)
    // For you: the newest unread mention is read.
    const mention = p.locator('.inbox-panel .mention-row', { hasText: 'lighthouse survey' })
    await expect.poll(() => mention.getAttribute('class')).toContain('unread')
    await p.keyboard.press('Control+Shift+E')
    await expect.poll(() => mention.getAttribute('class')).not.toContain('unread')
    // Unreads: the top chat goes from the list.
    await p.getByRole('tab', { name: /Unreads/ }).click()
    const chats = p.locator('.inbox-panel .unread-chat')
    await chats.first().waitFor()
    const before = await chats.evaluateAll((all) => all.map((c) => c.getAttribute('aria-label')))
    await p.keyboard.press('Control+Shift+E')
    await expect.poll(() => chats.evaluateAll((all) => all.map((c) => c.getAttribute('aria-label')))).toEqual(before.slice(1))
    // Shut, it does nothing (Ctrl+E stays the emoji picker's).
    await p.keyboard.press('Escape')
    await p.locator('.inbox-panel').waitFor({ state: 'detached' })
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('a bookmark in the Inbox has Remind me, which sets a reminder about that message', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, '#/overview')
    expect(await bookmark(p)).toBeLessThan(300)
    await p.reload()
    await inbox(p)
    const row = p.locator('.reminder-row', { hasText: 'ferry timetable', has: p.getByRole('button', { name: 'Remove bookmark' }) })
    await row.getByRole('button', { name: 'Remind me' }).click()
    // The menu's first time, whatever the day (on a Sunday Tomorrow and Next week are one).
    await p.locator('.sheet-item').first().click()
    // It is a reminder about that message, listed under Reminders above.
    const made = () => p.evaluate(() => fetch('/client/schedules').then((r) => r.json()).then((s) => s.schedules.map((x: { kind: string; message_id: string | null }) => `${x.kind}:${x.message_id}`)))
    await expect.poll(made).toContain(`reminder:${marked}`)
    // Listed under Reminders above, with the message's words at once (its chat is not open).
    await p.locator('.reminder-row', { hasText: 'ferry timetable', hasNot: p.getByRole('button', { name: 'Remove bookmark' }) }).waitFor()
  } finally {
    await p.context().close()
  }
}, 60_000)

async function members(p: Page) {
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.side-title').click()
  await p.locator('.sheet-item', { hasText: 'Server settings' }).click()
  const layer = p.getByRole('dialog', { name: 'Server settings' })
  await layer.locator('.settings-nav-item', { hasText: /^Members$/ }).click()
  return layer
}

test.skipIf(!behaviour)('Server settings, Members: a search field keeps the members whose name matches', async () => {
  const p = await f.page('desktop')
  try {
    const layer = await members(p)
    const rows = layer.locator('.settings-content .settings-list').last().locator(':scope > *')
    await rows.first().waitFor()
    const all = await rows.count()
    const search = layer.getByRole('searchbox', { name: 'Search members' })
    await search.fill('owner')
    await expect.poll(() => rows.count()).toBeLessThan(all + 1)
    expect(await rows.first().innerText()).toMatch(/owner/i)
    await search.fill('zzzz')
    await layer.getByText('No members match.').waitFor()
    expect(await rows.count()).toBe(0)
    await search.fill('')
    await expect.poll(() => rows.count()).toBe(all)
  } finally {
    await p.context().close()
  }
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: the bookmark row and the members search, ${theme} theme`, async () => {
    const p = await f.page('desktop', theme === 'dark' ? { theme: 'dark' } : {})
    try {
      await f.go(p, '#/overview')
      await bookmark(p)
      await p.reload()
      await inbox(p)
      const row = p.locator('.reminder-row', { hasText: 'ferry timetable', has: p.getByRole('button', { name: 'Remove bookmark' }) })
      await row.hover()
      await still(p, `batch8-bookmark-${theme}`)
      await p.keyboard.press('Escape')
      const layer = await members(p)
      await layer.getByRole('searchbox', { name: 'Search members' }).fill('own')
      await still(p, `batch8-members-search-${theme}`)
    } finally {
      await p.context().close()
    }
  }, 90_000)
