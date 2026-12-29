// The computer apps' own icons (apps/desktop/scripts/icons.mjs), as Discord's: on Windows and Linux the
// taskbar shows the chosen icon as a circle on its own ground (not the bare mark), a count waiting is a
// red badge over it, and the tray keeps the bare mark, with a red dot while something waits. The tray on
// Windows, size by size, is tested where it is chosen (badge.rs).
import path from 'node:path'
import fs from 'node:fs'
import sharp from 'sharp'
import { expect, test } from 'vitest'

const icons = path.resolve(import.meta.dirname, '../apps/desktop/src-tauri/icons')
// Glass is for an iPhone and an iPad alone (`only`).
const ids = (JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../web/src/app-icons.json'), 'utf8')) as Array<{ id: string; only?: string }>).filter((c) => !c.only).map((c) => c.id)

async function pixels(file: string) {
  const { data, info } = await sharp(path.join(icons, file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { n: info.width, at: (x: number, y: number) => [...data.subarray((Math.floor(y) * info.width + Math.floor(x)) * 4, (Math.floor(y) * info.width + Math.floor(x)) * 4 + 4)] }
}

test('desktop icons: the taskbar icon of every choice, the default too, is a circle on its ground', async () => {
  const files = ['icon.png', '32x32.png', '128x128.png', '128x128@2x.png', ...ids.slice(1).map((id) => `alt/${id}.png`)]
  for (const file of files) {
    const { n, at } = await pixels(file)
    // Outside the circle (a rounded square still covers this point): clear.
    expect(at(n * 0.12, n * 0.12)[3], `${file}: corner`).toBeLessThan(16)
    // Inside, left of the mark: the tile's ground, opaque.
    expect(at(n * 0.2, n * 0.5)[3], `${file}: ground`).toBeGreaterThan(240)
    // On the circle's edge, half way down: still inside.
    expect(at(n * 0.03, n * 0.5)[3], `${file}: edge`).toBeGreaterThan(100)
  }
})

test('desktop icons: the V stands in its circle between the middle by its box and the middle by its corners', async () => {
  for (const file of ['icon.png', 'alt/onyx.png']) {
    const { n, at } = await pixels(file)
    let ends = 0, foot = 0
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const [r, g, , a] = at(x, y)
      const far = Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2) / n
      if (r! < 190 || g! < 190 || a! < 250 || far > 0.42) continue
      if (y < n / 2) ends = Math.max(ends, far)
      else foot = Math.max(foot, far)
    }
    expect(ends, `${file}: found`).toBeGreaterThan(0.25)
    // By its box the ends reach 0.12 further out than the foot (too high), by its corners 0.02 (too low); at 0.05 it looks centred.
    expect(ends - foot, `${file}: ends ${ends.toFixed(3)}, foot ${foot.toFixed(3)} from the middle`).toBeGreaterThan(0.035)
    expect(ends - foot, `${file}: ends ${ends.toFixed(3)}, foot ${foot.toFixed(3)} from the middle`).toBeLessThan(0.065)
  }
})

test('desktop icons: no line of light or shade stands at the top or the foot of a circle', async () => {
  for (const file of ['icon.png', ...ids.slice(1).map((id) => `alt/${id}.png`)]) {
    const { n, at } = await pixels(file)
    for (const [edge, inside] of [[0.008, 0.03], [0.992, 0.97]] as const) {
      const [a, b] = [at(n * 0.5, n * edge), at(n * 0.5, n * inside)]
      expect(Math.max(...[0, 1, 2].map((i) => Math.abs(a[i]! - b[i]!))), `${file} at ${edge}: ${a} beside ${b}`).toBeLessThan(12)
    }
  }
})

test('desktop icons: a red badge for 1 to 9 waiting and one for more, and the tray marks with and without a dot', async () => {
  for (let i = 1; i <= 10; i++) {
    const { n, at } = await pixels(`badge/${i}.png`)
    const [r, g, b, a] = at(n * 0.5, n * 0.12)
    expect([r! > 200, g! < 90, b! < 100, a! > 240], `badge ${i}`).toEqual([true, true, true, true])
  }
  for (const file of ['tray-windows.png', 'tray-template.png']) {
    const { n, at } = await pixels(file)
    expect(at(n * 0.5, n * 0.5)[0] === at(n * 0.5, n * 0.5)[1] && at(n * 0.5, n * 0.5)[1] === at(n * 0.5, n * 0.5)[2], file).toBe(true)
    expect(at(1, 1)[3], `${file}: no ground`).toBe(0)
  }
  // The tray has no way to the chosen app icon: the two are different things on Windows.
  const src = (f: string) => fs.readFileSync(path.join(icons, '../src', f), 'utf8').replace(/^\s*\/\/.*$/gm, '')
  expect(src('badge.rs')).not.toMatch(/app_icons|icons\/alt|icon\.png/)
  expect(src('app_icons.rs')).not.toMatch(/tray/)
  for (const file of ['tray-windows-dot.png', 'tray-light-dot.png']) {
    const { data } = await sharp(path.join(icons, file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    let red = 0
    for (let i = 0; i < data.length; i += 4) if (data[i]! > 200 && data[i + 1]! < 110 && data[i + 3]! > 200) red++
    expect(red, `${file}: red dot`).toBeGreaterThan(20)
  }
})
