// One owner for what the app says for a moment (web/src/notices.tsx): a press that failed looks and reads
// as a failure, in a chat, over a page with none, over Settings and over a phone's sheet, and stays while
// he is on it.

import path from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'
import { allOfIt } from './thread-menu.ts'

const check = test.skipIf(!behaviour)
const REFUSED = 'Your list could not be changed just now.'
let f: Fold

beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

const still = (p: Page, name: string) => process.env['HUB_SCREENSHOTS'] ? p.screenshot({ path: path.join(process.env['HUB_SCREENSHOTS'], `notice-${engine}-${name}.png`), animations: 'disabled' }) : undefined
const refuse = (p: Page) => p.route('**/client/favourites/*', (r) => r.fulfill({ status: 403, json: { error: REFUSED } }))
/** The notice as he meets it: what kind it is, whether it is all on screen and nothing lies over it. */
const seen = (bar: Locator) => bar.evaluate((el) => {
  const r = el.getBoundingClientRect()
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
  return {
    role: el.getAttribute('role'), text: el.querySelector('span')!.textContent, failure: !el.classList.contains('ok'),
    dismiss: Boolean(el.querySelector('[aria-label=Dismiss]')), whole: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, onTop: Boolean(top && el.contains(top)), inFoot: Boolean(el.closest('.chat-foot')), width: Math.round(r.width),
  }
})
const favourite = async (p: Page) => {
  await p.locator('[data-thread-row][data-nav]').first().click({ button: 'right' })
  await allOfIt(p)
  await p.getByRole('menuitem', { name: 'Add to Favorites' }).click()
}

check('a failed press is a failure in the chat, on the Dashboard with no chat, and over Settings', async () => {
  const p = await f.page('desktop')
  try {
    await refuse(p)
    const bar = p.locator('.snackbar')
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.composer textarea').waitFor()
    await favourite(p)
    await bar.waitFor()
    expect(await seen(bar)).toMatchObject({ role: 'alert', text: `Not added to Favorites. ${REFUSED}`, failure: true, dismiss: true, whole: true, onTop: true, inFoot: true })
    await still(p, 'chat')
    await bar.getByRole('button', { name: 'Dismiss' }).click()
    expect(await bar.count()).toBe(0)

    await f.go(p, NO_CHAT)
    await p.locator('.composer textarea').waitFor({ state: 'detached' })
    await favourite(p)
    await bar.waitFor()
    expect(await seen(bar)).toMatchObject({ role: 'alert', text: `Not added to Favorites. ${REFUSED}`, failure: true, dismiss: true, whole: true, onTop: true, inFoot: false })
    expect((await seen(bar)).width).toBeLessThanOrEqual(480)
    await still(p, 'dashboard')

    // Settings opens over it: it is still there to read and to dismiss.
    await p.getByRole('button', { name: 'Open settings' }).first().click()
    await p.locator('.settings-layer').waitFor()
    expect(await seen(bar)).toMatchObject({ role: 'alert', whole: true, onTop: true })
    await still(p, 'settings')
    await bar.getByRole('button', { name: 'Dismiss' }).click()
    expect(await bar.count()).toBe(0)
    expect(await p.locator('.settings-layer').count()).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

check('it waits while he is on it, and goes when he leaves it', async () => {
  const p = await f.page('desktop')
  try {
    await refuse(p)
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.composer textarea').waitFor()
    await favourite(p)
    const bar = p.locator('.snackbar')
    await bar.waitFor()
    await bar.hover()
    await p.waitForTimeout(9000)
    expect(await bar.count(), 'under the pointer').toBe(1)
    await bar.getByRole('button', { name: 'Dismiss' }).focus()
    await p.mouse.move(5, 5)
    await p.waitForTimeout(9000)
    expect(await bar.count(), 'with the focus in it').toBe(1)
    await p.locator('.composer textarea').focus()
    await bar.waitFor({ state: 'detached', timeout: 10_000 })
  } finally { await p.context().close() }
}, 60_000)

check('a phone: a press refused on the thread list says so there', async () => {
  const p = await f.page('phone')
  try {
    await refuse(p)
    await f.go(p, '#/channels')
    await favourite(p)
    const bar = p.locator('.snackbar')
    await bar.waitFor()
    expect(await seen(bar)).toMatchObject({ role: 'alert', text: `Not added to Favorites. ${REFUSED}`, dismiss: true, whole: true, onTop: true })
    await still(p, 'phone-list')

    // Over a page of a chat: on its head bar, and Back stays in reach beside it.
    await p.evaluate((hash) => { location.hash = hash }, `#/c/${f.demo.website.id}`)
    // In the chat he came to it stands in that chat's foot, and leaves its head free.
    await p.locator('.footer .snackbar').waitFor()
    await p.locator('.chat-header .chat-title').tap()
    await p.getByRole('button', { name: 'More options' }).waitFor()
    expect(await seen(bar)).toMatchObject({ role: 'alert', whole: true, onTop: true })
    await still(p, 'phone-page')
    await p.locator('.sheet-layer, .panel, .settings-layer, .app').getByRole('button', { name: /^(Back|Close)/ }).filter({ visible: true }).last().tap({ timeout: 2000 })
    expect(await bar.count(), 'still there, and beside the tap').toBe(1)
  } finally { await p.context().close() }
}, 60_000)

check('a short result covers a failure he can act on only while it is said', async () => {
  const p = await f.page('desktop')
  try {
    const thread = await f.demo.kimaki.threads.create({ name: 'Name to keep' })
    await f.hub.events.flush()
    const gate = Promise.withResolvers<void>()
    await p.route(`**/client/channels/${thread.id}`, async (r) => {
      if (r.request().method() !== 'PATCH') return r.fallback()
      await gate.promise
      await r.fulfill({ status: 403, json: { error: 'You cannot rename this thread.' } })
    })
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.chat-header').getByRole('button', { name: 'More' }).first().click()
    await p.getByRole('menuitem', { name: 'Rename' }).click()
    await p.locator('.chat-titles input.rename').fill('A better name')
    await p.keyboard.press('Enter')
    await p.evaluate((hash) => { location.hash = hash }, `#/c/${f.demo.website.id}`)
    await p.locator('.composer textarea[aria-label*="website"], .composer textarea[placeholder*="website"]').first().waitFor()
    gate.resolve()
    const failure = p.locator('.snackbar', { hasText: 'not renamed' })
    await failure.getByRole('button', { name: 'Open' }).waitFor()

    await p.locator('[data-thread-row][data-nav]').first().click({ button: 'right' })
    await p.getByRole('menuitem', { name: /^Copy link/i }).first().click()
    await p.locator('.copy-notice').waitFor()
    expect(await failure.count()).toBe(0)
    await failure.waitFor({ timeout: 6000 })
    expect(await p.locator('.copy-notice').count()).toBe(0)
    // Put away, it does not come back.
    await failure.getByRole('button', { name: 'Dismiss' }).click()
    await p.waitForTimeout(300)
    expect(await p.locator('.snackbar, .copy-notice').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

// What is done and offers nothing to press hid the newest message for 3 s, over the box.
check('a thing that is done is said at the head, clear of the newest message and of the box', async () => {
  for (const kind of ['desktop', 'phone'] as const) {
    const p = await f.page(kind, {}, { touch: kind === 'phone' })
    const press = (l: Locator) => (kind === 'phone' ? l.tap() : l.click())
    try {
      const thread = await f.demo.kimaki.threads.create({ name: `Done ${kind}` })
      for (let i = 0; i < 30; i++) await thread.send(`Line ${i}`)
      await f.hub.events.flush()
      await f.go(p, `#/c/${thread.id}`)
      const newest = p.locator('.message', { hasText: 'Line 29' })
      await newest.waitFor()
      await newest.click({ button: 'right' })
      const row = p.getByRole('menuitem', { name: 'Create Reminder' })
      const hour = p.getByRole('menuitem', { name: /In 1 hour/ })
      await row.scrollIntoViewIfNeeded()
      // A phone's sheet at half its height, scrolled by the test and not by a finger, first rises to its full one.
      await expect.poll(async () => {
        await p.waitForTimeout(700)
        if (!(await hour.count())) await press(row)
        return hour.count()
      }, { timeout: 8000 }).toBe(1)
      await p.waitForTimeout(700)
      await press(hour)
      const said = p.locator('.copy-notice[role=status]', { hasText: /^Reminder set for (tomorrow )?\d/ })
      await said.waitFor()
      expect(await p.locator('.snackbar').count()).toBe(0)
      const at = async (l: Locator) => (await l.boundingBox())!
      const [pill, last] = [await at(said), await at(newest)]
      expect(pill.y + pill.height, kind).toBeLessThan(last.y)
      // On the head bar: it lay over the first lines under it (R179).
      const head = await at(p.locator('.chat-header').filter({ visible: true }).first())
      expect([pill.y >= head.y - 1, pill.y + pill.height <= head.y + head.height], `${kind} ${JSON.stringify([pill, head])}`).toEqual([true, true])
      expect(pill.x >= 0 && pill.x + pill.width <= p.viewportSize()!.width).toBe(true)
      await still(p, `done-${kind}`)
    } finally { await p.context().close() }
  }
}, 90_000)

/** What the notice lies over of the chat's words, and where the newest message and a line higher up stand. */
const under = (p: Page) => p.evaluate(() => {
  const bar = document.querySelector('.snackbar')?.getBoundingClientRect(), list = document.querySelector('.chat-history')!, view = list.getBoundingClientRect()
  const words = [...document.querySelectorAll<HTMLElement>('.message .markdown')].map((el) => ({ el, r: el.getBoundingClientRect() }))
  const seen = words.filter(({ r }) => r.bottom > view.top && r.top < view.bottom)
  return {
    covered: bar ? seen.filter(({ r }) => Math.min(r.bottom, view.bottom) > bar.top + 1 && r.top < bar.bottom - 1).map(({ el }) => el.textContent) : [],
    last: seen.at(-1)?.el.textContent, middle: Math.round(seen[Math.floor(seen.length / 2)]!.r.top), end: Math.round(list.scrollHeight - list.scrollTop - list.clientHeight),
  }
})
check('a failure over the message box has room of its own: no line of the chat lies under it', async () => {
  for (const kind of ['desktop', 'phone', 'tablet'] as const) {
    const p = await f.page(kind === 'tablet' ? { width: 1032, height: 1376 } : kind, {}, { touch: kind !== 'desktop', ios: kind === 'tablet' })
    try {
      const thread = await f.demo.kimaki.threads.create({ name: `Room ${kind}` })
      for (let i = 0; i < 60; i++) await thread.send(`Line ${i}`)
      await f.hub.events.flush()
      await f.go(p, `#/c/${thread.id}`)
      const newest = p.locator('.message', { hasText: 'Line 59' })
      await newest.waitFor()
      await p.waitForTimeout(400)
      const fail = async () => {
        await p.route('**/client/**', (r) => (r.request().method() === 'GET' ? r.fallback() : r.fulfill({ status: 403, json: { error: 'You cannot pin here.' } })))
        await p.locator('.message').filter({ visible: true }).nth(-4).click({ button: 'right' })
        const row = p.getByRole('menuitem', { name: /^Pin Message/ })
        await row.scrollIntoViewIfNeeded()
        await p.waitForTimeout(500)
        await (kind === 'desktop' ? row.click() : row.tap())
        await p.waitForTimeout(700)
        const sure = p.locator('.sheet-layer, .overlay').locator('button, [role=menuitem]').filter({ hasText: /^(Oh yeah|Pin)/, visible: true })
        if (await sure.count()) await sure.last().click()
        await p.locator('.footer .snackbar').waitFor()
        await p.waitForTimeout(400)
      }
      await fail()
      const now = await under(p)
      expect(now, kind).toMatchObject({ covered: [], last: 'Line 59' })
      expect(now.end, kind).toBeLessThanOrEqual(1)
      await still(p, `room-${kind}`)
      await p.locator('.footer .snackbar').getByRole('button', { name: 'Dismiss' }).click()
      await p.locator('.snackbar').waitFor({ state: 'detached' })
      expect(await under(p)).toMatchObject({ covered: [], last: 'Line 59' })
    } finally { await p.context().close() }
  }
}, 90_000)

for (const reduced of [false, true]) check(`it goes ${reduced ? 'at once with reduced motion' : 'as it came, over some frames'}, and is not his to press meanwhile`, async () => {
  const p = await f.page('desktop')
  try {
    await p.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
    await refuse(p)
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.composer textarea').waitFor()
    type Seen = { opacity: number; pressed: boolean; role: string | null; same: boolean }
    const film = (sel: string) => p.evaluate((sel) => new Promise<Array<Seen>>((done) => {
      const seen: Array<Seen> = [], t0 = performance.now(), colour = getComputedStyle(document.querySelector(sel)!).backgroundColor
      const tick = () => {
        const el = document.querySelector<HTMLElement>(sel)
        if (!el || performance.now() - t0 > 8000) return done(seen)
        if (el.hasAttribute('data-gone')) {
          const r = el.getBoundingClientRect(), top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          seen.push({ opacity: Number(getComputedStyle(el).opacity), pressed: Boolean(top && el.contains(top)), role: el.getAttribute('role'), same: getComputedStyle(el).backgroundColor === colour })
        }
        requestAnimationFrame(tick)
      }
      tick()
    }), sel)
    const goes = (seen: Array<Seen>) => {
      if (reduced) return expect(seen).toEqual([])
      expect(seen.some((x) => x.opacity > 0 && x.opacity < 1), JSON.stringify(seen)).toBe(true)
      expect(seen.some((x) => x.pressed)).toBe(false)
      // Said already: not a second alert beside the next one, and still in its own colour.
      expect(seen.every((x) => x.role === null && x.same)).toBe(true)
    }
    await favourite(p)
    const bar = p.locator('.snackbar')
    await bar.waitFor()
    await p.waitForTimeout(400)
    const inFoot = film('.snackbar')
    await bar.getByRole('button', { name: 'Dismiss' }).click()
    goes(await inFoot)

    await p.locator('[data-thread-row][data-nav]').first().click({ button: 'right' })
    await p.getByRole('menuitem', { name: /^Copy link/i }).first().click()
    await p.locator('.copy-notice').waitFor()
    goes(await film('.copy-notice'))
  } finally { await p.context().close() }
}, 60_000)
