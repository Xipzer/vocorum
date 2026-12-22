// The inbox has Discord's Unreads beside For you: every chat with messages he has not read, newest
// first, each with its newest unread lines and a tick that reads it; Mark all read reads them all;
// a new message brings its chat back. FOLD_SHOTS takes the tab in both themes, desktop and phone.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { shownText, NO_CHAT } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function unreads(size: 'desktop' | 'phone', theme: 'vocorum' | 'dark' = 'vocorum') {
  const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
  await f.go(p, NO_CHAT)
  if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.user-panel > .inbox-button').click()
  await p.getByRole('tab', { name: /Unreads/ }).click()
  // First sight is read (store.ts): what arrives after it is not.
  await news()
  return p
}
let sent = 0
async function news() {
  sent++
  await f.demo.website.send(`The preview build is up (${sent}).`)
  await f.demo.website.send('Lighthouse score went from 71 to 94.')
  await f.demo.kimaki.send(`Nightly import finished (${sent}).`)
}
const chats = (p: Page) => p.locator('.unread-chat')

test.skipIf(!behaviour)('Unreads lists the chats he has not read with their newest lines; a tick reads one, Mark all read the rest, a new message brings it back', async () => {
  const p = await unreads('desktop')
  expect(await p.getByRole('tab', { name: /For you/ }).getAttribute('aria-selected')).toBe('false')
  const website = chats(p).filter({ hasText: '#website' })
  await website.locator('.cm-row').first().waitFor()
  // Newest first, at most three lines each.
  expect(await shownText(website.locator('.cm-text').first())).toBe('Lighthouse score went from 71 to 94.')
  expect(await website.locator('.cm-row').count()).toBeLessThanOrEqual(3)
  const before = await chats(p).count()
  expect(before).toBe(2)
  expect(await chats(p).first().innerText()).toContain('#kimaki')
  expect(await p.getByRole('tab', { name: /Unreads/ }).innerText()).toBe(`Unreads ${before}`)
  // The tick reads that chat: it leaves the list.
  await website.getByRole('button', { name: 'Mark read' }).click()
  await expect.poll(() => website.count()).toBe(0)
  expect(await chats(p).count()).toBe(before - 1)
  // Mark all read empties it.
  await p.locator('.side-panel').getByRole('button', { name: 'Mark all read' }).click()
  await p.getByText('No unread messages').waitFor()
  // Something new in a chat brings it back.
  await f.demo.website.send('Deployed to production.')
  await expect.poll(() => website.locator('.cm-text').first().innerText().then((s) => s.trim(), () => ''), { timeout: 10_000 }).toBe('Deployed to production.')
  expect(await website.locator('.cm-row').count()).toBe(1)
  // A line opens its chat.
  await website.locator('.cm-main').first().click()
  await expect.poll(() => p.evaluate(() => location.hash)).toContain(f.demo.website.id)
  await p.context().close()
}, 90_000)

// A phone's Inbox is Discord's Notifications page, with no Unreads tab: the stills are a computer's.
for (const theme of ['vocorum', 'dark'] as const)
  for (const size of ['desktop'] as const)
    test.skipIf(!stills)(`stills: Unreads, ${size}, ${theme} theme`, async () => {
      const p = await unreads(size, theme)
      await chats(p).filter({ hasText: '#website' }).locator('.cm-row').first().waitFor()
      await still(p, `inbox-unreads-${size}-${theme}`)
      await p.context().close()
    }, 90_000)
