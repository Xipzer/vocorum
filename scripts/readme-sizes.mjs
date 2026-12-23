// The app's download sizes in README.md, as the newest release on GitHub has them.
//
//   node scripts/readme-sizes.mjs           # write them into README.md
//   node scripts/readme-sizes.mjs --check   # exit 1 when README.md says something else
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const FILES = [['Windows', 'Vocorum-windows-setup.exe'], ['macOS', 'Vocorum-mac.dmg'], ['Linux `.deb`', 'Vocorum-linux.deb'], ['Linux AppImage', 'Vocorum-linux.AppImage']]
const LINE = /^Downloads of version .*$/m

/** @param {{ tag_name: string, assets: { name: string, size: number }[] }} release */
export function sizesLine(release) {
  const size = (/** @type {string} */ name) => {
    const file = release.assets.find((a) => a.name === name)
    if (!file) throw new Error(`${release.tag_name} has no ${name}`)
    return `${(file.size / 1e6).toFixed(1)} MB`
  }
  return `Downloads of version ${release.tag_name.replace(/^v/, '')}: ${FILES.map(([system, name]) => `${system} ${size(name)}`).join(', ')}.`
}

/** @param {string} readme @param {Parameters<typeof sizesLine>[0]} release */
export function withSizes(readme, release) {
  if (!LINE.test(readme)) throw new Error('README.md has no line "Downloads of version ..."')
  return readme.replace(LINE, () => sizesLine(release))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = path.resolve(import.meta.dirname, '../README.md')
  const answer = await fetch('https://api.github.com/repos/Xipzer/vocorum/releases/latest')
  if (!answer.ok) throw new Error(`GitHub answered ${answer.status}`)
  const now = fs.readFileSync(file, 'utf8')
  const next = withSizes(now, await answer.json())
  if (process.argv.includes('--check')) {
    if (next !== now) { console.error(`README.md is behind. It should say:\n${next.match(LINE)?.[0]}`); process.exit(1) }
  } else fs.writeFileSync(file, next)
}
