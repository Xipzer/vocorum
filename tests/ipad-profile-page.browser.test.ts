// On an iPad what a chat's name opens is a whole page, and so is all that opens from a control in it. A person's card was
// left out: from the page's Members, and as what a direct message's name opens, it dropped as a computer's 300px popover.
// Needs `pnpm build:web` and a Playwright browser.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { memberDevice } from './helpers.ts'

let f: Fold
let dm: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const sam = await memberDevice(f.hub, 'Sam')
  dm = (await sam.device.json('/client/dms', { method: 'POST', json: { recipient_id: f.owner } })).id
}, 120_000)
afterAll(() => f?.stop())

const card = (p: Page) => p.locator('.sheet.profile-sheet')
const title = (p: Page) => p.locator('.app > .chat .chat-header .chat-title').first()
const fromMembers = async (p: Page) => {
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await title(p).tap()
  await p.locator('.channel-panel .member', { hasText: 'Workstation' }).tap()
  await card(p).waitFor()
}
const look = (p: Page) => card(p).evaluate(async (el) => {
  await Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {})))
  const box = (what: Element) => { const r = what.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), bottom: Math.round(r.bottom) } }
  const banner = box(el.querySelector('.profile-banner')!), face = box(el.querySelector('.profile-avatar')!), back = el.querySelector('.panel-back')
  return { page: box(el), banner: [banner.left, banner.width], face: face.top < banner.bottom && face.bottom > banner.bottom, back: back ? box(back).bottom <= banner.top : false }
})

for (const [name, size] of [['across', { width: 1376, height: 1032 }], ['upright', { width: 1032, height: 1376 }]] as const) {
  const whole = { page: { left: 0, top: 0, width: size.width, bottom: size.height }, banner: [0, size.width], face: true, back: true }
  test.skipIf(!behaviour)(`an iPad ${name}: a member opened from a chat's page is a whole page, and its Back leads to that page`, async () => {
    const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await fromMembers(p)
      expect(await look(p)).toEqual(whole)
      await p.getByRole('button', { name: 'Close Workstation' }).tap()
      await card(p).waitFor({ state: 'detached' })
      expect(await p.locator('.side-panel.channel-panel.whole-page').count()).toBe(1)
    } finally { await p.context().close() }
  }, 60_000)
  test.skipIf(!behaviour)(`an iPad ${name}: the name of a direct message opens the person as a whole page`, async () => {
    const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${dm}`)
      await title(p).tap()
      await card(p).waitFor()
      expect(await look(p)).toEqual(whole)
      await p.keyboard.press('Escape')
      await card(p).waitFor({ state: 'detached' })
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!behaviour)('a phone keeps its sheet: the member stands over the page under it, with no Back of its own', async () => {
  const p = await f.page({ width: 402, height: 874 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await fromMembers(p)
    const at = await look(p)
    expect(at.page.top).toBeGreaterThan(40)
    expect(at.back).toBe(false)
  } finally { await p.context().close() }
}, 60_000)
