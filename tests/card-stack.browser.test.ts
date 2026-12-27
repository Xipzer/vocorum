// Phone cards stack as iOS's do: Settings opened from his profile leaves the
// profile in place, stepped back and dimmed (it showed at Settings' corners as it was); closing
// Settings comes back to it with its scroll and focus. Two deep at most: a third takes the top
// one's place, and closing it comes back to the first, to what opened the one it replaced.
import fs from 'node:fs'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { longProfile, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) await longProfile((f = await startFold()).hub) }, 90_000)
afterAll(async () => { if (f) await f.stop() })

const settled = (p: Page) => p.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)))
const under = (p: Page, sel: string) => p.locator(sel).evaluate((el) => {
  const s = getComputedStyle(el)
  return { under: el.hasAttribute('data-under'), scale: s.scale, dim: s.filter }
})

for (const theme of ['dark', 'vocorum'])
  test.skipIf(!ready)(`phone (${theme}): Settings over his profile stacks it, and closing Settings brings it back as it was`, async () => {
    const p = await f.page('phone', { theme }, { ios: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.user-panel-me').tap()
      const profile = p.locator('.sheet.self-sheet')
      await profile.waitFor()
      await settled(p)
      // The strip of it that stays in view above Settings, seen on the screen: one flat tone.
      const flat = (on: boolean) => profile.evaluate((el, on) => {
        ;(el as HTMLElement).style.boxShadow = on ? 'inset 0 200px rgb(200 200 200)' : ''
        for (const c of el.children) (c as HTMLElement).style.opacity = on ? '0' : ''
      }, on)
      await flat(true)
      const strip = async (y: number) => (await sharp(await p.screenshot({ clip: { x: 195, y, width: 1, height: 1 } })).removeAlpha().raw().toBuffer())[0]!
      const top = (sel: string) => p.locator(sel).evaluate((el) => el.getBoundingClientRect().top)
      expect(await strip(await top('.sheet.self-sheet') + 4)).toBe(200)
      await flat(false)
      const rows = profile.locator('.sheet-scroll')
      await rows.evaluate((el) => { el.scrollTop = 120 })
      const kept = await rows.evaluate((el) => el.scrollTop)
      expect(kept).toBe(120)
      // The bar at its foot stands where it did, though it is drawn smaller (WebKit moved it up by 56).
      const bar = () => profile.evaluate((el) => { const r = el.getBoundingClientRect(); return Math.round((r.bottom - el.querySelector('.profile-dock')!.getBoundingClientRect().bottom) / (r.height / (el as HTMLElement).offsetHeight)) })
      const stood = await bar()
      expect(stood).toBe(16)
      await p.locator('.profile-dock button').tap()
      const settings = p.locator('.settings-layer.phone')
      await settings.waitFor()
      await settled(p)
      expect(await bar()).toBe(stood)
      if (process.env['SHOTS_TO'] && theme === 'dark') {
        fs.mkdirSync(process.env['SHOTS_TO'], { recursive: true })
        await p.screenshot({ path: `${process.env['SHOTS_TO']}/${process.env['STAGE'] ?? 'after'}-stack.png` })
      }
      expect(await under(p, '.sheet.self-sheet')).toEqual({ under: true, scale: '0.94', dim: 'brightness(0.71)' })
      // Only that: what is said for all in it would style the whole card anew as it steps back.
      expect(await profile.evaluate((el) => getComputedStyle(el).getPropertyValue('--ambient'))).toBe('')
      // Settings brings no dark of its own over it: the profile is as bright as Discord's, 71%.
      await flat(true)
      const [low, high] = [await top('.sheet.self-sheet'), await top('.settings-layer.phone')]
      expect(high - low).toBeGreaterThan(3)
      expect(Math.abs((await strip((low + high) / 2)) - 142)).toBeLessThanOrEqual(3)
      await flat(false)
      // Settings, the top card, is drawn as it always is.
      expect((await under(p, '.settings-layer.phone')).under).toBe(false)
      // Back closes it (a touch sheet has no X: his grab, a pull or Back).
      await p.evaluate(() => history.back())
      await settings.waitFor({ state: 'detached' })
      await settled(p)
      expect(await under(p, '.sheet.self-sheet')).toEqual({ under: false, scale: 'none', dim: 'none' })
      expect(await rows.evaluate((el) => el.scrollTop)).toBe(kept)
      expect(await p.evaluate(() => document.activeElement?.closest('.profile-dock') !== null)).toBe(true)
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!ready)('phone: a third card takes the top one\'s place, and closing it comes back to the first', async () => {
  const p = await f.page('phone', { theme: 'dark' }, { ios: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .chat-title').tap()
    const page = p.locator('.sheet.panel-sheet')
    await page.getByRole('tab', { name: 'Members' }).tap()
    const me = page.locator('.member-card button.member').filter({ hasText: 'owner' }).first()
    await me.tap()
    const profile = p.locator('.sheet.profile-sheet')
    await profile.waitFor()
    await settled(p)
    expect((await under(p, '.sheet.panel-sheet')).under).toBe(true)
    await profile.getByRole('button', { name: 'Edit Profile' }).tap()
    const settings = p.locator('.settings-layer.phone')
    await settings.waitFor()
    await profile.waitFor({ state: 'detached' })
    await settled(p)
    // Two deep: the channel's page under Settings, the profile gone.
    expect((await under(p, '.sheet.panel-sheet')).under).toBe(true)
    await p.keyboard.press('Escape')
    await settings.waitFor({ state: 'detached' }).catch(async () => {
      // Esc in a pushed Settings page goes back a page first.
      await p.keyboard.press('Escape')
      await settings.waitFor({ state: 'detached' })
    })
    await settled(p)
    expect((await under(p, '.sheet.panel-sheet')).under).toBe(false)
    expect(await p.evaluate(() => (document.activeElement as HTMLElement | null)?.closest('.member-card') !== null)).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

// A rotation turns a card into a dialog and back (batch400 K1, K2). The stack keeps its order through
// it: Settings stays the top layer, so Back closes it and not the card under it, and Back is not
// counted twice; and a card that stopped being one leaves nothing stepped back under it.
const rotate = async (p: Page, width: number, height: number) => { await p.setViewportSize({ width, height }); await p.waitForTimeout(400); await settled(p) }
test.skipIf(!ready)('phone: three cards, rotated and back, still close from the top', async () => {
  const p = await f.page('phone', { theme: 'dark' }, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .chat-title').tap()
    const page = p.locator('.sheet.panel-sheet')
    await page.getByRole('tab', { name: 'Members' }).tap()
    await page.locator('.member-card button.member').filter({ hasText: 'owner' }).first().tap()
    const profile = p.locator('.sheet.profile-sheet')
    await profile.waitFor()
    await profile.getByRole('button', { name: 'Edit Profile' }).tap()
    const settings = p.locator('.settings-layer.phone')
    await settings.waitFor()
    await profile.waitFor({ state: 'detached' })
    await settled(p)
    const entries = await p.evaluate(() => history.length)
    await rotate(p, 844, 390)
    await rotate(p, 390, 844)
    await settings.waitFor()
    expect((await under(p, '.sheet.panel-sheet')).under).toBe(true)
    expect(await p.evaluate(() => history.length)).toBe(entries)
    // Back (a section goes to its list first) until Settings closes: the channel's page is still there.
    for (let i = 0; i < 2 && await settings.count(); i++) {
      await p.evaluate(() => history.back())
      await p.waitForTimeout(300)
      await settled(p)
    }
    expect(await settings.count()).toBe(0)
    expect(await page.count()).toBe(1)
    expect((await under(p, '.sheet.panel-sheet')).under).toBe(false)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('phone: two cards, turned to landscape, leave the profile drawn as itself', async () => {
  const p = await f.page('phone', { theme: 'dark' }, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    const profile = p.locator('.sheet.self-sheet')
    await profile.waitFor()
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-layer.phone').waitFor()
    await settled(p)
    await rotate(p, 844, 390)
    const settings = p.locator('.settings-layer')
    await p.keyboard.press('Escape')
    await settings.waitFor({ state: 'detached' }).catch(async () => {
      await p.keyboard.press('Escape')
      await settings.waitFor({ state: 'detached' })
    })
    await settled(p)
    expect(await profile.count()).toBe(1)
    expect(await under(p, '.sheet.self-sheet')).toEqual({ under: false, scale: 'none', dim: 'none' })
  } finally { await p.context().close() }
}, 60_000)
