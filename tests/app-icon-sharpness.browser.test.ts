// Every app icon tile is as sharp on a 3x phone screen as its own drawing painted at that size
// (Satin and Mercury looked low resolution beside the flat tiles on an iPhone).
// Sharpness: the mean of the strongest 2% of steps between neighbouring device pixels, inside the
// tile away from its rounded corners.
import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, IOS_APP_FEATURES, startFold, type Fold } from './fold-kit.ts'
import icons from '../web/src/app-icons.json' with { type: 'json' }

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const SCALE = 3
const ids = icons.filter(i => !('only' in i)).map(i => i.id).filter(id => fs.existsSync(path.resolve(import.meta.dirname, `../web/public/icons/${id}.svg`)))

const sharpness = async (png: Buffer) => {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const { width: w, height: h } = info, inset = Math.round(w * 0.2)
  const lum = (x: number, y: number) => { const i = (y * w + x) * 3; return 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]! }
  const steps: number[] = []
  for (let y = inset; y < h - inset - 1; y++)
    for (let x = inset; x < w - inset - 1; x++) steps.push(Math.max(Math.abs(lum(x + 1, y) - lum(x, y)), Math.abs(lum(x, y + 1) - lum(x, y))))
  steps.sort((a, b) => b - a)
  const top = steps.slice(0, Math.max(1, Math.floor(steps.length * 0.02)))
  return top.reduce((a, b) => a + b, 0) / top.length
}
// The tile's own file painted at the device pixels it covers on screen.
const painted = async (id: string, size: number) =>
  sharp(path.resolve(import.meta.dirname, `../web/public/icons/${id}.svg`), { density: 72 * size / 512 }).resize(size, size).png().toBuffer()
const ratio = async (tile: Locator, id: string) => {
  const shot = await tile.screenshot({ animations: 'disabled' })
  const { width } = await sharp(shot).metadata()
  return Math.round(await sharpness(shot) / await sharpness(await painted(id, width!)) * 100) / 100
}

const picker = async (p: Page) => {
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User settings' }).or(p.locator('.profile-dock button')).click()
  await p.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: /Appearance/ }).first().click()
  const group = p.getByRole('radiogroup', { name: 'App icon' })
  await group.waitFor()
  await p.getByRole('radiogroup', { name: 'Icon location' }).getByRole('radio', { name: 'In app' }).click()
  return group
}

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!behaviour)(`${theme}: on a 3x phone every icon tile is as sharp as its drawing, in the picker and on Home`, async () => {
    const p = await f.page('phone', { theme, homeIcon: 'blurple-satin' }, { touch: true, ios: [...IOS_APP_FEATURES, 'app-icon'], scale: SCALE })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      const soft: Record<string, number> = {}
      const home = p.locator('.rail-item[aria-label="Direct Messages"] img')
      await home.evaluate(img => (img as HTMLImageElement).decode())
      const rail = await ratio(home, 'blurple-satin')
      if (rail < 0.8) soft['Home blurple-satin'] = rail
      const group = await picker(p)
      for (const id of ids) {
        const tile = group.locator('label').filter({ has: p.locator(`input[value="${id}"]`) }).locator('.settings-theme-tile')
        await tile.scrollIntoViewIfNeeded()
        await tile.evaluate(async el => {
          const url = getComputedStyle(el).backgroundImage.slice(5, -2)
          const img = new Image()
          img.src = url
          await img.decode()
        })
        const r = await ratio(tile, id)
        if (r < 0.8) soft[id] = r
      }
      expect(soft).toEqual({})
    } finally {
      await p.context().close()
    }
  }, 120_000)
