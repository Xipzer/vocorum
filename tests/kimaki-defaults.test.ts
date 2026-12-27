// A hub Kimaki set up by an earlier version keeps the arguments it was started with. `vocorum setup`
// and an update bring its service to today's defaults (coordinator mode off), once, and leave a
// choice the person made in it alone.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { hubPaths } from '../src/config.ts'
import { kimakiDefaults, olderKimaki, PROGRAMS, serviceRuns, startsKimaki } from '../src/kimaki-setup.ts'

let home: string
const HOME = process.env['HOME']

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-home-'))
  process.env['HOME'] = home
})

afterEach(() => {
  process.env['HOME'] = HOME
  fs.rmSync(home, { recursive: true, force: true })
})

const paths = () => hubPaths(path.join(home, '.vocorum'))

function unit(exec: string) {
  const file = path.join(home, '.config/systemd/user/kimaki-hub.service')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `[Unit]\nDescription=Kimaki on Vocorum (desk)\n\n[Service]\nEnvironmentFile=/x/desk.env\nExecStart=${exec}\nRestart=on-failure\n`)
  return file
}

test('an earlier hub Kimaki service starts with coordinator mode off from now on, and is restarted once', async () => {
  const file = unit('/usr/bin/node /opt/kimaki/dist/cli.js --data-dir /srv/hub/kimaki-data --peer-data-dir /p')
  const calls: string[][] = []
  const done = await kimakiDefaults(paths(), { platform: 'linux', run: async (cmd, args) => void calls.push([cmd, ...args]) })
  expect(done).toMatchObject({ changed: true, file })
  expect(fs.readFileSync(file, 'utf8')).toContain('ExecStart=/usr/bin/node /opt/kimaki/dist/cli.js --data-dir /srv/hub/kimaki-data --coordinator false --peer-data-dir /p\n')
  expect(calls).toEqual([
    ['systemctl', '--user', 'daemon-reload'],
    ['systemctl', '--user', 'try-restart', 'kimaki-hub'],
  ])
  // Again: nothing to do, nothing restarted.
  calls.length = 0
  expect(await kimakiDefaults(paths(), { platform: 'linux', run: async (cmd, args) => void calls.push([cmd, ...args]) })).toMatchObject({ changed: false })
  expect(calls).toEqual([])
})

test('a coordinator choice the person made stays, and no hub Kimaki is no step', async () => {
  const run = async () => {
    throw new Error('nothing should run')
  }
  expect(await kimakiDefaults(paths(), { platform: 'linux', run })).toBeNull()
  const file = unit('/usr/bin/kimaki --data-dir /d --coordinator true')
  const before = fs.readFileSync(file, 'utf8')
  expect(await kimakiDefaults(paths(), { platform: 'linux', run })).toMatchObject({ changed: false })
  expect(fs.readFileSync(file, 'utf8')).toBe(before)
})

test('on a Mac the launchd agent gets the same, and is loaded again', async () => {
  const file = path.join(home, 'Library/LaunchAgents/dev.kimaki-hub.plist')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '<plist version="1.0"><dict><key>Label</key><string>dev.kimaki-hub</string><key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string><string>exec "$0" "$@"</string><string>/usr/local/bin/kimaki</string><string>--data-dir</string><string>/srv/hub/kimaki-data</string></array></dict></plist>\n')
  const calls: string[][] = []
  expect(await kimakiDefaults(paths(), { platform: 'darwin', run: async (cmd, args) => void calls.push([cmd, ...args]) })).toMatchObject({ changed: true, file })
  expect(fs.readFileSync(file, 'utf8')).toContain('<string>--data-dir</string><string>/srv/hub/kimaki-data</string><string>--coordinator</string><string>false</string></array>')
  expect(calls.map((c) => c.slice(0, 2))).toEqual([
    ['launchctl', 'print'],
    ['plutil', '-lint'],
    ['launchctl', 'bootout'],
    ['launchctl', 'bootstrap'],
  ])
})

test('its service runs another Kimaki from now on, with all that somebody gave it; one that somebody wrote is his', () => {
  const file = unit('/usr/bin/node /opt/kimaki/dist/cli.js --data-dir /d --coordinator true --verbose')
  expect(startsKimaki(paths(), 'linux')).toBe(true)
  serviceRuns(paths(), ['/usr/bin/node', '/hub/kimaki/cli.js'], 'linux')
  expect(fs.readFileSync(file, 'utf8')).toContain('EnvironmentFile=/x/desk.env\nExecStart=/usr/bin/node /hub/kimaki/cli.js --data-dir /d --coordinator true --verbose\nRestart=on-failure')
  unit('/srv/start-kimaki.sh')
  expect(startsKimaki(paths(), 'linux')).toBe(false)

  const mac = path.join(home, 'Library/LaunchAgents/dev.kimaki-hub.plist')
  fs.mkdirSync(path.dirname(mac), { recursive: true })
  const plist = (runs: string) => `<array><string>/bin/sh</string><string>-c</string><string>set -a; . "/x/desk.env"; set +a; exec "$0" "$@"</string>${runs}<string>--data-dir</string><string>/d</string><string>--verbose</string></array>`
  fs.writeFileSync(mac, plist('<string>/usr/local/bin/kimaki</string>'))
  expect(startsKimaki(paths(), 'darwin')).toBe(true)
  serviceRuns(paths(), ['/usr/bin/node', '/hub/R&D/cli.js'], 'darwin')
  expect(fs.readFileSync(mac, 'utf8')).toBe(plist('<string>/usr/bin/node</string><string>/hub/R&amp;D/cli.js</string>'))
})

test('a Kimaki from npm that is older than ours is told from ours, from a newer one and from one built from a checkout', () => {
  const ours = (JSON.parse(fs.readFileSync(path.join(PROGRAMS, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version: string }> }).packages['node_modules/kimaki']!.version
  const at = (dir: string, version: string) => {
    const cli = path.join(home, dir, 'dist/cli.js')
    fs.mkdirSync(path.dirname(cli), { recursive: true })
    fs.writeFileSync(cli, '')
    fs.writeFileSync(path.join(home, dir, 'package.json'), JSON.stringify({ name: 'kimaki', version }))
    return cli
  }
  const plain = at('npm/lib/node_modules/kimaki', '1.13.0')
  fs.mkdirSync(path.join(home, 'npm/bin'))
  fs.symlinkSync(plain, path.join(home, 'npm/bin/kimaki'))
  expect(olderKimaki([path.join(home, 'npm/bin/kimaki')])).toBe('1.13.0')
  expect(olderKimaki([process.execPath, plain])).toBe('1.13.0')
  // As npm on Windows leaves it: what starts it stands beside the folder.
  at('roaming/npm/node_modules/kimaki', '1.9.12')
  fs.writeFileSync(path.join(home, 'roaming/npm/kimaki.cmd'), '')
  expect(olderKimaki([path.join(home, 'roaming/npm/kimaki.cmd')])).toBe('1.9.12')
  expect(olderKimaki([at('a/node_modules/kimaki', ours)])).toBeNull()
  expect(olderKimaki([at('b/node_modules/kimaki', '99.0.0')])).toBeNull()
  const own = at('code/kimaki', '1.0.0')
  fs.mkdirSync(path.join(home, 'c/node_modules'), { recursive: true })
  fs.symlinkSync(path.join(home, 'code/kimaki'), path.join(home, 'c/node_modules/kimaki'))
  expect([olderKimaki([own]), olderKimaki([path.join(home, 'c/node_modules/kimaki/dist/cli.js')]), olderKimaki([path.join(home, 'gone')]), olderKimaki(null)]).toEqual([null, null, null, null])
})
