// Inbox rows say how old they are right after their title, as Discord's Notifications rows: a
// mention after its author, a session that needs him after its title, an unread line after its
// author. FOLD_SHOTS takes the inbox in both themes, desktop and phone.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, engine, MODES, ready, startFold, still, stills, type AppMode, type Fold } from './fold-kit.ts'
import { shownText } from './helpers.ts'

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

// Each test of a phone or an iPad runs twice: in a browser's window, and as the iPhone and iPad app, where the
// keyboard lies over the page and the message box carries a transform (what his devices run).
const inBoth = (title: string, body: (app: AppMode, mode: string) => Promise<void>, timeout = 90_000) => { for (const [mode, app] of MODES) test.skipIf(!behaviour)(`${title} (as ${mode})`, () => body(app, mode), timeout) }

const TABLET = { width: 820, height: 1180 }
async function inbox(size: 'desktop' | 'phone' | typeof TABLET, theme: 'vocorum' | 'dark' = 'vocorum', app: AppMode = {}) {
  const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {}, size === TABLET ? { ...app, touch: true } : app)
  await f.go(p, '#/overview')
  if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.user-panel > .inbox-button').click()
  return p
}
// The gap from the end of a title to the start of its age, in px.
const gap = (title: Locator, age: Locator) => Promise.all([title.boundingBox(), age.boundingBox()]).then(([t, a]) => Math.round(a!.x - (t!.x + t!.width)))

test.skipIf(!behaviour)('the Inbox keeps the selected line under Mentions on hover and filters broadcasts without hiding direct mentions', async () => {
  const p = await f.page('desktop')
  try {
    await p.route('**/client/inbox', async route => {
      const response = await route.fetch()
      const { mentions } = await response.json()
      const m = mentions[0]
      await route.fulfill({ json: { mentions: [
        { ...m, message: { ...m.message, content: 'Broadcast', mentions: [], mention_everyone: true } },
        { ...m, message: { ...m.message, id: '123456789012345678', content: `<@${f.owner}> direct`, mention_everyone: true } },
      ] } })
    })
    // Leave the unread #website fixture untouched for the age and dismissal checks.
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.inbox-button').click()
    const panel = p.locator('.inbox-panel')
    const mentions = panel.getByRole('tab', { name: 'Mentions' })
    await mentions.click()
    const bookmarks = panel.getByRole('tab', { name: 'Bookmarks' })
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await bookmarks.hover()
    const line = (tab: Locator, pseudo = '::after') => tab.evaluate((el, part) => {
      const s = getComputedStyle(el, part)
      return [s.content, s.height, Math.round(Math.abs(parseFloat(s.width) - el.getBoundingClientRect().width)), s.transitionDuration, s.transform, s.opacity]
    }, pseudo)
    expect(await line(mentions)).toEqual(['""', '2px', 0, '0s', 'none', '1'])
    expect(await line(bookmarks, '::before')).toEqual(await line(mentions))
    await p.mouse.move(0, 0)
    expect((await line(bookmarks, '::before'))[0]).toBe('none')
    await bookmarks.click()
    expect((await line(bookmarks))[5]).toBe('1')
    await expect.poll(() => line(mentions)).toEqual(['""', '2px', 0, '0.22s', 'none', '0'])
    await mentions.click()
    await panel.getByText('Broadcast').waitFor()
    await panel.getByRole('button', { name: 'Filter mentions' }).click()
    const filters = p.getByRole('menuitemcheckbox')
    await filters.filter({ hasText: 'Include all servers' }).waitFor()
    await filters.filter({ hasText: 'Include @everyone' }).click()
    await panel.getByText('Broadcast').waitFor({ state: 'detached' })
    await panel.getByText(/direct/).first().waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('Inbox has Bookmarks and Reminders, Agents has Scheduled', async () => {
  const p = await inbox('desktop')
  try {
    const tabs = p.getByRole('tablist', { name: 'Inbox' })
    expect(await tabs.getByRole('tab').count()).toBe(5)
    expect(await tabs.getByRole('tab', { name: 'Scheduled' }).count()).toBe(0)
    for (const [name, empty] of [['Bookmarks', 'No bookmarks'], ['Reminders', 'No reminders']] as const) {
      await tabs.getByRole('tab', { name }).click()
      await p.locator('.inbox-panel').getByText(empty).waitFor()
    }
    await p.keyboard.press('Escape')
    const agents = await openDashboardTab(p, 'Scheduled')
    await agents.getByText('Nothing scheduled').waitFor()
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('a mention, a session that needs him and an unread line each read their age right after their title', async () => {
  const p = await inbox('desktop')
  const tabs = p.getByRole('tablist', { name: 'Inbox' })
  await tabs.getByRole('tab', { name: 'For you' }).click()
  const mention = p.locator('.mention-row').first()
  await mention.waitFor()
  // The path is on the card, with the author, BOT tag and time on the message.
  expect(await shownText(mention.locator('.cm-author'))).toBe('Workstation')
  expect(await shownText(mention.locator('.bot-tag'))).toBe('BOT')
  expect(await shownText(mention.locator('.title-age'))).toMatch(/^\d{2}:\d{2}$/)
  expect(await p.locator('.inbox-card .cm-server').first().innerText()).toContain('Home')
  const needs = p.locator('.thread-row').first()
  await needs.waitFor()
  expect(await gap(needs.locator('.link-title b'), needs.locator('.title-age'))).toBeLessThanOrEqual(12)
  // What it asks is on lines of its own (up to two), whole where it fits; channel and machine are under it, not before it.
  expect(await needs.locator('.needs-ask').innerText()).toContain('Which strategy should I use for the migration?')
  expect(await needs.locator('.needs-ask').evaluate((el) => [getComputedStyle(el).webkitLineClamp, el.scrollHeight <= el.clientHeight])).toEqual(['2', true])
  expect(await needs.locator('.result-where').innerText()).not.toContain('strategy')
  expect(await needs.evaluate((row) => { const ask = row.querySelector('.needs-ask')!.getBoundingClientRect(), where = row.querySelector('.result-where')!.getBoundingClientRect(); return ask.bottom <= where.top + 0.5 })).toBe(true)
  // Hovered, the mention keeps its age (the dismiss button no longer sits on it).
  await mention.hover()
  expect(await mention.locator('.title-age').isVisible()).toBe(true)
  // The desktop Inbox keeps Jump available without hovering.
  await p.mouse.move(0, 0)
  expect(await mention.getByRole('button', { name: 'Jump' }).isVisible()).toBe(true)
  await mention.hover()
  expect(await mention.getByRole('button', { name: 'Jump' }).isVisible()).toBe(true)
  expect(await mention.getByRole('button', { name: 'Dismiss' }).isVisible()).toBe(true)
  await p.getByRole('tab', { name: /Unreads/ }).click()
  const line = p.locator('.unread-chat .cm-row').first()
  await line.waitFor()
  expect(await gap(line.locator('.bot-tag'), line.locator('.title-age'))).toBeLessThanOrEqual(12)
  expect(await line.locator('.cm-meta').count()).toBe(0)
  // × takes a mention out of the inbox for good; Jump opens it.
  await p.getByRole('tab', { name: /For you/ }).click()
  await mention.hover()
  await mention.getByRole('button', { name: 'Dismiss' }).click()
  await expect.poll(() => p.locator('.mention-row').count()).toBe(0)
  await p.context().close()
}, 90_000)

// No touch surface has Actions, Jump or Dismiss on a mention's row now: a phone's and an iPad's Inbox is
// Discord's Notifications page (19 Dec; the iPad's in the bell's popover, Navigation's iPad policy). The
// row's time keeps clear of its end, a hold reveals Remove Notification without removing, a tap jumps.
inBoth('on touch the mention keeps its time clear of the row\'s end; a hold reveals Remove Notification, a tap jumps', async (app, mode) => {
  // Each mode has a mention of its own to jump to.
  const said = `touch check as ${mode}`
  await f.demo.website.send(`<@${f.owner}> one more for the ${said}.`)
  await f.hub.search.flush()
  const p = await inbox(TABLET, 'vocorum', app)
  const mention = p.locator('.inbox-panel .notif', { hasText: said })
  await mention.waitFor()
  await p.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)))
  const [row, time] = await Promise.all([mention.boundingBox(), mention.locator('.notif-ago').boundingBox()])
  expect(time!.x + time!.width).toBeLessThanOrEqual(row!.x + row!.width - 12)
  // Drawn on the row: nothing. Its hidden Actions is a keyboard's and VoiceOver's way to the hold's menu (HoldRow).
  expect(await mention.locator('button:not(.hold-row-a11y)').count()).toBe(0)
  const face = mention.locator('.notif-open'), b = (await face.boundingBox())!
  if (engine === 'chromium') {
    const c = await p.context().newCDPSession(p)
    await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + 20 }] })
    await p.waitForTimeout(700)
    await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await c.detach()
  } else await face.dispatchEvent('contextmenu')
  const remove = p.locator('.sheet-layer .sheet-item', { hasText: 'Remove Notification' })
  await remove.waitFor()
  expect(await remove.isVisible()).toBe(true)
  await p.keyboard.press('Escape')
  await remove.waitFor({ state: 'detached' })
  expect(await mention.count()).toBe(1)
  await face.tap()
  await p.locator('.message.highlight', { hasText: said }).waitFor()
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
  await p.getByRole('button', { name: 'Show mention cards' }).click()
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
      // A phone's Inbox is Discord's Notifications page (Notifications.tsx): its rows, and no Unreads tab.
      await p.locator(size === 'phone' ? '.inbox-panel .notif' : '.mention-row').first().waitFor()
      await still(p, `inbox-ages-${size}-${theme}`)
      if (size === 'phone') return void await p.context().close()
      await p.getByRole('tab', { name: /Unreads/ }).click()
      await p.locator('.unread-chat .cm-row').first().waitFor()
      await still(p, `inbox-ages-unreads-${size}-${theme}`)
      await p.context().close()
    }, 90_000)
