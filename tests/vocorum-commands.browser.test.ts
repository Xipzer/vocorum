// Vocorum's own slash commands: listed under "Vocorum" above the bot's, each opening a small card
// over the message box (theme, status, pins, inbox, settings) or doing its one thing (search opens
// Search here, mark-read reads the chat). A command with nothing to act on (services, with no
// services) is left out. FOLD_SHOTS takes the list and two cards in both themes, desktop and phone.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const pinned = await f.demo.website.send('Release checklist: tag, build, smoke test, announce.')
  await pinned.pin()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function chat(size: 'desktop' | 'phone' = 'desktop', theme: 'vocorum' | 'og' = 'vocorum') {
  const p = await f.page(size, theme === 'og' ? { theme: 'og' } : {})
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.composer textarea').first().waitFor()
  return p
}
const box = (p: Page) => p.locator('.composer textarea').first()
const list = (p: Page) => p.getByRole('listbox', { name: 'Commands' })
const names = (p: Page) => list(p).locator('.slash-item.vocorum .slash-name').allTextContents()

test.skipIf(!behaviour)('the list: Vocorum commands under their own heading, above the bot', async () => {
  const p = await chat()
  await box(p).fill('/')
  await list(p).getByRole('option').first().waitFor()
  expect(await names(p)).toEqual(['/theme', '/status', '/pins', '/inbox', '/settings', '/search', '/add-device', '/mark-read'])
  expect(await list(p).locator('.slash-item').first().getAttribute('class')).toContain('vocorum')
  // One heading level: each group's name, no "Commands" over them, and no app name on its rows.
  expect(await list(p).locator('.commands-head').allInnerTexts()).toEqual(['Vocorum', 'Workstation'])
  expect(await list(p).locator('.command-app').count()).toBe(0)
  // One group only (the bot's, here): the list's heading and each row's app, as before.
  await box(p).fill('/abo')
  await list(p).getByRole('option').first().waitFor()
  expect(await list(p).locator('.commands-head').allInnerTexts()).toEqual(['Commands matching /abo'])
  expect(await list(p).locator('.command-app').count()).toBeGreaterThan(0)
  // No services on this hub: /services has nothing to show and is not offered.
  await box(p).fill('/serv')
  await expect.poll(() => list(p).count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('/theme switches the theme and the accent at once; Escape closes the card', async () => {
  const p = await chat()
  await box(p).fill('/the')
  await list(p).getByRole('option', { name: /\/theme/, selected: true }).waitFor()
  await box(p).press('Enter')
  const card = p.locator('.vcard')
  await card.getByRole('radio', { name: 'OG' }).click()
  expect(await p.evaluate(() => [document.documentElement.dataset['theme'], localStorage.getItem('theme')])).toEqual(['og', 'og'])
  await card.getByRole('radio', { name: 'Vocorum' }).click()
  await card.getByRole('radio', { name: 'Hyper pink' }).click()
  expect(await p.evaluate(() => [document.documentElement.dataset['theme'] ?? null, document.documentElement.dataset['accent'], localStorage.getItem('accent')])).toEqual([null, 'pink', 'pink'])
  await card.getByRole('radio', { name: 'Cyber cyan' }).click()
  await p.keyboard.press('Escape')
  await expect.poll(() => card.count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('/status sets his status; /pins lists this chat’s pins and jumps to one', async () => {
  const p = await chat()
  await box(p).fill('/status')
  await box(p).press('Enter')
  await p.locator('.vcard').getByRole('radio', { name: 'Idle' }).click()
  // The card shows the hub's answer: his status as the hub now has it.
  await expect.poll(() => p.locator('.vcard').getByRole('radio', { name: 'Idle' }).getAttribute('aria-checked')).toBe('true')
  await p.locator('.vcard').getByRole('radio', { name: 'Online' }).click()
  await p.locator('.vcard').getByRole('button', { name: 'Close' }).click()
  await box(p).fill('/pins')
  await box(p).press('Enter')
  const pin = p.locator('.vcard .vcard-row', { hasText: 'Release checklist' })
  await pin.click()
  await p.locator('.message.highlight', { hasText: 'Release checklist' }).waitFor()
  expect(await p.locator('.vcard').count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('/search opens Search here; /settings opens the page picked; /mark-read reads the chat', async () => {
  const p = await chat()
  await box(p).fill('/search')
  await box(p).press('Enter')
  await p.getByRole('textbox', { name: 'Search messages' }).waitFor()
  await p.keyboard.press('Escape')
  // Words after a Vocorum command go to it, and nothing is sent.
  const sent = p.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`/channels/${f.demo.website.id}/messages`), { timeout: 1500 }).then(() => true, () => false)
  await box(p).fill('/theme og')
  await box(p).press('Enter')
  await p.locator('.vcard', { hasText: '/theme' }).waitFor()
  expect(await sent).toBe(false)
  expect(await box(p).inputValue()).toBe('')
  expect(await p.evaluate(() => document.documentElement.dataset['theme'])).toBe('og')
  await p.locator('.vcard').getByRole('radio', { name: 'Vocorum' }).click()
  await p.locator('.vcard').getByRole('button', { name: 'Close' }).click()
  await p.keyboard.press('Escape')
  await box(p).fill('/settings')
  await box(p).press('Enter')
  await p.locator('.vcard').getByRole('button', { name: 'Appearance' }).click()
  await p.getByRole('heading', { name: 'Appearance' }).first().waitFor()
  await p.keyboard.press('Escape')
  await f.demo.website.send('Something new.')
  await box(p).fill('/mark-read')
  await box(p).press('Enter')
  await p.getByText('Marked as read').waitFor()
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'og'] as const)
  for (const size of ['desktop', 'phone'] as const)
    test.skipIf(!stills)(`stills: the list and two cards, ${size}, ${theme} theme`, async () => {
      const p = await chat(size, theme)
      await box(p).fill('/')
      await list(p).getByRole('option').first().waitFor()
      await still(p, `slash-list-${size}-${theme}`)
      await box(p).fill('/theme')
      await box(p).press('Enter')
      await p.locator('.vcard').waitFor()
      await still(p, `slash-theme-${size}-${theme}`)
      await p.locator('.vcard').getByRole('button', { name: 'Close' }).click()
      await box(p).fill('/pins')
      await box(p).press('Enter')
      await p.locator('.vcard .vcard-row').first().waitFor()
      await still(p, `slash-pins-${size}-${theme}`)
      await p.context().close()
    }, 90_000)
