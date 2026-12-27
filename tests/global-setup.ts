// Browser tests drive a built web app, not the sources. A build older than the sources would
// test yesterday's app and pass, so that stops the run here. With no build at all, the browser
// tests skip themselves; say so once instead of leaving it to be noticed.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const overrides = ['VOCORUM_TEST_WEB_DIR', 'VOICE_TEST_WEB', 'VOCORUM_REVIEW_WEB', 'VOCORUM_BOARD_WEB'].map((name) => process.env[name]).filter((dir): dir is string => Boolean(dir))
const builds = overrides.length ? [...new Set(overrides)] : [path.join(root, 'web/dist')]

function newest(entry: string): number {
  const stat = fs.statSync(entry)
  if (!stat.isDirectory()) return stat.mtimeMs
  return Math.max(0, ...fs.readdirSync(entry).filter((name) => name !== 'dist' && name !== 'node_modules').map((name) => newest(path.join(entry, name))))
}

// A run that names its test files and names no browser test does not use the build.
const named = process.argv.slice(2).filter((arg) => /\.test\.ts$|^tests\//.test(arg))
const usesRestic = named.length === 0 || named.some((file) => file.includes('night-copy.test'))
const usesBuild = named.length === 0 || named.some((file) => file.includes('.browser.'))

// The real one, for the nightly backup. No test fetches it: put there once, from its own release page (src/restic.ts names it).
// In the person's cache and not in node_modules, or every fresh checkout is without it and its tests skip.
export const RESTIC = path.join(process.env['XDG_CACHE_HOME'] || path.join(os.homedir(), '.cache'), 'vocorum-tests/restic-0.20.0')

// A tree whose node_modules are borrowed from another one may run that one's Discord server, older or newer than
// its own: a test then fails, or passes, for code that is not here.
export function borrowedTwin(tree: string): string | null {
  const own = path.join(tree, 'vendor/discord-digital-twin/src')
  const link = path.join(tree, 'node_modules/discord-digital-twin/src')
  if (!fs.existsSync(own) || !fs.existsSync(link) || fs.realpathSync(own) === fs.realpathSync(link)) return null
  const files = (dir: string) => fs.readdirSync(dir).filter((name) => name.endsWith('.ts')).sort()
  const same = files(own).join() === files(link).join() && files(own).every((name) => fs.readFileSync(path.join(own, name)).equals(fs.readFileSync(path.join(link, name))))
  return same ? null : fs.realpathSync(path.dirname(link))
}

export default function setup() {
  const borrowed = borrowedTwin(root)
  // The cache keeps where a module was found, also after the link is right again.
  if (borrowed) throw new Error(`node_modules/discord-digital-twin leads to ${borrowed}, which is not the same as vendor/discord-digital-twin here. Link it to ../vendor/discord-digital-twin and delete node_modules/.vitest-cache.`)
  if (usesRestic && !fs.existsSync(RESTIC)) console.warn(`\nNo restic at ${RESTIC}: the tests of the nightly backup will skip, and nothing of it is tested.\n`)
  if (!usesBuild) return
  const sources = newest(path.join(root, 'web'))
  for (const dir of builds) {
    const index = path.join(dir, 'index.html')
    if (!fs.existsSync(index)) {
      console.warn(`\nNo built web app at ${dir}: the browser tests will skip. Run "pnpm build:web" to include them.\n`)
      continue
    }
    if (fs.statSync(index).mtimeMs < sources) throw new Error(`The built web app at ${dir} is older than web/: the browser tests would run against an old app. Run "pnpm build:web" first.`)
  }
}
