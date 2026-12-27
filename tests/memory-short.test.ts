import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { hubPaths } from '../src/config.ts'
import { noMoreBeside, othersStay } from '../src/memory-short.ts'
import { startAgent } from '../src/platform.ts'

const before = process.env['HOME']
let home: string
beforeEach(() => { process.env['HOME'] = home = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-short-')) })
afterEach(() => { process.env['HOME'] = before; fs.rmSync(home, { recursive: true, force: true }) })

const units = (...parts: string[]) => path.join(home, '.config/systemd/user', ...parts)
const all = () => fs.readdirSync(units(), { recursive: true, encoding: 'utf8' }).sort()

test.skipIf(process.platform !== 'linux')('one program ended for its memory leaves the hub, its agent and the other agents running', async () => {
  const paths = hubPaths(path.join(home, '.vocorum')), told: string[] = []
  const start = (group = '0::/user.slice/app.slice/vocorum.service\n') => othersStay(paths, { group: () => group, exec: async (...args) => void told.push(args.join(' ')) })
  const files = () => all().filter((name) => name.endsWith('.conf'))
  const beside = (...names: string[]) => [...names.map((name) => `${name}.service.d`), 'kimaki-opencode-.scope.d'].sort().map((dir) => `${dir}/40-vocorum.conf`)
  fs.mkdirSync(units(), { recursive: true })
  fs.writeFileSync(units('vocorum.service'), '[Service]\nExecStart=/bin/true\n')
  fs.writeFileSync(units('kimaki-hub.service'), `[Unit]\nAfter=vocorum.service\n[Service]\nEnvironmentFile=${paths.root}/desk.env\n`)
  // Somebody's own, that only waits for the hub.
  fs.writeFileSync(units('photos.service'), '[Unit]\nAfter=vocorum.service\n[Service]\nEnvironmentFile=%h/photos.env\n')
  fs.symlinkSync(units('gone.service'), units('left.service'))

  // Started by hand, or by a test: nothing is written.
  await start('0::/user.slice/session-2.scope\n')
  expect(files()).toEqual([])

  await start()
  expect(files()).toEqual(beside('kimaki-hub', 'vocorum'))
  for (const file of files()) expect(fs.readFileSync(units(file), 'utf8')).toContain(file.includes('scope') ? '[Scope]\nOOMPolicy=continue\n' : '[Service]\nOOMPolicy=continue\nManagedOOMPreference=avoid\n')
  expect(fs.readFileSync(units('vocorum.service'), 'utf8')).toBe('[Service]\nExecStart=/bin/true\n')
  await start()
  expect(told).toEqual(['daemon-reload'])

  // Of an earlier version's Talk: its models are never swapped out, those of the others may be.
  fs.writeFileSync(units('vocorum-talk-preview.service'), `[Service]\nEnvironmentFile=${paths.root}/talk/talk.env\nExecStart=/bin/node hub.mjs talk run\n`)
  await start()
  expect(files().filter((file) => fs.readFileSync(units(file), 'utf8').includes('\nMemorySwapMax=0\n'))).toEqual(['vocorum-talk-preview.service.d/40-vocorum.conf'])
  noMoreBeside('vocorum-talk-preview')
  fs.rmSync(units('vocorum-talk-preview.service'))
  told.pop()

  // An agent set up while the hub runs, or on a computer without a hub.
  const bin = path.join(home, 'bin'), had = process.env['PATH']
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'systemctl'), `#!/bin/sh\necho "$*" >> ${home}/said\n`, { mode: 0o755 })
  process.env['PATH'] = `${bin}:${had}`
  const agent = (name: string) => startAgent({ name, description: 'An agent', command: ['/bin/true'], envFile: path.join(home, `${name}.env`), env: {}, cwd: home, log: path.join(home, `${name}.log`), pid: path.join(home, `${name}.pid`) }, home)
  try {
    await agent('kimaki-other')
    // Where nothing can be written beside it, it starts all the same.
    fs.writeFileSync(units('kimaki-shut.service.d'), '')
    await agent('kimaki-shut')
    fs.rmSync(units('kimaki-shut.service.d'))
  } finally { process.env['PATH'] = had }
  expect(files()).toEqual(beside('kimaki-hub', 'kimaki-other', 'vocorum'))
  expect(fs.readFileSync(path.join(home, 'said'), 'utf8')).toContain('daemon-reload\n--user enable --now kimaki-other')
  expect(fs.readFileSync(path.join(home, 'said'), 'utf8')).toContain('enable --now kimaki-shut')

  // What the person added stays, and OpenCode's goes with the last one.
  fs.writeFileSync(units('vocorum.service.d/mine.conf'), '[Service]\n')
  noMoreBeside('kimaki-hub')
  noMoreBeside('vocorum')
  expect(files()).toEqual([...beside('kimaki-other'), 'vocorum.service.d/mine.conf'])
  noMoreBeside('kimaki-other')
  expect(files()).toEqual(['vocorum.service.d/mine.conf'])
  expect(all().filter((name) => name.endsWith('.d'))).toEqual(['vocorum.service.d'])
})
