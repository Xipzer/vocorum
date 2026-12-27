#!/usr/bin/env node
// Runs src/cli.ts through tsx, from any working directory. On a fresh clone it installs
// the packages first (setup then builds the app), so the first command is the only one.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { bareNative } from './native.mjs'
import { pnpmPath } from './pnpm.mjs'

const root = path.resolve(import.meta.dirname, '..')
const strips = process.features.typescript ? [] : ['--experimental-strip-types']
const alone = (file, ...args) => spawnSync(process.execPath, [...strips, '--disable-warning=ExperimentalWarning', path.join(root, file), ...args], { stdio: 'inherit' }).status ?? 1

// A computer that is added to a hub, or was: that part needs no packages (src/join-computer.ts).
if (process.argv[2] === 'join' || fs.existsSync(path.join(process.env.VOCORUM_DIR || path.join(os.homedir(), '.vocorum'), 'joined.json'))) {
  process.exit(alone('src/joined-cli.ts', ...process.argv.slice(2)))
}

const loaderFile = path.join(root, 'node_modules/tsx/dist/loader.mjs')

if (!fs.existsSync(loaderFile)) {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 16)) {
    console.error(`Vocorum needs Node.js 22.16 or newer (this is ${process.versions.node}).`)
    process.exit(1)
  }
  // Asking for help should not cost a 290 MB download.
  const asked = process.argv.slice(2)
  if (asked.length === 0 || asked.includes('--help') || asked.includes('-h') || asked[0] === 'help') {
    console.log(`Vocorum is not installed in this folder yet. Start with:

  node bin/vocorum.js setup --open     try it on this computer: no certificate, code or passkey
  node bin/vocorum.js setup            set it up for your phone and other devices too

The first run installs the packages (about 290 MB) and builds the app. Add --dry-run
to see the plan first. Full help appears once it is installed. Guides: docs/try-it.md
and docs/install.md.`)
    process.exit(0)
  }
  console.error('First run: installing packages. This takes a minute or two.')
  const PATH = pnpmPath(root)
  const result = PATH ? spawnSync('pnpm install --frozen-lockfile', { cwd: root, encoding: 'utf8', shell: true, windowsHide: true, env: { ...process.env, PATH, CI: '1' } }) : null
  if (result?.status !== 0 || !fs.existsSync(loaderFile)) {
    const said = result ? `${result.stdout ?? ''}${result.stderr ?? ''}`.trim().split('\n').slice(-8).join('\n') : ''
    console.error(PATH
      ? `${said ? `${said}\n\n` : ''}The packages could not be installed (why is above). ${/ENOSPC/.test(said) ? 'Free some space on this disk' : 'Check the internet connection'}, then run this again: it goes on where it stopped.`
      : `The packages could not be installed: pnpm is missing and could not be downloaded. Check the internet connection and run this again, or get it yourself: npm install -g pnpm`)
    process.exit(1)
  }
}

if (process.platform === 'win32' && bareNative(root).length) {
  const failed = alone('src/native-cli.ts')
  if (failed) process.exit(failed)
}

const loader = pathToFileURL(loaderFile).href
const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', loader, path.join(root, 'src/cli.ts'), ...process.argv.slice(2)], { stdio: 'inherit' })
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
// Bracketed paste off on the way out: a program run inside may have left it on, and a shell that
// does not turn it on itself would read the markers of the next paste as text (src/ask.ts).
child.on('exit', (code, signal) => {
  if (process.stdout.isTTY) process.stdout.write('\x1b[?2004l')
  process.exit(signal ? 1 : (code ?? 0))
})
