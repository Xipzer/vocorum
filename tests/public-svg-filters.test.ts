// Every SVG under web/public is drawn by a browser as an image (an <img>, a CSS url(), a tab's
// icon). WebKit paints an SVG <filter> inside such an image at one pixel per CSS pixel, so on a 3x
// screen the whole drawing goes soft (Xipz, 21 Dec: Satin and Mercury blurred on his iPhone). None
// may carry a filter; scripts/app-icons.mjs draws its shadows without one.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const root = path.resolve(import.meta.dirname, '../web/public')
const svgs = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? svgs(path.join(dir, e.name)) : e.name.endsWith('.svg') ? [path.join(dir, e.name)] : [])

test('no SVG under web/public carries a <filter>', () => {
  const all = svgs(root)
  expect(all.length).toBeGreaterThan(10)
  expect(all.filter((f) => /<filter\b/i.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(root, f))).toEqual([])
})
