// The app icon choices (scripts/app-icons.mjs): the files in the repository are what the script
// draws from the one mark, every tile is that mark in one colour on its ground, the same on both
// sides, and its ink stands out from its tile.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, test } from 'vitest'
// @ts-expect-error a plain ES module without types
import { COLOURWAYS, INK_BOX, MARK, PAGE_PNGS, RETIRED, appIconFiles, iosLayers, tileBody } from '../scripts/app-icons.mjs'

const root = path.resolve(import.meta.dirname, '..')
const colourways = COLOURWAYS as Array<{ id: string; name: string; tile: string | string[]; ink: string; finish?: string; only?: string }>
const body = tileBody as (c: (typeof colourways)[number], rx?: number, flat?: boolean, picture?: boolean) => string
const files = appIconFiles() as Record<string, string>

test('app icons: the tiles, the page’s own icon and the picker’s list are what the script draws (run node scripts/app-icons.mjs)', async () => {
  for (const [file, text] of Object.entries(files)) expect(fs.readFileSync(path.join(root, file), 'utf8'), file).toBe(text)
  // No tile is left over from a choice that was taken out.
  for (const dir of ['web/public/icons', 'web/public/icons/small']) expect(fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.svg')).sort(), dir).toEqual(colourways.map((c) => `${c.id}.svg`).sort())
  expect(JSON.parse(files['web/src/app-icons.json']!)).toEqual(colourways.map(({ id, name, only }) => ({ id, name, ...(only && { only }) })))
  for (const [size, file] of Object.entries(PAGE_PNGS as Record<string, string>)) {
    const meta = await sharp(path.join(root, file)).metadata()
    expect([file, meta.format, meta.width, meta.height]).toEqual([file, 'png', Number(size), Number(size)])
  }
})

test('app icons: every flat colour has a satin twin, and a choice taken out becomes one that is offered', () => {
  const ids = colourways.map((c) => c.id)
  for (const c of colourways.filter((c) => !c.finish)) expect(colourways.find((s) => s.id === `${c.id}-satin`), c.id).toMatchObject({ tile: c.tile, ink: c.ink, finish: 'satin' })
  for (const [old, twin] of Object.entries(RETIRED as Record<string, string>)) {
    expect(ids, old).not.toContain(old)
    expect(ids, twin).toContain(twin)
  }
  // iOS keeps the name of a chosen icon across an update: a retired one still has its set, drawn as its twin.
  for (const old of Object.keys(RETIRED as Record<string, string>)) expect(fs.existsSync(path.join(root, `apps/desktop/src-tauri/icons/ios/AppIcon-${old}.appiconset/AppIcon-${old}.png`)), old).toBe(true)
  const list = fs.readFileSync(path.join(root, 'apps/desktop/src-tauri/src/app_icons_list.rs'), 'utf8')
  expect(list).toContain(`= words("${Object.entries(RETIRED as Record<string, string>).flat().join(' ')}");`)
  // No name stands in the program as a text of its own: run together, "dusk-satin" and the next read like a key (sk-...).
  expect(list).not.toMatch(/"[a-z-]*sk-[a-z-]*"/)
})

test('app icons: a choice of glass is for an iPhone and an iPad alone, a document iOS draws it from and no set beside it', () => {
  const glass = colourways.filter((c) => c.finish === 'glass')
  expect(glass.map((c) => [c.id, c.only])).toEqual([['blurple-glass', 'ios']])
  expect(colourways.filter((c) => c.only)).toEqual(glass)
  const icons = path.join(root, 'apps/desktop/src-tauri/icons'), rust = fs.readFileSync(path.join(icons, '../src/app_icons_list.rs'), 'utf8')
  const ids = (cfg: string) => new RegExp(`#\\[cfg\\(${cfg}\\)\\]\\npub const IDS: \\[&str; (\\d+)\\] = words\\("(.*)"\\);`).exec(rust)!.slice(1)
  const [all, computers] = [colourways, colourways.filter((c) => !c.only)].map((l) => [String(l.length), l.map((c) => c.id).join(' ')])
  expect(ids('target_os = "ios"')).toEqual(all)
  expect(ids('not\\(target_os = "ios"\\)')).toEqual(computers)
  for (const c of glass) {
    const at = path.join(icons, `ios/AppIcon-${c.id}.icon`)
    for (const [file, text] of Object.entries((iosLayers as (c: object) => Record<string, string>)(c))) expect(fs.readFileSync(path.join(at, file), 'utf8')).toBe(text)
    const doc = JSON.parse(fs.readFileSync(path.join(at, 'icon.json'), 'utf8')) as { groups: Array<{ layers: Array<{ glass: boolean; 'image-name': string }> }> }
    expect(doc.groups.flatMap((g) => g.layers).map((l) => [l.glass, fs.existsSync(path.join(at, 'Assets', l['image-name']))])).toEqual([[true, true]])
    // Xcode takes the document over a set of the same name.
    expect(fs.existsSync(path.join(icons, `ios/AppIcon-${c.id}.appiconset`))).toBe(false)
    expect(fs.readdirSync(path.join(icons, 'alt')).filter((f) => f.startsWith(c.id))).toEqual([])
  }
})

// What apps/desktop/scripts/icons.mjs writes for the apps, by path, from a folder of icons.
const painted = (icons: string) => {
  const out: Record<string, Buffer> = {}
  const walk = (dir: string) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) e.isDirectory() ? walk(path.join(dir, e.name)) : (out[path.relative(icons, path.join(dir, e.name))] = fs.readFileSync(path.join(dir, e.name))) }
  for (const d of ['ios', 'alt']) walk(path.join(icons, d))
  out['icon.icns'] = fs.readFileSync(path.join(icons, 'icon.icns'))
  out['../src/app_icons_list.rs'] = fs.readFileSync(path.join(icons, '../src/app_icons_list.rs'))
  return out
}

test('app icons: painting the apps’ icons afresh gives the files in the repository, a retired choice’s iOS set included', () => {
  // A copy with no app icons at all, so nothing is left from an earlier run.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'app-icons-'))
  try {
    for (const f of ['scripts/app-icons.mjs', 'apps/desktop/scripts/icons.mjs', 'web/src/app-icons.json', 'web/src/app-icons-retired.json']) fs.cpSync(path.join(root, f), path.join(tmp, f))
    fs.cpSync(path.join(root, 'web/public/icons'), path.join(tmp, 'web/public/icons'), { recursive: true })
    fs.cpSync(path.join(root, 'web/public/icon.svg'), path.join(tmp, 'web/public/icon.svg'))
    for (const d of ['apps/desktop/src-tauri/icons/ios', 'apps/desktop/src-tauri/src']) fs.mkdirSync(path.join(tmp, d), { recursive: true })
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(tmp, 'node_modules'))
    execFileSync(process.execPath, [path.join(tmp, 'apps/desktop/scripts/icons.mjs')], { cwd: tmp })
    const fresh = painted(path.join(tmp, 'apps/desktop/src-tauri/icons'))
    const kept = painted(path.join(root, 'apps/desktop/src-tauri/icons'))
    expect(Object.keys(fresh).sort()).toEqual(Object.keys(kept).sort())
    for (const [file, bytes] of Object.entries(fresh)) expect(bytes.equals(kept[file]!), file).toBe(true)
    for (const old of Object.keys(RETIRED as Record<string, string>)) expect(fresh[`ios/AppIcon-${old}.appiconset/AppIcon-${old}.png`], old).toBeDefined()
    expect(Object.keys(fresh).filter((f) => f.startsWith('alt/') && Object.keys(RETIRED as Record<string, string>).some((old) => f.startsWith(`alt/${old}`)))).toEqual([])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}, 120_000)

test('app icons: every tile is the one mark in one colour on its ground', () => {
  const mark = (MARK as (ink: string) => string)('INK')
  for (const c of colourways) {
    const drawn = files[`web/public/icons/${c.id}.svg`]!.replace(/<defs>[\s\S]*?<\/defs>/, '')
    // The tile is square and has no corners of its own.
    expect(drawn, c.id).toContain('<rect width="48" height="48" fill=')
    // A flat choice, and a finished one's small cut: a ground and the mark, nothing else.
    const flat = c.finish ? body(c, 0, true) : drawn
    expect(flat.match(/<(rect|path|circle|g|image|text)\b/g), c.id).toEqual(['<rect', '<path'])
    expect(flat).toContain(mark.replace('INK', c.ink))
    // A finish shades the same mark, once, and adds no other shape to it.
    if (c.finish) {
      expect(drawn, c.id).toContain(mark.replace('INK', 'url(#i)'))
      expect(drawn.match(/<(circle|image|text)\b/g), c.id).toBeNull()
      // Its shadow is that mark again, widened in steps (no filter: web/public is drawn as images).
      expect(drawn.split(mark.replace('INK', 'url(#i)')).length, c.id).toBe(2)
      expect(drawn.replace(/<g transform="translate\(0 0\.8\)">[\s\S]*?<\/g>/, '').split(mark.replace(/ stroke="INK"[\s\S]*/, '')).length, c.id).toBe(2)
    }
  }
  // The page's own icon is the first choice with its corners cut.
  expect(files['web/public/icon.svg']).toContain(body(colourways[0]!, 10, false, true))
  // The tab uses solid colours even when the full-size tile has a gradient.
  expect(files['web/public/favicon.svg']).toContain(body(colourways[0]!, 10, true))
  for (const c of colourways) expect(files[`web/public/icons/small/${c.id}.svg`], c.id).toBe(c.finish || Array.isArray(c.tile) ? files[`web/public/icons/${c.id}.svg`]!.replace(body(c, 0, false, true), body(c, 0, true)) : files[`web/public/icons/${c.id}.svg`])
  expect(colourways[0]!.id).toBe('blurple-satin')
})

test('app icons: both Dusk tiles use the same diagonal and a solid small cut', () => {
  const dusk = colourways.find((c) => c.id === 'dusk')!
  const [start, end] = dusk.tile as string[]
  const full = files['web/public/icons/dusk.svg']!
  expect(full).toContain('<linearGradient id="g" x1="0" y1="0" x2="1" y2="1">')
  expect(full).toContain(`<stop offset="0" stop-color="${start}"/><stop offset="1" stop-color="${end}"/>`)
  expect(full).toContain(MARK('#ffffff'))
  expect(files['web/public/icons/dusk-satin.svg']).toContain('<linearGradient id="t" x1="0" y1="0" x2="1" y2="1">')
  const small = files['web/public/icons/small/dusk.svg']!
  expect(small).toBe(files['web/public/icons/small/dusk-satin.svg'])
  expect(small).not.toContain('<defs>')
  expect(small).toContain(MARK('#ffffff'))
})

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

test('app icons: the mark is the same on both sides, sits where INK_BOX says inside a maskable icon’s safe circle, and stands out from each tile', async () => {
  // The mark alone, white on black, large: its ink as a grid of on and off.
  const n = 960
  const alone = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="${n}" height="${n}"><rect width="48" height="48" fill="#000"/>${(MARK as (ink: string) => string)('#fff')}</svg>`
  const grey = await sharp(Buffer.from(alone)).greyscale().raw().toBuffer()
  const on = (x: number, y: number) => grey[y * n + x]! > 127
  let ink = 0
  let unlike = 0
  let far = 0
  const box = { x0: n, y0: n, x1: 0, y1: 0 }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (!on(x, y)) continue
    ink++
    if (!on(n - 1 - x, y)) unlike++
    far = Math.max(far, Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2))
    box.x0 = Math.min(box.x0, x); box.y0 = Math.min(box.y0, y); box.x1 = Math.max(box.x1, x + 1); box.y1 = Math.max(box.y1, y + 1)
  }
  expect(ink).toBeGreaterThan(0)
  // Symmetrical: under one part in a hundred of the ink has no partner across the middle.
  expect(unlike / ink).toBeLessThan(0.01)
  // A maskable icon keeps a circle of 40% of its side from the centre.
  expect((far / n) * 48).toBeLessThanOrEqual(0.4 * 48)
  const u = n / 48
  const stated = INK_BOX as { x: number; y: number; width: number; height: number }
  for (const [got, want] of [[box.x0 / u, stated.x], [box.y0 / u, stated.y], [(box.x1 - box.x0) / u, stated.width], [(box.y1 - box.y0) / u, stated.height]] as const) expect(Math.abs(got - want), `ink box: ${got} for ${want}`).toBeLessThanOrEqual(0.2)
  // Ink against ground: 3 to 1 at least, the bar for a graphic.
  for (const c of colourways) {
    for (const ground of typeof c.tile === 'string' ? [c.tile] : c.tile) {
      const [dark, light] = [luminance(c.ink), luminance(ground)].sort((a, b) => a - b)
      expect((light! + 0.05) / (dark! + 0.05), `${c.id}: ${c.ink} on ${ground}`).toBeGreaterThanOrEqual(3)
    }
  }
})

test('app icons: the Windows program’s icon holds each size asked for at 100, 125, 150 and 200 percent', () => {
  const ico = fs.readFileSync(path.resolve(import.meta.dirname, '../apps/desktop/src-tauri/icons/icon.ico'))
  expect(Array.from({ length: ico.readUInt16LE(4) }, (_, i) => ico[6 + 16 * i] || 256)).toEqual([16, 20, 24, 32, 40, 48, 64, 256])
})
