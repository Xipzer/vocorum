import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { putWindowsRuntime, RUNTIME_FILES } from '../src/windows-runtime.ts'
import { zip } from './zip.ts'

test("Microsoft's library goes beside each program that needs it, once, and an archive that lacks some of it is said", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-runtime-'))
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }))
  const [one, two] = ['one', 'two'].map((name) => path.join(root, name)) as [string, string]
  for (const dir of [one, two]) fs.mkdirSync(dir)
  let asked = 0
  const from = (names: string[]) => async (_: unknown, to: string) => {
    asked++
    fs.writeFileSync(to, zip(Object.fromEntries([...names, 'concrt140.dll'].flatMap((name) => [[`x.data/data/Scripts/${name}`, name], [`x.data/data/${name}`, 'of Python']]))))
  }
  await expect(putWindowsRuntime([one], root, from(RUNTIME_FILES.slice(1)))).rejects.toThrow(`${RUNTIME_FILES[0]} did not come`)
  expect([fs.readdirSync(one), fs.readdirSync(root).sort()]).toEqual([[], ['one', 'two']])
  // One that is there may be in use: it is left alone.
  fs.writeFileSync(path.join(two, 'vcruntime140.dll'), 'in use')
  await putWindowsRuntime([one, two], root, from(RUNTIME_FILES))
  for (const dir of [one, two]) expect(fs.readdirSync(dir).sort()).toEqual([...RUNTIME_FILES].sort())
  expect(fs.readFileSync(path.join(one, 'vcruntime140.dll'), 'utf8')).toBe('vcruntime140.dll')
  expect(fs.readFileSync(path.join(two, 'vcruntime140.dll'), 'utf8')).toBe('in use')
  await putWindowsRuntime([one, two], root, from(RUNTIME_FILES))
  expect(asked).toBe(2)
  expect(fs.readdirSync(root).sort()).toEqual(['one', 'two'])
})
