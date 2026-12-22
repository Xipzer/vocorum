// A hub Kimaki set up by an earlier version keeps the arguments it was started with. `vocorum setup`
// and an update bring its service to today's defaults (coordinator mode off), once, and leave a
// choice the person made in it alone.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { hubPaths } from '../src/config.ts'
import { kimakiDefaults } from '../src/kimaki-setup.ts'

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
