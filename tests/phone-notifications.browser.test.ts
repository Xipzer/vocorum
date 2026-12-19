// A phone's Inbox is Discord's iPhone Notifications page (his shots, 19 Dec, ref/notifications-1219):
// "Notifications" with Bookmarks, Reminders and More in its head and no tabs; Recent Activity, each
// row a round 48 avatar, one sentence with the verb bold, how long ago at its end, and what was said
// as a quote clamped to ten lines; no buttons on a row (ours had Jump, > and X there: chopped). A tap
// opens the message; a hold opens a sheet with Remove Notification first; More has Discord's sheet.
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const long = Array.from({ length: 16 }, (_, i) => `the deploy check ${i + 1} **passed**`).join('\n')
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.demo.website.send(`<@${f.owner}> the release notes are ready\n${long}`)
  await f.demo.kimaki.send(`<@${f.owner}> can you look at the footer?`)
  await f.hub.events.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const settle = (p: Page) => p.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished))).then(() => p.waitForTimeout(200))
async function open(width: number) {
  const p = await f.page({ width, height: width === 430 ? 932 : 844 }, { theme: 'dark' }, { ios: true, touch: true })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.user-panel .inbox-button').tap()
  const page = p.locator('.inbox-panel')
  // Core's rows (for the before shot) or the notification rows.
  await page.locator('.notif, .mention-row').first().waitFor()
  await settle(p)
  return { p, page }
}

for (const width of [390, 430])
  test.skipIf(!behaviour)(`a phone at ${width}: the Inbox is Discord's Notifications page`, async () => {
    const { p, page } = await open(width)
    try {
      if (process.env['SHOTS_TO']) {
        fs.mkdirSync(process.env['SHOTS_TO'], { recursive: true })
        await p.screenshot({ path: `${process.env['SHOTS_TO']}/${process.env['STAGE'] ?? 'after'}-${width}-${engine}.png` })
      }
      // Its head: the name, then Bookmarks, Reminders and More; no tabs.
      expect(await page.locator('.panel-head .panel-title').innerText()).toBe('Notifications')
      expect(await page.locator('.panel-head').getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')).filter((l) => l !== 'Close panel'))).toEqual(['Bookmarks', 'Reminders', 'More'])
      expect(await page.getByRole('tablist').count()).toBe(0)
      expect(await page.locator('.notif-section').innerText()).toBe('Recent Activity')
      // A mention's row: avatar, sentence, age, quote; nothing to press on it.
      const row = page.locator('.notif', { hasText: 'the release notes are ready' })
      const g = await row.evaluate((el) => {
        const box = el.getBoundingClientRect(), avatar = el.querySelector('.notif-avatar')!.getBoundingClientRect()
        const quote = el.querySelector<HTMLElement>('.notif-quote')!, q = quote.getBoundingClientRect()
        return {
          avatar: [Math.round(avatar.left - box.left), Math.round(avatar.width), Math.round(avatar.height), getComputedStyle(el.querySelector('.notif-avatar .avatar')!).borderRadius !== '0px'],
          verb: el.querySelector('.notif-line b')?.textContent,
          sentence: /mentioned you in .+ - #website:$/.test(el.querySelector('.notif-line')!.textContent!.trim()),
          ago: /^(now|\d+[mhd])$/.test(el.querySelector('.notif-ago')!.textContent!),
          agoRight: Math.round(box.right - el.querySelector('.notif-ago')!.getBoundingClientRect().right),
          buttons: el.querySelectorAll('button:not(.hold-row-a11y)').length,
          lines: Math.round(q.height / parseFloat(getComputedStyle(quote.querySelector('.markdown') ?? quote).lineHeight)),
          clamped: quote.scrollHeight > quote.clientHeight,
          rendered: quote.querySelector('strong') !== null && !quote.textContent!.includes('**'),
        }
      })
      expect(g).toEqual({ avatar: [24, 48, 48, true], verb: 'mentioned you in', sentence: true, ago: true, agoRight: 17, buttons: 0, lines: 10, clamped: true, rendered: true })
      // A hold: its sheet, Remove Notification first when the hub can remove it.
      const face = row.locator('.notif-open')
      const b = (await face.boundingBox())!
      if (engine === 'chromium') {
        const cdp = await p.context().newCDPSession(p)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 120, y: b.y + 20 }] })
        await p.waitForTimeout(700)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      } else await face.dispatchEvent('contextmenu')
      const items = p.locator('.sheet-layer .sheet-item')
      await items.first().waitFor()
      const labels = await items.allInnerTexts()
      expect(['Remove Notification', 'Mark As Read', 'Mark Unread']).toContain(labels[0]!.trim())
      await p.keyboard.press('Escape')
      await items.first().waitFor({ state: 'detached' })
      // More: Discord's sheet.
      await page.getByRole('button', { name: 'More' }).tap()
      await items.first().waitFor()
      const more = (await items.allInnerTexts()).map((t) => t.split('\n')[0]!.trim())
      expect(more.filter((t) => t !== 'Mark All as Read')).toEqual(['Show Role Mentions', 'Show Indirect Mentions', 'Bookmarks', 'Reminders', 'Scheduled Messages', 'Notification Settings'])
      await p.keyboard.press('Escape')
      await items.first().waitFor({ state: 'detached' })
      // A tap opens the message.
      await face.tap()
      await expect.poll(() => p.url()).toContain(f.demo.website.id)
      await expect.poll(() => page.count()).toBe(0)
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('a computer keeps its Inbox: its tabs and cards', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.inbox-button').first().click()
    const page = p.locator('.inbox-panel')
    await page.getByRole('tablist').waitFor()
    expect(await page.locator('.panel-title').first().innerText()).toMatch(/^Inbox/)
    expect(await page.locator('.notif').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

// An iPad's is the same page in its popover from the bell (Navigation's iPad policy, 19 Dec): no X
// on touch, a tap outside closes it and focus goes back to the bell; Bookmarks and Reminders push
// inside it, with the back arrow at the start of their head.
for (const [width, height] of [[820, 1180], [1180, 820]] as const)
  test.skipIf(!behaviour)(`an iPad at ${width}x${height}: Notifications in the bell's popover`, async () => {
    const p = await f.page({ width, height }, { theme: 'dark' }, { ios: true, touch: true })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      const bell = p.locator('.user-panel .inbox-button').first()
      await bell.tap()
      const page = p.locator('.inbox-panel')
      await page.locator('.notif').first().waitFor()
      await settle(p)
      if (process.env['SHOTS_TO']) await p.screenshot({ path: `${process.env['SHOTS_TO']}/${process.env['STAGE'] ?? 'after'}-ipad-${width}-${engine}.png` })
      // The bell's popover: hung above the bell at the start of the window, not a page or a column.
      const box = (await page.boundingBox())!, bellBox = (await bell.boundingBox())!
      expect([box.x < bellBox.x, box.x + box.width > bellBox.x + bellBox.width, box.y + box.height <= bellBox.y, box.width < width - 200, box.height < height - 40]).toEqual([true, true, true, true, true])
      expect(await page.evaluate((el) => el.classList.contains('popout'))).toBe(true)
      expect(await page.locator('.panel-head .panel-title').innerText()).toBe('Notifications')
      expect(await page.locator('.panel-head').getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))).toEqual(['Bookmarks', 'Reminders', 'More'])
      expect(await page.getByRole('tablist').count()).toBe(0)
      expect(await page.locator('.notif', { hasText: 'the release notes are ready' }).locator('button:not(.hold-row-a11y)').count()).toBe(0)
      // Bookmarks pushes inside the popover; its back arrow comes back to Notifications.
      await page.getByRole('button', { name: 'Bookmarks' }).tap()
      await expect.poll(() => page.locator('.panel-head .panel-title').innerText()).toBe('Bookmarks')
      expect(Math.round((await page.boundingBox())!.x)).toBe(Math.round(box.x))
      await page.locator('.panel-head .panel-back').tap()
      await expect.poll(() => page.locator('.panel-head .panel-title').innerText()).toBe('Notifications')
      // A tap outside closes it. (Focus back to the bell after that tap is Navigation's shared focus
      // return, in their iPad policy patch; Escape from a keyboard gives it back here already.)
      await p.mouse.click(width - 40, height / 2)
      await expect.poll(() => page.count()).toBe(0)
      await bell.tap()
      await page.locator('.notif').first().waitFor()
      await p.keyboard.press('Escape')
      await expect.poll(() => page.count()).toBe(0)
      expect(await bell.evaluate((el) => el === document.activeElement)).toBe(true)
    } finally { await p.context().close() }
  }, 60_000)
