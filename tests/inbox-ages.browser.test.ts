// Inbox rows say how old they are right after their title, as Discord's Notifications rows: a
// mention after its author, a session that needs him after its title, an unread line after its
// author. FOLD_SHOTS takes the inbox in both themes, desktop and phone.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // A device's first window reads everything there is: what is sent after it is unread.
  for (const size of ['desktop', 'phone'] as const) {
    const first = await f.page(size)
    await f.go(first, '#/overview')
    await first.context().close()
  }
  await f.demo.website.send(`<@${f.owner}> the harbour survey is ready for review.`)
  await f.demo.website.send('A second note in the channel.')
  await f.hub.search.flush()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function inbox(size: 'desktop' | 'phone', theme: 'vocorum' | 'dark' = 'vocorum') {
  const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
  await f.go(p, '#/overview')
  if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.user-panel > .inbox-button').click()
  return p
}
// The gap from the end of a title to the start of its age, in px.
const gap = (title: Locator, age: Locator) => Promise.all([title.boundingBox(), age.boundingBox()]).then(([t, a]) => Math.round(a!.x - (t!.x + t!.width)))

test.skipIf(!behaviour)('a mention, a session that needs him and an unread line each read their age right after their title', async () => {
  const p = await inbox('desktop')
  const mention = p.locator('.mention-row').first()
  await mention.waitFor()
  // The age follows the author, before where it was said.
  // A machine's message is named as the chat names it: by its machine.
  expect(await mention.locator('.ov-title').innerText()).toMatch(/^Workstation\s*\d{2}:\d{2}\s*Home · #website$/)
  expect(await mention.locator('.ov-main > .ov-age').count()).toBe(0)
  const needs = p.locator('.thread-row').first()
  await needs.waitFor()
  expect(await gap(needs.locator('.link-title b'), needs.locator('.title-age'))).toBeLessThanOrEqual(12)
  // Hovered, the mention keeps its age (the dismiss button no longer sits on it).
  await mention.hover()
  expect(await mention.locator('.title-age').isVisible()).toBe(true)
  // Hovered, Jump and × show, as on the Mentions page; at rest they are hidden.
  await p.mouse.move(0, 0)
  expect(await mention.getByRole('button', { name: 'Jump' }).isVisible()).toBe(false)
  await mention.hover()
  expect(await mention.getByRole('button', { name: 'Jump' }).isVisible()).toBe(true)
  expect(await mention.getByRole('button', { name: 'Dismiss' }).isVisible()).toBe(true)
  await p.getByRole('tab', { name: /Unreads/ }).click()
  const line = p.locator('.unread-chat .cm-row').first()
  await line.waitFor()
  expect(await gap(line.locator('.cm-author'), line.locator('.title-age'))).toBeLessThanOrEqual(12)
  expect(await line.locator('.cm-meta').count()).toBe(0)
  // × takes a mention out of the inbox for good; Jump opens it.
  await p.getByRole('tab', { name: /For you/ }).click()
  await mention.hover()
  await mention.getByRole('button', { name: 'Dismiss' }).click()
  await expect.poll(() => p.locator('.mention-row').count()).toBe(0)
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('on touch the inbox mention keeps Jump showing, and Jump opens the message', async () => {
  await f.demo.website.send(`<@${f.owner}> one more for the touch check.`)
  await f.hub.search.flush()
  const p = await inbox('phone')
  const mention = p.locator('.mention-row', { hasText: 'touch check' })
  await mention.waitFor()
  expect(await mention.getByRole('button', { name: 'Jump' }).isVisible()).toBe(true)
  expect(await mention.getByRole('button', { name: 'Dismiss' }).isVisible()).toBe(true)
  await mention.getByRole('button', { name: 'Jump' }).tap()
  await p.locator('.message.highlight', { hasText: 'touch check' }).waitFor()
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('a mention’s right-click menu marks it read, and then unread again, on the Mentions page and in the inbox', async () => {
  await f.demo.website.send(`<@${f.owner}> right-click check.`)
  await f.hub.search.flush()
  const p = await f.page('desktop', { mentionsDensity: 'all' })
  await f.go(p, '#/inbox')
  const row = p.locator('.mentions-page .cm-row', { hasText: 'right-click check' })
  await row.waitFor()
  expect(await row.getAttribute('class')).toContain('unread')
  await row.click({ button: 'right' })
  await p.locator('.sheet').getByText('Mark As Read').click()
  await expect.poll(() => row.getAttribute('class')).not.toContain('unread')
  await row.click({ button: 'right' })
  await p.locator('.sheet').getByText('Mark Unread').click()
  await expect.poll(() => row.getAttribute('class')).toContain('unread')
  await p.locator('.user-panel > .inbox-button').click()
  const popout = p.locator('.mention-row', { hasText: 'right-click check' })
  await popout.click({ button: 'right' })
  expect(await p.locator('.sheet').getByText('Mark As Read').count()).toBe(1)
  await p.keyboard.press('Escape')
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  for (const size of ['desktop', 'phone'] as const)
    test.skipIf(!stills)(`stills: inbox ages, ${size}, ${theme} theme`, async () => {
      const p: Page = await inbox(size, theme)
      await p.locator('.mention-row').first().waitFor()
      await still(p, `inbox-ages-${size}-${theme}`)
      await p.getByRole('tab', { name: /Unreads/ }).click()
      await p.locator('.unread-chat .cm-row').first().waitFor()
      await still(p, `inbox-ages-unreads-${size}-${theme}`)
      await p.context().close()
    }, 90_000)
