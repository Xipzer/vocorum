import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
// @ts-expect-error plain JavaScript, run by node alone
import { sizesLine, withSizes } from '../scripts/readme-sizes.mjs'

const release = {
  tag_name: 'v9.8.7',
  assets: [['Vocorum-windows-setup.exe', 10_293_636], ['Vocorum-mac.dmg', 25_077_815], ['Vocorum-linux.deb', 12_546_578], ['Vocorum-linux.AppImage', 96_655_864]].map(([name, size]) => ({ name, size })),
}
const line = 'Downloads of version 9.8.7: Windows 10.3 MB, macOS 25.1 MB, Linux `.deb` 12.5 MB, Linux AppImage 96.7 MB.'

test("the README's download sizes come from a release, and only that line changes", () => {
  const readme = fs.readFileSync(path.resolve(import.meta.dirname, '../README.md'), 'utf8')
  const next: string = withSizes(readme, release)
  expect(next).toContain(`\n${line}\n`)
  expect(next.replace(line, '')).toBe(readme.replace(/^Downloads of version .*$/m, ''))
})

test('a release that lacks a file is refused, not written with a gap', () => {
  expect(() => sizesLine({ ...release, assets: release.assets.slice(1) })).toThrow('v9.8.7 has no Vocorum-windows-setup.exe')
})
