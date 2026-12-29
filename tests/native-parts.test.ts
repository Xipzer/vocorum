// A Windows from the shop has none of Microsoft's Visual C++ files, which libsql needs to load: they go beside it.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { bareNative } from '../bin/native.mjs'
import { mendNative } from '../src/native-parts.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
const folder = (...at: string[]) => (fs.mkdirSync(path.join(dir, ...at), { recursive: true }), path.join(dir, ...at))
const pnpm = folder('hub/node_modules/.pnpm/@libsql+win32-x64-msvc@0.5.29/node_modules/@libsql/win32-x64-msvc')
const npm = folder('agent/node_modules/@libsql/win32-x64-msvc')
folder('hub/node_modules/.pnpm/@libsql+client@0.17.4/node_modules/@libsql/client')
folder('linux/node_modules/@libsql/linux-x64-gnu')
const put = async (beside: string[]) => { for (const at of beside) fs.writeFileSync(path.join(at, 'vcruntime140.dll'), '') }

test('it is put beside libsql as pnpm and as npm lay it, once, and nothing is asked for on another system', async () => {
  const asked: string[][] = []
  const counted = async (beside: string[]) => { asked.push(beside); await put(beside) }
  for (const root of ['hub', 'agent', 'linux', 'nothing-here']) for (let twice = 0; twice < 2; twice++) await mendNative(path.join(dir, root), { put: counted })
  expect(asked).toEqual([[pnpm], [npm]])
  expect(bareNative(path.join(dir, 'hub'))).toEqual([])
})

test('where Windows has its own nothing is asked for, and where it has none it says what to do', async () => {
  const bare = folder('bare/node_modules/@libsql/win32-x64-msvc'), system = folder('Windows/System32'), windows = path.dirname(system)
  let asked = 0
  const none = async () => { asked++; throw new Error('no way there') }
  await expect(mendNative(path.join(dir, 'bare'), { windows, put: none })).rejects.toThrow(/Check the internet connection, then run this again/)
  expect(bareNative(path.join(dir, 'bare'), windows)).toEqual([bare])
  fs.writeFileSync(path.join(system, 'vcruntime140.dll'), '')
  await mendNative(path.join(dir, 'bare'), { windows, put: none })
  expect([asked, bareNative(path.join(dir, 'bare'), windows)]).toEqual([1, []])
})

test('Node alone reads it: it runs before the packages can', () => {
  const strips = process.features.typescript ? [] : ['--experimental-strip-types']
  // A copy with none of the packages.
  for (const file of ['bin/native.mjs', 'src/native-cli.ts', 'src/native-parts.ts', 'src/windows-runtime.ts', 'src/fetch-file.ts', 'src/whole-file.ts', 'src/zip-take.ts']) {
    fs.mkdirSync(path.dirname(path.join(dir, 'clone', file)), { recursive: true })
    fs.copyFileSync(path.join(import.meta.dirname, '..', file), path.join(dir, 'clone', file))
  }
  const { status, stderr } = spawnSync(process.execPath, [...strips, path.join(dir, 'clone/src/native-cli.ts')], { encoding: 'utf8' })
  expect([status, stderr.replace(/.*ExperimentalWarning.*\n.*\n/, '')]).toEqual([0, ''])
})
