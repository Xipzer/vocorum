// A status dot is cut out of its picture, as Discord's are: the gap around the dot shows whatever
// lies behind (a member row hovered or open, a direct message row selected, his own bar under the
// pointer, a profile card), never a ring painted in one fixed colour that stands out on any other.
// Measured in pixels: the gap beside the dot against the holder's own fill a little way off.
// (YOU-004; status-dots.browser.test.ts checks that no dot is clipped.)

import type { Locator, Page } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

// The colour in the cut beside the dot (left of it, half the gap out) and the holder's fill
// beside the picture (left of the picture, inside the holder), from one screenshot.
async function gap(p: Page, dot: Locator, fill: { x: number; y: number }) {
  const at = await dot.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const cut = parseFloat(getComputedStyle(el).getPropertyValue('--dot-cut')) || 3
    return { x: Math.round(r.left - cut / 2 - 0.5), y: Math.round(r.top + r.height / 2) }
  })
  const shot = await p.screenshot()
  const { data, info } = await sharp(shot).raw().toBuffer({ resolveWithObject: true })
  const px = (x: number, y: number) => { const i = (y * info.width + x) * info.channels; return [data[i]!, data[i + 1]!, data[i + 2]!] }
  return { cut: px(at.x, at.y), fill: px(Math.round(fill.x), Math.round(fill.y)) }
}
const near = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)))

async function beside(p: Page, holder: Locator, dot: Locator, label: string) {
  const h = (await holder.boundingBox())!
  const pic = (await dot.locator('xpath=ancestor::*[contains(concat(" ", @class, " "), "-avatar ")][1]').boundingBox())!
  // The holder's fill, clear of the picture: left of it, level with the dot.
  const d = (await dot.boundingBox())!
  const fill = { x: Math.max(h.x + 2, pic.x - 4), y: d.y + d.height / 2 }
  const { cut, fill: under } = await gap(p, dot, fill)
  expect(near(cut, under), `${label}: the gap ${cut} against the fill ${under}`).toBeLessThanOrEqual(6)
}

for (const theme of ['vocorum', 'dark'])
  test.skipIf(!behaviour)(`${theme}: the gap around a status dot shows what is behind it, at rest, hovered and selected`, async () => {
    const p = await f.page({ width: 1600, height: 1000 }, { theme })
    try {
      await p.emulateMedia({ reducedMotion: 'reduce' })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.chat-header').getByRole('button', { name: 'Members', exact: true }).click()
      const row = p.locator('.members-panel .member').first()
      await row.waitFor()
      const dot = row.locator('.member-avatar > .presence')
      await p.mouse.move(0, 0)
      await p.waitForTimeout(300)
      await beside(p, row, dot, 'a member row at rest')
      await row.hover()
      await p.waitForTimeout(300)
      await beside(p, row, dot, 'a member row hovered')
      await row.click()
      await p.locator('.sheet-layer .profile-avatar > .presence').waitFor()
      await p.mouse.move(0, 0)
      await p.waitForTimeout(400)
      await beside(p, row, dot, 'a member row open')
      await p.keyboard.press('Escape')
      // His own bar, under the pointer: the light on his picture.
      const me = p.locator('.user-panel-me')
      await me.hover()
      await p.waitForTimeout(300)
      await beside(p, me, p.locator('.user-panel-me .system-light > i'), 'his bar hovered')
      // A direct message row, selected.
      const dm = await p.evaluate(() => fetch('/client/dms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ machine: 'workstation' }) }).then((r) => r.json() as Promise<{ id: string }>))
      await f.go(p, `#/c/${dm.id}`)
      const active = p.locator('.dm-row.active')
      await active.waitFor()
      await p.mouse.move(0, 0)
      await p.waitForTimeout(300)
      await beside(p, active, active.locator('.dm-avatar > .presence'), 'a direct message row selected')
    } finally { await p.context().close() }
  }, 90_000)

// Every picture with a dot, on a phone and a computer: the hole is where the dot is, wider than it on every side.
// His own bar on a phone had a larger dot than the hole was cut for, and hid it (Xipz, 22 Dec).
for (const size of ['phone', 'desktop'] as const)
  test.skipIf(!behaviour)(`his own picture is cut away around its light, in his bar and on his card, on a ${size}`, async () => {
    const p = await f.page(size, { theme: 'dark' }, { touch: size === 'phone' })
    const hole = async (holder: Locator, label: string) => {
      const dot = holder.locator('.system-light > i')
      await dot.waitFor()
      const at = await holder.evaluate((el) => {
        const d = el.querySelector('.system-light > i')!.getBoundingClientRect(), a = el.querySelector('.avatar')!
        // The picture as one flat colour, so that what is not that colour beside the dot is the hole.
        const flat = document.createElement('span')
        flat.className = a.className
        flat.style.background = 'rgb(0, 255, 0)'
        a.replaceWith(flat)
        return { x: d.x, y: d.y, r: d.width / 2, cut: parseFloat(getComputedStyle(el).getPropertyValue('--dot-cut')) }
      })
      const { data, info } = await sharp(await p.screenshot({ scale: 'css' })).raw().toBuffer({ resolveWithObject: true })
      const green = (far: number, angle: number) => {
        const x = Math.round(at.x + at.r + Math.cos(angle) * (at.r + far) - 0.5), y = Math.round(at.y + at.r + Math.sin(angle) * (at.r + far) - 0.5)
        const i = (y * info.width + x) * info.channels
        return data[i]! < 60 && data[i + 1]! > 200 && data[i + 2]! < 60
      }
      // Up, left, and between them, where the picture lies.
      for (const angle of [-Math.PI * 0.6, -Math.PI * 0.75, -Math.PI * 0.9]) {
        expect(green(at.cut / 2, angle), `${label}: the gap beside the light`).toBe(false)
        expect(green(at.cut + 3, angle), `${label}: the picture past the gap`).toBe(true)
      }
    }
    try {
      await p.emulateMedia({ reducedMotion: 'reduce' })
      await f.go(p, `#/c/${f.demo.website.id}`)
      if (size === 'phone') {
        await p.locator('.chat-header .menu').tap()
        await p.locator('.sidebar.open').waitFor()
        await p.waitForTimeout(400)
      }
      await hole(p.locator('.user-panel-me .member-avatar'), 'his bar')
      if (size === 'desktop') {
        await p.locator('.user-panel-me').click()
        await p.waitForTimeout(400)
        await hole(p.locator('.self-card .self-face'), 'his card')
      }
    } finally { await p.context().close() }
  }, 60_000)

// STATUS_CUTOUT_SHOTS: the member column with one row hovered and one open, each status's shape
// drawn on the rows (their classes set for the still), and his bar, in both themes.
test.skipIf(!ready || !process.env['STATUS_CUTOUT_SHOTS'])('stills', async () => {
  const out = process.env['STATUS_CUTOUT_SHOTS']!
  const fs = await import('node:fs')
  fs.mkdirSync(out, { recursive: true })
  for (const theme of ['vocorum', 'dark']) {
    const p = await f.page({ width: 1600, height: 1000 }, { theme })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header').getByRole('button', { name: 'Members', exact: true }).click()
    await p.locator('.members-panel .member').first().waitFor()
    // Four rows: online, idle, dnd, offline (copies of the first for the still).
    await p.evaluate(() => {
      const first = document.querySelector('.members-panel .member')!
      for (const st of ['idle', 'dnd', 'offline']) {
        const c = first.cloneNode(true) as HTMLElement
        c.querySelector('.presence')!.className = `presence ${st}`
        c.classList.remove('open')
        first.parentElement!.append(c)
      }
    })
    const rows = p.locator('.members-panel .member')
    await rows.nth(2).hover()
    await p.waitForTimeout(300)
    const b = (await p.locator('.members-panel').boundingBox())!
    await p.screenshot({ path: `${out}/${theme}-members.png`, clip: { x: b.x, y: b.y, width: b.width, height: 280 } })
    const me = p.locator('.user-panel-me')
    await me.hover()
    await p.waitForTimeout(300)
    const u = (await p.locator('.user-panel').boundingBox())!
    await p.screenshot({ path: `${out}/${theme}-panel.png`, clip: { x: u.x - 4, y: u.y - 4, width: 160, height: u.height + 8 } })
    await p.context().close()
  }
}, 120_000)
