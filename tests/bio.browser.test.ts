// His Bio (R167): written in Settings with what is left of its 190 characters in the corner, read on his profile above
// Member since, its links to press and nothing else read as markup, and by others in the small card and the phone's.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

const BIO = 'I look after the **harbour** page.\n\nhttps://example.com/harbour, and boats.\n<b>[not a link](https://example.org)</b> javascript:alert(1)'
let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

const me = () => f.hub.options.config.ownerUserId
const words = (bio: string | null) => f.hub.store.setProfile(me(), { bio })
const profile = async (p: Page) => {
  if (await p.evaluate(() => innerWidth < 768)) await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.user-panel-me').tap()
  await p.locator('.self-sheet .tab-pages').waitFor()
}
const bio = (p: Page, card: string) => p.locator(`${card} .profile-bio`).evaluate((el) => ({ text: el.textContent, links: [...el.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.target, a.rel]), other: el.querySelectorAll('b, strong, script').length,
  lines: getComputedStyle(el).whiteSpace, wide: el.scrollWidth > el.clientWidth }))
const READ = { text: BIO, links: [['https://example.com/harbour', '_blank', 'noreferrer noopener'], ['https://example.org', '_blank', 'noreferrer noopener']], other: 0, lines: 'pre-wrap', wide: false }

for (const [name, width, height] of [['an iPhone', 440, 956], ['an iPad', 1376, 1032]] as const) {
  test.skipIf(!ready)(`${name}: he writes it from his empty profile, and it is on it, above Member since`, async () => {
    await words(null)
    const p = await f.page({ width, height }, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await profile(p)
      expect(await p.locator('.self-sheet .profile-bio').count()).toBe(0)
      await p.locator('.self-sheet .profile-write').tap()
      const field = p.getByRole('textbox', { name: 'Bio' })
      await field.waitFor()
      // To write in it is what he pressed: it has the cursor.
      await expect.poll(() => field.evaluate((el) => el === document.activeElement)).toBe(true)
      const left = () => p.locator('.settings-left').innerText()
      expect(await left()).toBe('190')
      await field.fill(BIO)
      expect(await left()).toBe(String(190 - BIO.length))
      await p.locator('.settings-field', { has: field }).getByRole('button', { name: 'Save' }).tap()
      await expect.poll(async () => (await f.hub.store.profiles())[me()]?.bio).toBe(BIO)
      // More than it holds is not taken.
      expect(await field.getAttribute('maxlength')).toBe('190')
      await p.reload()
      await profile(p)
      expect(await bio(p, '.self-sheet')).toEqual(READ)
      expect(await p.locator('.self-sheet .profile-heading').allInnerTexts()).toEqual(['Bio', 'Member Since'])
      expect(await p.locator('.self-sheet .profile-write').count()).toBe(0)
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!ready)(`${name}: what left his profile is in Settings, at hand`, async () => {
    const p = await f.page({ width, height }, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await profile(p)
      await p.locator('.profile-dock button').tap()
      const layer = p.locator('.settings-layer')
      for (const name of ['Devices', 'Appearance']) await layer.getByText(name, { exact: true }).first().waitFor()
      const row = (name: string) => layer.locator('button, a').filter({ hasText: new RegExp(`^${name}`) }).first()
      await row('Devices').tap()
      await layer.getByRole('button', { name: width < 768 ? 'Add a device' : 'Make a code' }).waitFor()
      if (width < 768) await p.goBack()
      await row('Appearance').tap()
      await layer.getByRole('radiogroup', { name: 'Accent colour' }).waitFor()
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!ready)("a computer: it is in the small card, long ones scroll in it; someone without one shows nothing of it", async () => {
  await words(Array.from({ length: 60 }, (_, i) => i % 10).join('\n'))
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const members = () => p.getByRole('button', { name: 'Members', exact: true }).click()
    await members()
    const rows = p.locator('.members-panel .member'), card = p.locator('.sheet.profile-sheet')
    await rows.filter({ hasText: 'owner' }).first().click()
    await card.locator('.profile-bio').waitFor()
    expect(await card.locator('.profile-bio').evaluate((el) => [el.clientHeight, el.scrollHeight > 1000])).toEqual([144, true])
    await words(BIO)
    // The list is there again by itself.
    await p.reload()
    await rows.filter({ hasText: 'owner' }).first().click()
    expect(await bio(p, '.profile-sheet')).toEqual({ ...READ, wide: false })
    await p.keyboard.press('Escape')
    await rows.filter({ has: p.locator('.bot-tag') }).first().click()
    await card.locator('.profile-name').waitFor()
    expect(await card.locator('.profile-bio').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a hub from before it: no field and no line for it', async () => {
  const p = await f.page('phone', { theme: 'dark' }, { ios: true })
  try {
    await p.route('**/client/state*', async (r) => {
      // Asked whole: an older hub knows no other way.
      const { 'x-vocorum-state': _, ...headers } = r.request().headers()
      const res = await r.fetch({ headers }), body = await res.json().catch(() => null)
      if (!body?.features) return r.fulfill({ response: res })
      for (const u of body.users) delete u.bio
      await r.fulfill({ response: res, json: { ...body, features: body.features.filter((x: string) => x !== 'bio') } })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await profile(p)
    expect(await p.locator('.self-sheet .profile-heading').allInnerTexts()).toEqual(['Member Since'])
  } finally { await p.context().close() }
}, 60_000)
