// vocorum setup and update install packages in the checkout they run from. A checkout whose
// node_modules is a link to another checkout's would have that other one rewritten (20 Dec: a
// throwaway clone linked to the main checkout broke every test there). They refuse instead.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { build } from '../src/updates.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-guard-'))

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

test('a checkout whose packages are another checkout\'s is not installed into', async () => {
  const other = path.join(dir, 'main', 'node_modules')
  fs.mkdirSync(other, { recursive: true })
  fs.writeFileSync(path.join(other, 'marker'), 'kept')
  for (const [repo, link] of [['clone', 'node_modules'], ['clone2', path.join('vendor', 'twin', 'node_modules')]] as const) {
    const root = path.join(dir, repo)
    fs.mkdirSync(path.dirname(path.join(root, link)), { recursive: true })
    fs.writeFileSync(path.join(root, 'package.json'), '{}')
    fs.symlinkSync(other, path.join(root, link))
    await expect(build(root)).rejects.toThrow(/node_modules .*another folder/)
  }
  expect(fs.readdirSync(other)).toEqual(['marker'])
})
