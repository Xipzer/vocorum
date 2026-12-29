// A person's card on a computer ends in Discord's "Message @name" field,
// not a Message button: what he types there is sent to them in a direct message, which
// opens. Copy User ID stays neutral; a phone keeps its Message button. Both themes. (PROF-001)

import { afterAll, beforeAll, expect, test } from 'vitest'
import { backToList, ready, startFold, type Fold } from './fold-kit.ts'
import { wholeState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const person = { id: '302', username: 'Sample' }
const withPerson = async (p: import('playwright-core').Page) => {
  await p.route('**/client/state', async r => {
    const response = await wholeState(r)
    const state = await response.json()
    if (state.members?.[f.demo.kimaki.guildId]) {
      state.users.push(person)
      state.members[f.demo.kimaki.guildId].push({ user_id: person.id, roles: [] })
    }
    await r.fulfill({ response, json: state })
  })
}

for (const theme of ['vocorum', 'dark'])
  test.skipIf(!ready)(`${theme}: a computer's card sends from its message field and opens the conversation`, async () => {
    const developer = theme === 'dark'
    const p = await f.page({ width: 1600, height: 1000 }, { theme, 'developer-mode': developer ? '1' : '0' })
    try {
      await withPerson(p)
      const posted: Array<{ url: string; body: string }> = []
      await p.route('**/client/dms', r => r.request().method() === 'POST' ? r.fulfill({ json: { id: '303', type: 1, recipients: [person] } }) : r.continue())
      await p.route('**/channels/303/**', r => { if (r.request().method() === 'POST') posted.push({ url: r.request().url(), body: r.request().postData() ?? '' }); return r.fulfill({ json: [] }) })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.getByRole('button', { name: 'Members', exact: true }).click()
      await p.locator('.member', { hasText: 'Sample' }).first().click()
      const card = p.locator('.sheet.profile-sheet')
      await card.waitFor()
      expect(await card.getByRole('button', { name: 'Message', exact: true }).count()).toBe(0)
      const field = card.getByRole('textbox', { name: 'Message @Sample' })
      const box = (await field.boundingBox())!
      const foot = (await card.boundingBox())!
      expect(Math.round(box.height)).toBe(46)
      expect(Math.round(foot.y + foot.height - (box.y + box.height))).toBe(16)
      const copy = card.getByRole('button', { name: /Copy User ID/i })
      expect(await copy.count()).toBe(developer ? 1 : 0)
      if (developer) expect(await copy.evaluate(el => el.classList.contains('success'))).toBe(false)
      await field.fill('hello from the card')
      // Closed before it went, it is there when the card opens again.
      await p.keyboard.press('Escape')
      await card.waitFor({ state: 'detached' })
      await p.locator('.member', { hasText: 'Sample' }).first().click()
      expect(await field.inputValue()).toBe('hello from the card')
      await field.press('Enter')
      await expect.poll(() => p.evaluate(() => location.hash)).toBe('#/c/303')
      await expect.poll(() => posted.some(r => r.body.includes('hello from the card'))).toBe(true)
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!ready)('a failed DM open or outbox write leaves the profile message available to retry', async () => {
  const p = await f.page('desktop')
  try {
    await withPerson(p)
    let opens = 0
    let posts = 0
    await p.route('**/client/dms', r => {
      if (r.request().method() !== 'POST') return r.continue()
      return ++opens === 1 ? r.fulfill({ status: 403, json: { message: 'Unavailable' } })
        : r.fulfill({ json: { id: '303', type: 1, recipients: [person] } })
    })
    await p.route('**/channels/303/**', r => {
      if (r.request().method() === 'POST') posts++
      return r.fulfill({ json: [] })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Members', exact: true }).click()
    await p.locator('.member', { hasText: 'Sample' }).first().click()
    const field = p.getByRole('textbox', { name: 'Message @Sample' })
    await field.fill('Keep this message')
    await field.press('Enter')
    const error = p.locator('.profile-message [role=alert]')
    await expect.poll(() => error.count()).toBe(1)
    expect(await p.getByText('Could not open the conversation. Try again.', { exact: true }).count()).toBe(1)
    expect(await field.inputValue()).toBe('Keep this message')
    await p.evaluate(() => {
      const original = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (value.includes('Keep this message')) {
          Storage.prototype.setItem = original
          throw new DOMException('Full', 'QuotaExceededError')
        }
        original.call(this, key, value)
      }
    })
    await field.press('Enter')
    await expect.poll(() => error.allTextContents()).toEqual([expect.stringContaining('Free some space')])
    expect(await field.inputValue()).toBe('Keep this message')
    expect(posts).toBe(0)
    await field.press('Enter')
    await expect.poll(() => p.evaluate(() => location.hash)).toBe('#/c/303')
    expect(opens).toBe(2)
    await expect.poll(() => posts).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('Escape cancels a pending profile send even if Enter repeats', async () => {
  const p = await f.page('desktop')
  const wait = Promise.withResolvers<void>()
  try {
    await withPerson(p)
    let posts = 0
    await p.route('**/client/dms', async r => {
      if (r.request().method() !== 'POST') return r.continue()
      await wait.promise
      await r.fulfill({ json: { id: '303', type: 1, recipients: [person] } })
    })
    await p.route('**/channels/303/**', r => {
      if (r.request().method() === 'POST') posts++
      return r.fulfill({ json: [] })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Members', exact: true }).click()
    await p.locator('.member', { hasText: 'Sample' }).first().click()
    const field = p.getByRole('textbox', { name: 'Message @Sample' })
    await field.fill('Cancel this message')
    const pending = p.waitForRequest('**/client/dms')
    await field.press('Enter')
    await pending
    await field.press('Enter')
    await p.keyboard.press('Escape')
    await field.waitFor({ state: 'detached' })
    const completed = p.waitForResponse('**/client/dms')
    wait.resolve()
    await (await completed).finished()
    await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(await p.evaluate(() => location.hash)).toBe(`#/c/${f.demo.kimaki.id}`)
    expect(posts).toBe(0)
  } finally { wait.resolve(); await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a phone keeps the Message button', async () => {
  const p = await f.page('phone', {}, { touch: true })
  try {
    await withPerson(p)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .chat-title').tap()
    await p.locator('.member', { hasText: 'Sample' }).first().tap()
    const card = p.locator('.sheet.profile-sheet')
    await card.waitFor()
    expect(await card.getByRole('button', { name: 'Message', exact: true }).count()).toBe(1)
    expect(await card.locator('.profile-message').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

for (const source of ['New Message', 'profile'] as const)
  test.skipIf(!ready)(`${source}: a refused conversation is visible after the menu closes and can be retried`, async () => {
    const p = await f.page('phone', {}, { ios: true })
    try {
      await withPerson(p)
      let attempts = 0
      await p.route('**/client/dms', r => {
        if (r.request().method() !== 'POST') return r.continue()
        return ++attempts === 1 ? r.fulfill({ status: 503, json: { message: 'Unavailable' } })
          : r.fulfill({ json: { id: '303', type: 1, recipients: [person] } })
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (source === 'New Message') {
        await backToList(p)
        await p.locator('.rail-item[aria-label="Direct Messages"]').first().tap()
      }
      const choose = async () => {
        if (source === 'New Message') {
          await p.getByRole('button', { name: source, exact: true }).first().tap()
          await p.locator('.sheet-item', { hasText: 'Sample' }).first().tap()
        } else {
          if (!await p.locator('.member', { hasText: 'Sample' }).first().isVisible()) await p.locator('.chat-header .chat-title').tap()
          await p.locator('.member', { hasText: 'Sample' }).first().tap()
          await p.locator('.profile-sheet').getByRole('button', { name: 'Message', exact: true }).tap()
        }
      }
      await choose()
      const alert = p.getByRole('alert').filter({ hasText: 'Could not open the conversation. Try again.' })
      await expect.poll(() => attempts).toBe(1)
      await expect.poll(() => alert.isVisible(), { timeout: 2000 }).toBe(true)
      await choose()
      await expect.poll(() => p.evaluate(() => location.hash)).toBe('#/c/303')
      expect(attempts).toBe(2)
      expect(await alert.count()).toBe(0)
    } finally { await p.context().close() }
  }, 45_000)

test.skipIf(!ready)('a late New message refusal stays out of the next channel', async () => {
  const p = await f.page('desktop')
  const release = Promise.withResolvers<void>()
  try {
    await withPerson(p)
    await p.route('**/client/dms', async r => {
      if (r.request().method() !== 'POST') return r.continue()
      await release.promise
      await r.fulfill({ status: 503, json: { message: 'Unavailable' } })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.rail-item[aria-label="Direct Messages"]').first().click()
    await p.getByRole('button', { name: 'New Message', exact: true }).first().click()
    const pending = p.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/client/dms'))
    await p.locator('.sheet-item', { hasText: 'Sample' }).first().click()
    await pending
    await p.evaluate(id => { location.hash = `#/c/${id}` }, f.demo.website.id)
    const draft = p.locator('.app > .chat .composer textarea').first()
    await draft.fill('Keep this here')
    const done = p.waitForResponse(r => r.url().endsWith('/client/dms') && r.status() === 503)
    release.resolve()
    await (await done).finished()
    await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(await p.getByText('Could not open the conversation. Try again.').count()).toBe(0)
    expect(await draft.inputValue()).toBe('Keep this here')
  } finally { release.resolve(); await p.context().close() }
}, 45_000)
