// Browser tests drive a built web app, not the sources. A build older than the sources would
// test yesterday's app and pass, so that stops the run here. With no build at all, the browser
// tests skip themselves; say so once instead of leaving it to be noticed.
import fs from 'node:fs'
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
const usesBuild = named.length === 0 || named.some((file) => file.includes('.browser.'))

export default function setup() {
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
