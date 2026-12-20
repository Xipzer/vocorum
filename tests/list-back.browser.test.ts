// A message opened from a list (Search, Pins on a chat's page, the Inbox's Bookmarks) closes the list for
// it; Back then brings the list back, on the tab he was on and at the row he picked, as Discord's lists
// do (its Pins: Back lands on the chat's details, Pins tab, the same entry on top). By the app's own Back
// on a phone (the chat's back arrow) and by history's (a browser, an edge swipe), on a phone, an iPad and
// a computer; also when the message was in the chat he was already in.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, home = '', there = '', found = '', pinned = '', saved = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const guild = f.demo.kimaki.guild, parent = f.demo.kimaki.parentId
  const a = await guild.channels.create({ name: 'estuary', parent })
  const b = await guild.channels.create({ name: 'headland', parent })
  for (let i = 0; i < 30; i++) await a.send(`Shingle ${i}`)
  await a.send('Cormorant roost, near side')
  pinned = (await a.send('Tide gauge reading, keep this')).id
  for (let i = 0; i < 30; i++) await b.send(`Bracken ${i}`)
  found = (await b.send('Cormorant roost, far side')).id
  saved = (await b.send('Ferry times for the crossing')).id
  home = a.id
  there = b.id
}, 90_000)
afterAll(async () => { await f?.stop() })

const hash = (p: Page) => p.evaluate(() => location.hash)
const settled = (p: Page) => p.waitForFunction(() => !document.querySelector('.chat-ghost') && document.getAnimations().every((x) => x.playState !== 'running'))
const ipad = { width: 834, height: 1194 }

async function searched(p: Page, at: string) {
  await f.go(p, `#/c/${at}`)
  await p.locator('.chat-history .message').first().waitFor()
  await p.keyboard.press('Control+Shift+F')
  await p.locator('.search-page-field input').fill('Cormorant')
  await p.locator(`[data-result="${found}"]`).waitFor()
}
// Search is back as he left it: the words, the result he picked.
async function searchBack(p: Page) {
  await expect.poll(() => p.locator('.search-page-field input').inputValue().catch(() => null)).toBe('Cormorant')
  await p.locator(`[data-result="${found}"]`).waitFor()
}

for (const how of ['the back arrow', 'history'] as const)
  test.skipIf(!behaviour)(`a phone: Back after a Search result in another chat (${how}) brings Search back`, async () => {
    const p = await f.page('phone')
    try {
      await searched(p, home)
      await p.locator(`[data-result="${found}"]`).tap()
      await expect.poll(() => hash(p)).toBe(`#/c/${there}`)
      await p.locator(`#m-${found}`).waitFor()
      await settled(p)
      if (how === 'history') await p.goBack()
      else await p.locator('.chat-header .menu').first().tap()
      await expect.poll(() => hash(p)).toBe(`#/c/${home}`)
      await searchBack(p)
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('a phone: Back after a Search result in the chat he was in brings Search back', async () => {
  const p = await f.page('phone')
  try {
    await searched(p, there)
    await p.locator(`[data-result="${found}"]`).tap()
    await p.locator('.search-page-field').waitFor({ state: 'detached' })
    await p.locator(`#m-${found}`).waitFor()
    await settled(p)
    await p.locator('.chat-header .menu').first().tap()
    await searchBack(p)
    expect(await hash(p)).toBe(`#/c/${there}`)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('an iPad: Back after a Search result brings the Search sheet back', async () => {
  const p = await f.page(ipad, {}, { touch: true, ios: true })
  try {
    await searched(p, home)
    await p.locator(`[data-result="${found}"]`).tap()
    await expect.poll(() => hash(p)).toBe(`#/c/${there}`)
    await p.locator('.search-page-field').waitFor({ state: 'detached' })
    await p.goBack()
    await expect.poll(() => hash(p)).toBe(`#/c/${home}`)
    await searchBack(p)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a phone: Back after a pinned message opened from the chat\'s page brings the page back on Pins', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${home}`)
    await p.locator('.chat-history .message').first().waitFor()
    await p.evaluate(async ([c, m]) => { await fetch(`/client/channels/${c}/pins/${m}`, { method: 'PUT' }) }, [home, pinned])
    await p.locator(`#m-${pinned}`).waitFor()
    await p.locator('.chat-header .chat-title').first().tap()
    const page = p.locator('.channel-panel')
    await page.getByRole('tab', { name: 'Pins' }).tap()
    await page.getByRole('button', { name: 'Jump to message' }).first().tap()
    await page.waitFor({ state: 'detached' })
    await p.locator(`#m-${pinned}`).waitFor()
    await settled(p)
    await p.locator('.chat-header .menu').first().tap()
    await page.waitFor()
    expect(await page.getByRole('tab', { name: 'Pins' }).getAttribute('aria-selected')).toBe('true')
    await page.locator('.pin', { hasText: 'Tide gauge reading' }).waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer: Back after a bookmark opened from the Inbox brings the Inbox back on Bookmarks', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${home}`)
    await p.evaluate(async ([c, m]) => { await fetch(`/client/bookmarks/${c}/${m}`, { method: 'PUT' }) }, [there, saved])
    await p.keyboard.press('Control+i')
    const inbox = p.locator('.inbox-panel')
    await inbox.getByRole('tab', { name: 'Bookmarks' }).click()
    await inbox.locator('.reminder-row', { hasText: 'Ferry times' }).locator('.reminder-main').click()
    await inbox.waitFor({ state: 'detached' })
    await expect.poll(() => hash(p)).toBe(`#/c/${there}`)
    await p.goBack()
    await expect.poll(() => hash(p)).toBe(`#/c/${home}`)
    await inbox.waitFor()
    expect(await inbox.getByRole('tab', { name: 'Bookmarks' }).getAttribute('aria-selected')).toBe('true')
    await inbox.locator('.reminder-row', { hasText: 'Ferry times' }).waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('an iPad: Back after a bookmark opened from the Inbox brings the Bookmarks page back', async () => {
  const p = await f.page(ipad, {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${home}`)
    await p.evaluate(async ([c, m]) => { await fetch(`/client/bookmarks/${c}/${m}`, { method: 'PUT' }) }, [there, saved])
    await p.keyboard.press('Control+i')
    const inbox = p.locator('.inbox-panel')
    // A tablet's Inbox is one page: Bookmarks opens from its head, as a page of its own.
    await inbox.getByRole('button', { name: 'Bookmarks' }).tap()
    await inbox.locator('.reminder-row', { hasText: 'Ferry times' }).locator('.reminder-main').tap()
    await inbox.waitFor({ state: 'detached' })
    await expect.poll(() => hash(p)).toBe(`#/c/${there}`)
    await p.goBack()
    await expect.poll(() => hash(p)).toBe(`#/c/${home}`)
    await inbox.locator('.reminder-row', { hasText: 'Ferry times' }).waitFor()
    // and Back from it is the Notifications page, as before.
    await p.goBack()
    await inbox.locator('.reminder-row').first().waitFor({ state: 'detached' })
    await inbox.waitFor()
  } finally { await p.context().close() }
}, 60_000)
