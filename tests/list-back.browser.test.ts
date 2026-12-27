// A message opened from a list (Search, Pins on a chat's page, the Inbox's Bookmarks) closes the list for
// it; Back then brings the list back, on the tab he was on and at the row he picked, as Discord's lists
// do (its Pins: Back lands on the chat's details, Pins tab, the same entry on top). By the app's own Back
// on a phone (the chat's back arrow) and by history's (a browser, an edge swipe), on a phone, an iPad and
// a computer; also when the message was in the chat he was already in.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { TAPS_APART } from './helpers.ts'
import { holdRow } from './hold-in-view.ts'

let f: Fold, home = '', there = '', found = '', pinned = '', saved = ''
const many: string[] = []
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const guild = f.demo.kimaki.guild, parent = f.demo.kimaki.parentId
  const a = await guild.channels.create({ name: 'estuary', parent })
  const b = await guild.channels.create({ name: 'headland', parent })
  for (let i = 0; i < 30; i++) await a.send(`Shingle ${i}`)
  await a.send('Cormorant roost, near side')
  pinned = (await a.send('Tide gauge reading, keep this')).id
  for (let i = 0; i < 30; i++) many.push((await b.send(`Bracken ${i}`)).id)
  found = (await b.send('Cormorant roost, far side')).id
  saved = (await b.send('Ferry times for the crossing')).id
  await b.send(`<@${f.owner}> Heron count, please check`)
  await f.hub.events.flush()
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
    // A hold is its menu, and nothing more as the finger leaves. Not on a grey row: those go as the list comes.
    const row = page.locator('.pin:not(.outlines *) .notification-hold').first()
    await row.waitFor()
    await holdRow(row)
    await p.locator('.sheet[role=menu]').waitFor()
    await p.waitForTimeout(300)
    await p.goBack()
    await p.locator('.sheet[role=menu]').waitFor({ state: 'detached' })
    expect(await page.count()).toBe(1)
    // Anywhere on it, as in every other list; not only its arrow.
    await page.locator('.pin-text', { hasText: 'Tide gauge reading' }).tap()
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
    for (const m of many) await p.evaluate(async ([c, m]) => { await fetch(`/client/bookmarks/${c}/${m}`, { method: 'PUT' }) }, [there, m!])
    await p.keyboard.press('Control+i')
    const inbox = p.locator('.inbox-panel')
    await inbox.getByRole('tab', { name: 'Bookmarks' }).click()
    const row = inbox.locator('.reminder-row', { hasText: 'Bracken 4' })
    const y = () => row.evaluate((el) => Math.round(el.getBoundingClientRect().top - el.closest('.panel-body')!.getBoundingClientRect().top))
    await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    const before = await y()
    expect(await row.evaluate((el) => el.closest('.panel-body')!.scrollTop)).toBeGreaterThan(100)
    await row.locator('.reminder-main').click()
    await inbox.waitFor({ state: 'detached' })
    await expect.poll(() => hash(p)).toBe(`#/c/${there}`)
    await p.goBack()
    await expect.poll(() => hash(p)).toBe(`#/c/${home}`)
    await inbox.waitFor()
    expect(await inbox.getByRole('tab', { name: 'Bookmarks' }).getAttribute('aria-selected')).toBe('true')
    // The popout is hidden, without its height, until it is placed: put back before that, the list stood at its top.
    expect(Math.abs((await y()) - before)).toBeLessThanOrEqual(1)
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

// From the list of channels, where a phone's bell is: Back brings the page, and closing it he is on that list again.
for (const how of ['the back arrow', 'history'] as const) for (const other of [true, false])
  test.skipIf(!behaviour)(`a phone: Back after a notification opened from the list, ${other ? 'another chat' : 'the chat beneath'} (${how}), brings the page back over the list`, async () => {
    const p = await f.page('phone', {}, { touch: true, ios: true, motion: true })
    try {
      await f.go(p, `#/c/${other ? home : there}`)
      await p.locator('.chat-history .message').first().waitFor()
      await p.locator('.chat-header .menu').first().tap()
      await p.locator('.sidebar.open').waitFor()
      await settled(p)
      await p.locator('.user-panel .inbox-button').tap()
      const inbox = p.locator('.inbox-panel')
      const row = inbox.locator('.notif', { hasText: 'Heron count' })
      await row.waitFor()
      await settled(p)
      await row.locator('.notif-open').tap()
      await inbox.waitFor({ state: 'detached' })
      await expect.poll(() => hash(p)).toBe(`#/c/${there}`)
      await settled(p)
      if (how === 'history') await p.goBack()
      else await p.locator('.chat-header .menu').first().tap()
      await row.waitFor({ timeout: 4000 })
      await settled(p)
      // (It stands where the chat's Back stood.)
      await p.waitForTimeout(TAPS_APART)
      await inbox.getByRole('button', { name: 'Close panel' }).tap()
      await inbox.waitFor({ state: 'detached' })
      await settled(p)
      expect(await p.locator('.sidebar.open').count()).toBe(1)
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour || engine !== 'chromium')('a phone: a finger going back from a notification finds the page under the chat, given up too', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true, motion: true })
  try {
    await f.go(p, `#/c/${home}`)
    await p.locator('.chat-header .menu').first().tap()
    await settled(p)
    await p.locator('.user-panel .inbox-button').tap()
    await p.locator('.inbox-panel .notif', { hasText: 'Heron count' }).locator('.notif-open').tap()
    await p.locator('.inbox-panel').waitFor({ state: 'detached' })
    await settled(p)
    const cdp = await p.context().newCDPSession(p)
    const finger = async (...way: number[]) => {
      for (const [i, x] of way.entries()) {
        await cdp.send('Input.dispatchTouchEvent', { type: i ? 'touchMove' : 'touchStart', touchPoints: [{ x, y: 400 }] })
        await p.waitForTimeout(16)
      }
      const under = await p.locator('.chat-ghost').count()
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      return under
    }
    const chat = () => p.evaluate(() => { const el = document.querySelector<HTMLElement>('.app > .chat')!; return [el.style.transform, Math.round(el.getBoundingClientRect().left)] })
    expect(await finger(10, 30, 60, 90, 120, 90, 60, 30, 14)).toBe(1)
    await settled(p)
    expect([await p.locator('.inbox-panel').count(), await p.locator('.sidebar.open').count(), ...(await chat())]).toEqual([0, 0, '', 0])
    // What he may see is read again: the page's copy goes, the way back stays.
    f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.kimaki.guildId }, { userId: f.owner })
    await p.waitForTimeout(800)
    expect(await finger(10, 60, 120, 180, 240, 300)).toBe(1)
    await p.locator('.inbox-panel .notif', { hasText: 'Heron count' }).waitFor()
    await settled(p)
    expect([await p.locator('.sidebar.open').count(), ...(await chat())]).toEqual([1, '', 0])
  } finally { await p.context().close() }
}, 60_000)
