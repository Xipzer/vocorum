// What pnpm fetches for the install script's own Node.js goes with it when Vocorum is removed.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { downloads } from '../bin/pnpm.mjs'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-pnpm-'))
afterAll(() => fs.rmSync(root, { recursive: true }))
const own = '/opt/sam/.vocorum-node', node = `${own}/bin/node`
const packagesFrom = (store: string) => {
  fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true })
  fs.writeFileSync(path.join(root, 'node_modules/.modules.yaml'), `registries:\n  default: https://registry.npmjs.org/\nstoreDir: ${store}\n`)
}

test("the script's own Node.js keeps all downloads beside it, and a person's own Node.js changes nothing", () => {
  expect(downloads(root, node)).toEqual({ COREPACK_HOME: `${own}/corepack`, npm_config_store_dir: `${own}/pnpm-store` })
  expect(downloads(root, '/usr/bin/node')).toEqual({})
})

test('packages already there keep the store they came from', () => {
  packagesFrom(`${own}/pnpm-store/v3`)
  expect(downloads(root, node)).toHaveProperty('npm_config_store_dir')
  packagesFrom('/opt/sam/.local/share/pnpm/store/v3')
  expect(downloads(root, node)).toEqual({ COREPACK_HOME: `${own}/corepack` })
})
