// What went wrong outside the text chat is one small red pill (ErrorPill.tsx). Over a dialog's card it stands above that card
// and on a page at its foot; it covers nothing he fills in or presses, moves nothing, and is said to a screen reader where it
// belongs. One at a time; put away it comes back when it has failed again, and while the hub is away that pill is the only one.
import { ChannelType, type ForumChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appKeyboard, behaviour, overlayOn, screenBars, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold, forum: ForumChannel
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  forum = (await f.demo.kimaki.guild.channels.create({ name: 'pill-forum', type: ChannelType.GuildForum })) as ForumChannel
}, 120_000)
afterAll(async () => { await f?.stop() })

const SHOTS = process.env['PILL_SHOTS']
const WHY = 'You can’t do this here: your role on this hub does not allow it, and only its owner can change that in the settings.'
const refuse = (p: Page, route: string, times = Infinity) => p.route(route, (r) => (r.request().method() === 'POST' && times-- > 0 ? r.fulfill({ status: 403, json: { error: WHY } }) : r.fallback()))
const pill = (p: Page) => p.locator('.error-pill:not([data-gone])')
const stands = async (p: Page) => { await pill(p).waitFor(); await pill(p).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished))) }
const card = (p: Page) => p.getByRole('dialog', { name: 'Create Channel' })
async function createChannel(p: Page, phone: boolean) {
  if (phone) await f.go(p, '#/')
  await p.locator('.channel-list .category-name').first().dispatchEvent('contextmenu', { bubbles: true, clientX: 60, clientY: 200 })
  await p.getByText('Create Channel', { exact: true }).first().click()
  await card(p).getByPlaceholder('new-channel').fill('plans')
}

// `keyboard`: the app's own, over the page, with the bars of the device.
const places = [
  { name: 'computer', size: { width: 1280, height: 800 } },
  { name: 'phone', size: { width: 390, height: 844 } },
  { name: 'a phone with little room', size: { width: 375, height: 560 } },
  { name: 'phone, typing', size: { width: 390, height: 844 }, keyboard: 336, bars: { top: 47, bottom: 34 } },
  { name: 'iPad, typing', size: { width: 1180, height: 820 }, keyboard: 420, bars: { top: 24, bottom: 20 } },
]
for (const { name, size, keyboard = 0, bars = { top: 0, bottom: 0 } } of places)
  test.skipIf(!behaviour)(`${name}: over a dialog the pill covers nothing to fill in or press, and the card stays where it was`, async () => {
    const phone = size.width < 700
    const p = await f.page(size, {}, name === 'computer' ? undefined : { touch: true, ios: Boolean(keyboard) })
    try {
      if (keyboard) await screenBars(p, bars)
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await refuse(p, '**/client/guilds/*/channels')
      await createChannel(p, phone)
      await card(p).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
      const field = card(p).getByPlaceholder('new-channel'), ends = size.height - keyboard
      if (keyboard) {
        await overlayOn(p)
        await field.focus()
        await appKeyboard(p, keyboard)
        await expect.poll(async () => { const r = (await card(p).boundingBox())!; return r.y + r.height }).toBeLessThanOrEqual(ends)
        await p.waitForTimeout(500)
      }
      expect((await card(p).getByRole('heading').first().boundingBox())!.y, 'its title is under no bar of the device').toBeGreaterThanOrEqual(bars.top)
      const before = await card(p).boundingBox()
      // A press on an iPhone or an iPad leaves the field its focus.
      await card(p).getByRole('button', { name: 'Create Channel' }).evaluate((el) => (el as HTMLElement).click())
      await stands(p)
      if (SHOTS) await p.screenshot({ path: `${SHOTS}/${name.replace(/\W+/g, '-')}.png` })
      const at = (await pill(p).boundingBox())!, now = (await card(p).boundingBox())!
      expect(now).toEqual(before)
      expect(at.x).toBeGreaterThanOrEqual(0)
      expect(at.x + at.width).toBeLessThanOrEqual(size.width)
      expect(at.y).toBeGreaterThanOrEqual(bars.top)
      expect(at.y + at.height).toBeLessThanOrEqual(ends)
      expect(Math.abs(at.x + at.width / 2 - now.x - now.width / 2)).toBeLessThanOrEqual(1)
      // Read whole, and over nothing to fill in or press; where there is room, over nothing of the card at all.
      expect(await pill(p).locator('span').evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1)).toBe(true)
      expect(await card(p).evaluate((el, r) => {
        const body = el.querySelector('.modal-body')!.getBoundingClientRect()
        return [...el.querySelectorAll('button, input, textarea')].filter((b) => {
          const q = b.getBoundingClientRect(), inside = Boolean(b.closest('.modal-body'))
          const top = inside ? Math.max(q.top, body.top) : q.top, bottom = inside ? Math.min(q.bottom, body.bottom) : q.bottom
          return bottom > top && q.width && top < r.y + r.height && bottom > r.y && q.left < r.x + r.width && q.right > r.x
        }).map((b) => b.getAttribute('aria-label') ?? b.textContent ?? b.localName)
      }, at)).toEqual([])
      if (now.y - bars.top > at.height + 24) expect(at.y + at.height).toBeLessThanOrEqual(now.y)
      if (keyboard) {
        const typed = (await field.boundingBox())!
        expect(typed.y).toBeGreaterThanOrEqual(at.y + at.height)
        expect(typed.y + typed.height).toBeLessThanOrEqual(ends)
      }
      // Heard inside its dialog, and only once.
      expect(await card(p).getByRole('alert').allInnerTexts()).toEqual([expect.stringContaining(WHY)])
      expect(await p.getByRole('alert').count()).toBe(1)
      // A tap puts it away, and the dialog under it stays.
      await pill(p).click()
      await pill(p).waitFor({ state: 'detached' })
      expect(await card(p).isVisible()).toBe(true)
    } finally { await p.context().close() }
  }, 90_000)

test.skipIf(!behaviour)('on a page it stands at the foot and nothing moves; one at a time; put away, it comes back when it has failed again', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${forum.id}`)
    await refuse(p, '**/client/channels/*/threads', 2)
    await p.getByRole('button', { name: /New post/i }).first().click()
    await p.locator('.forum-new .forum-new-title').fill('A post')
    await p.locator('.forum-new textarea').fill('Its words')
    const form = p.locator('.forum-new'), post = form.getByRole('button', { name: 'Post', exact: true })
    const before = await form.boundingBox()
    await post.click()
    await stands(p)
    expect(await form.boundingBox()).toEqual(before)
    const at = (await pill(p).boundingBox())!
    expect(at.y).toBeGreaterThan(before!.y + before!.height)
    expect(at.y + at.height).toBeLessThanOrEqual(p.viewportSize()!.height - 8)
    await pill(p).click()
    await pill(p).waitFor({ state: 'detached' })
    await post.click()
    await stands(p)
    expect(await pill(p).count()).toBe(1)
    // Done, it is gone with what it was about.
    await post.click()
    await form.waitFor({ state: 'detached' })
    await pill(p).waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('while the app says that the hub is away, that pill is the only one', async () => {
  const p = await f.page('desktop'), hub = await hubGap(f, p, false, { refuse: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await refuse(p, '**/client/guilds/*/channels')
    await createChannel(p, false)
    await card(p).getByRole('button', { name: 'Create Channel' }).click()
    await stands(p)
    await hub.away()
    await p.locator('.offline-notice').waitFor({ timeout: 40_000 })
    await pill(p).waitFor({ state: 'detached' })
    await hub.back()
    await p.locator('.offline-notice').waitFor({ state: 'detached', timeout: 40_000 })
  } finally { await p.context().close() }
}, 120_000)
