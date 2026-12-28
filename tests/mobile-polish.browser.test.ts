// Mobile polish (the phone audit). M1: his own profile's Settings bar floats over the
// rows with nothing between them; what passes under it goes with the page into its foot. M4: a member's picture
// on the Members card was the card's own grey, a bare letter with no circle.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { longProfile, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) await longProfile((f = await startFold()).hub) }, 90_000)
afterAll(async () => { if (f) await f.stop() })

const shots = process.env['SHOTS_TO']
const shot = async (p: Page, name: string) => {
  if (!shots) return
  fs.mkdirSync(shots, { recursive: true })
  await p.screenshot({ path: path.join(shots, `${process.env['STAGE'] ?? 'after'}-${name}.png`), animations: 'disabled' })
}
const rgb = (css: string) => css.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number)
const luminance = (c: number[]) => {
  const [r, g, b] = c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
const contrast = (a: number[], b: number[]) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05)

for (const theme of ['dark', 'vocorum']) {
  test.skipIf(!ready)(`M4: a member's picture stands off the Members card (${theme})`, async () => {
    const p = await f.page('phone', { theme }, { ios: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.chat-header .chat-title').tap()
      const sheet = p.locator('.sheet-layer.phone .sheet.panel-sheet')
      await sheet.getByRole('tab', { name: 'Members' }).tap()
      const avatar = sheet.locator('.member-card .avatar').first()
      await avatar.waitFor()
      await p.waitForTimeout(500)
      await shot(p, `members-${theme}`)
      const [circle, card] = await avatar.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el.closest('.member-card')!).backgroundColor])
      expect(contrast(rgb(circle!), rgb(card!)), `${circle} on ${card}`).toBeGreaterThanOrEqual(1.2)
    } finally { await p.context().close() }
  }, 40_000)

  test.skipIf(!ready)(`M1: what lies under his profile's Settings bar fades into the sheet (${theme})`, async () => {
    const p = await f.page('phone', { theme }, { ios: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.user-panel-me').tap()
      const sheet = p.locator('.sheet.self-sheet')
      await sheet.waitFor()
      await sheet.evaluate((el) => Promise.allSettled(el.getAnimations({ subtree: true }).map((a) => a.finished)))
      await p.waitForTimeout(300)
      await shot(p, `profile-${theme}`)
      const dock = (await sheet.locator('.profile-dock').boundingBox())!
      // His words run under the bar at rest: the sheet is taller than the screen.
      const y = Math.round(dock.y + dock.height / 2)
      const under = await sheet.evaluate((el, y) => [...el.querySelectorAll('.profile-bio')].some((r) => { const b = r.getBoundingClientRect(); return b.top < y && b.bottom > y }), y)
      expect(under, 'his words lie under the bar').toBe(true)
      // It goes evenly from 10 above the bar to the screen's edge, as on Discord's own profile, and is gone there.
      const fade = await sheet.locator('.profile-dock').evaluate((el) => { const s = getComputedStyle(el, '::before'); return { top: s.top, height: parseFloat(s.height), image: s.backgroundImage } })
      expect(fade.top).toBe('-10px')
      expect(Math.round(dock.y - 10 + fade.height)).toBe(await p.evaluate(() => innerHeight))
      expect(fade.image, 'one even way').toMatch(/^linear-gradient\(rgba\(0, 0, 0, 0\), rgb\([\d, ]+\)\)$/)
      const sheetColour = rgb(await sheet.evaluate((el) => getComputedStyle(el).backgroundColor))
      const png = await p.screenshot({ clip: { x: 24, y: await p.evaluate(() => innerHeight - 1), width: 1, height: 1 }, animations: 'disabled' })
      const pixel = await p.evaluate(async (data) => {
        const img = new Image()
        img.src = `data:image/png;base64,${data}`
        await img.decode()
        const c = document.createElement('canvas')
        c.width = c.height = 1
        const g = c.getContext('2d')!
        g.drawImage(img, 0, 0)
        return [...g.getImageData(0, 0, 1, 1).data.slice(0, 3)]
      }, png.toString('base64'))
      expect(Math.max(...pixel.map((v, i) => Math.abs(v - sheetColour[i]!))), `${pixel} against the sheet ${sheetColour}`).toBeLessThanOrEqual(4)
      // The bar keeps its own raised pill over the fade.
      const pill = await p.screenshot({ clip: { x: Math.round(dock.x + 8), y, width: 1, height: 1 }, animations: 'disabled' })
      const inside = await p.evaluate(async (data) => {
        const img = new Image()
        img.src = `data:image/png;base64,${data}`
        await img.decode()
        const c = document.createElement('canvas')
        c.width = c.height = 1
        const g = c.getContext('2d')!
        g.drawImage(img, 0, 0)
        return [...g.getImageData(0, 0, 1, 1).data.slice(0, 3)]
      }, pill.toString('base64'))
      const raised = rgb(await sheet.locator('.profile-dock').evaluate((el) => getComputedStyle(el, '::after').backgroundColor))
      expect(Math.max(...inside.map((v, i) => Math.abs(v - raised[i]!))), `${inside} against the pill ${raised}`).toBeLessThanOrEqual(4)
    } finally { await p.context().close() }
  }, 40_000)
  test.skipIf(!ready)(`M1: a member's profile has the same head as his own (${theme})`, async () => {
    let p = await f.page('phone', { theme }, { ios: true })
    const head = (sheet: ReturnType<Page['locator']>) => sheet.evaluate((el) => {
      const h = (q: string) => Math.round(el.querySelector(q)!.getBoundingClientRect().height)
      return { banner: h('.profile-banner'), avatar: h('.profile-avatar .avatar'), name: getComputedStyle(el.querySelector('.profile-name')!).fontSize }
    })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.user-panel-me').tap()
      const own = p.locator('.sheet.self-sheet')
      await own.waitFor()
      const mine = await head(own)
      await p.context().close()
      p = await f.page('phone', { theme }, { ios: true })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.chat-header .chat-title').tap()
      const panel = p.locator('.sheet-layer.phone .sheet.panel-sheet')
      await panel.getByRole('tab', { name: 'Members' }).tap()
      await panel.locator('.member-card button.member').first().tap()
      const theirs = p.locator('.sheet.profile-sheet:not(.self-sheet)')
      await theirs.waitFor()
      await theirs.evaluate((el) => Promise.allSettled(el.getAnimations({ subtree: true }).map((a) => a.finished)))
      await shot(p, `member-profile-${theme}`)
      expect(await head(theirs)).toEqual(mine)
    } finally { await p.context().close() }
  }, 40_000)
}
