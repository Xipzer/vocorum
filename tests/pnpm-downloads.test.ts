// What pnpm fetches for the install script's own Node.js goes with it when Vocorum is removed.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { downloads, launcher } from '../bin/pnpm.mjs'
import { copiesOf, dropCopies } from '../src/leave.ts'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-pnpm-'))
afterAll(() => fs.rmSync(root, { recursive: true }))
const own = '/opt/sam/.vocorum-node', node = `${own}/bin/node`
const packagesFrom = (store: string) => {
  fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true })
  fs.writeFileSync(path.join(root, 'node_modules/.modules.yaml'), `registries:\n  default: https://registry.npmjs.org/\nstoreDir: ${store}\n`)
}

test("the script's own Node.js keeps all downloads beside it, and a person's own Node.js changes nothing", () => {
  expect(downloads(root, node)).toEqual({ COREPACK_HOME: `${own}/corepack`, npm_config_cache: `${own}/npm-cache`, npm_config_store_dir: `${own}/pnpm-store` })
  expect(downloads(root, '/usr/bin/node')).toEqual({})
})

test('packages already there keep the store they came from', () => {
  packagesFrom(`${own}/pnpm-store/v3`)
  expect(downloads(root, node)).toHaveProperty('npm_config_store_dir')
  packagesFrom('/opt/sam/.local/share/pnpm/store/v3')
  expect(downloads(root, node)).toEqual({ COREPACK_HOME: `${own}/corepack`, npm_config_cache: `${own}/npm-cache` })
})

test('only the launcher knows of it, for any name of a home folder', () => {
  const file = path.join(root, 'pnpm')
  fs.writeFileSync(file, launcher(['env'], { npm_config_store_dir: "/opt/O'Neil/store" }, false), { mode: 0o755 })
  expect(execFileSync(file, { encoding: 'utf8' })).toContain("npm_config_store_dir=/opt/O'Neil/store\n")
  expect(launcher(['corepack', 'pnpm'], { npm_config_store_dir: 'C:\\Local\\Zoë\\vocorum-node\\pnpm-store' }, true, 'C:\\Local\\Zoë'))
    .toBe('@set "npm_config_store_dir=%LOCALAPPDATA%\\vocorum-node\\pnpm-store"\r\n@corepack pnpm %*\r\n')
})

test("only the copies of the hub's own OpenCode are taken along", () => {
  const cache = path.join(root, 'opencode'), program = path.join(root, 'opencode.exe')
  fs.mkdirSync(cache)
  fs.writeFileSync(program, 'the hub has this one')
  for (const [name, text] of [['opencode-service-11-ab12.exe', 'the hub has this one'], ['opencode-service-12-cd34.exe', "somebody's own"], ['models.json', 'the hub has this one']] as const) fs.writeFileSync(path.join(cache, name), text)
  expect(copiesOf(program, cache)).toEqual([path.join(cache, 'opencode-service-11-ab12.exe')])
  expect(copiesOf(program, path.join(root, 'nothing'))).toEqual([])
})

test('an update clears the copy of the OpenCode it replaced, and no other', () => {
  const cache = path.join(root, 'opencode-update'), old = path.join(root, 'old.exe'), now = path.join(root, 'now.exe')
  fs.mkdirSync(cache)
  const write = () => { for (const [name, text] of [['opencode-service-1-a.exe', 'old'], ['opencode-service-2-b.exe', 'newer'], ['opencode-service-3-c.exe', 'another']] as const) fs.writeFileSync(path.join(cache, name), text) }
  fs.writeFileSync(old, 'old')
  fs.writeFileSync(now, 'newer')
  write()
  dropCopies(old, now, cache)
  expect(fs.readdirSync(cache)).toEqual(['opencode-service-2-b.exe', 'opencode-service-3-c.exe'])
  // Only Kimaki was updated: its OpenCode is the same one.
  write()
  dropCopies(old, old, cache)
  dropCopies(null, old, cache)
  expect(fs.readdirSync(cache)).toHaveLength(3)
})
