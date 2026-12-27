import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { hubPaths } from '../src/config.ts'
import { noMoreBeside, othersStay } from '../src/memory-short.ts'

const before = process.env['HOME']
let home: string
beforeEach(() => { process.env['HOME'] = home = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-short-')) })
afterEach(() => { process.env['HOME'] = before; fs.rmSync(home, { recursive: true, force: true }) })

const units = (...parts: string[]) => path.join(home, '.config/systemd/user', ...parts)
const all = () => fs.readdirSync(units(), { recursive: true, encoding: 'utf8' }).sort()

test.skipIf(process.platform !== 'linux')('one program ended for its memory leaves the hub, its agent and the other agents running', async () => {
  const paths = hubPaths(path.join(home, '.vocorum')), told: string[] = []
  const start = (group = '0::/user.slice/app.slice/vocorum.service\n') => othersStay(paths, { group: () => group, exec: async (...args) => void told.push(args.join(' ')) })
  fs.mkdirSync(units(), { recursive: true })
  for (const name of ['vocorum', 'kimaki-hub']) fs.writeFileSync(units(`${name}.service`), '[Service]\nExecStart=/bin/true\n')

  // Started by hand, or by a test: nothing is written.
  await start('0::/user.slice/session-2.scope\n')
  expect(all()).toEqual(['kimaki-hub.service', 'vocorum.service'])

  await start()
  const files = ['kimaki-hub.service.d', 'kimaki-opencode-.scope.d', 'vocorum.service.d'].map((dir) => `${dir}/40-vocorum.conf`)
  expect(all().filter((name) => name.endsWith('.conf'))).toEqual(files)
  for (const file of files) expect(fs.readFileSync(units(file), 'utf8')).toContain(file.includes('scope') ? '[Scope]\nOOMPolicy=continue\n' : '[Service]\nOOMPolicy=continue\nManagedOOMPreference=avoid\n')
  expect(fs.readFileSync(units('vocorum.service'), 'utf8')).toBe('[Service]\nExecStart=/bin/true\n')
  await start()
  expect(told).toEqual(['daemon-reload'])

  // Uninstall: what the person added stays, and OpenCode's goes with the hub, not with the agent.
  fs.writeFileSync(units('vocorum.service.d/mine.conf'), '[Service]\n')
  noMoreBeside('kimaki-hub')
  expect(all()).toContain('kimaki-opencode-.scope.d')
  noMoreBeside('vocorum')
  expect(all()).toEqual(['kimaki-hub.service', 'vocorum.service', 'vocorum.service.d', 'vocorum.service.d/mine.conf'])
})
