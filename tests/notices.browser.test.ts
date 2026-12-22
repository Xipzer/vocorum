// One owner for what the app says for a moment (web/src/notices.tsx): a press that failed looks and reads
// as a failure, in a chat, over a page with none, over Settings and over a phone's sheet, and stays while
// he is on it.

import path from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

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
    expect(await seen(bar)).toMatchObject({ role: 'alert', text: REFUSED, failure: true, dismiss: true, whole: true, onTop: true, inFoot: true })
    await still(p, 'chat')
    await bar.getByRole('button', { name: 'Dismiss' }).click()
    expect(await bar.count()).toBe(0)

    await f.go(p, NO_CHAT)
    await p.locator('.composer textarea').waitFor({ state: 'detached' })
    await favourite(p)
    await bar.waitFor()
    expect(await seen(bar)).toMatchObject({ role: 'alert', text: REFUSED, failure: true, dismiss: true, whole: true, onTop: true, inFoot: false })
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
    expect(await seen(bar)).toMatchObject({ role: 'alert', text: REFUSED, dismiss: true, whole: true, onTop: true })
    await still(p, 'phone-list')

    // Over a page of a chat: its header stays in reach.
    await p.evaluate((hash) => { location.hash = hash }, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header .chat-title').tap()
    await p.getByRole('button', { name: 'More options' }).waitFor()
    expect(await seen(bar)).toMatchObject({ role: 'alert', whole: true, onTop: true })
    await still(p, 'phone-page')
    await p.getByRole('button', { name: 'More options' }).tap({ timeout: 2000 })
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
