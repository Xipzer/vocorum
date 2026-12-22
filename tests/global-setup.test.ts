import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { borrowedTwin } from './global-setup.ts'

test('a tree that would run another tree\'s Discord server is told so, unless the two are the same', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-test-')))
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }))
  const twin = (tree: string) => path.join(dir, tree, 'vendor/discord-digital-twin')
  for (const tree of ['here', 'other']) {
    fs.mkdirSync(path.join(twin(tree), 'src'), { recursive: true })
    fs.writeFileSync(path.join(twin(tree), 'src/server.ts'), 'export const guard = 1')
  }
  fs.mkdirSync(path.join(dir, 'here/node_modules'))
  const link = path.join(dir, 'here/node_modules/discord-digital-twin')
  fs.symlinkSync(twin('other'), link)
  const here = path.join(dir, 'here')
  expect(borrowedTwin(here)).toBeNull()
  fs.writeFileSync(path.join(twin('other'), 'src/server.ts'), 'export {}')
  expect(borrowedTwin(here)).toBe(twin('other'))
  fs.rmSync(link)
  fs.symlinkSync('../vendor/discord-digital-twin', link)
  expect(borrowedTwin(here)).toBeNull()
})
