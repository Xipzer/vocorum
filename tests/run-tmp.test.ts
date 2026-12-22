import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { sweepRuns } from './run-tmp.ts'

const root = path.resolve(import.meta.dirname, '..')
const runs = (dir: string) => fs.readdirSync(dir).filter((name) => name.startsWith('vocorum-run-'))
// A run as its config begins one, that leaves a file as a browser does.
const run = (base: string, then: string) => {
  const code = `import { ownTmp } from './tests/run-tmp.ts'; import fs from 'node:fs'; import os from 'node:os'; ownTmp(); ownTmp(); fs.writeFileSync(os.tmpdir() + '/Blob-x', 'x'); console.log(os.tmpdir()); ${then}`
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], { cwd: root, env: { ...process.env, TMPDIR: base }, stdio: ['ignore', 'pipe', 'inherit'] })
  return { child, dir: new Promise<string>((r) => child.stdout.once('data', (d) => r(String(d).trim()))), over: new Promise((r) => child.once('exit', r)) }
}

test('a run has a temporary folder of its own, gone when it ends; a killed run\'s goes when the next begins, a running one\'s stays', async () => {
  expect(path.basename(os.tmpdir()), 'this run').toMatch(/^vocorum-run-/)
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'runs-'))
  const ended = run(base, '')
  expect(path.dirname(await ended.dir)).toBe(base)
  await ended.over
  expect(runs(base)).toEqual([])

  const killed = run(base, 'setInterval(() => {}, 1000)'), going = run(base, 'setInterval(() => {}, 1000)')
  try {
    const left = await killed.dir, kept = await going.dir
    killed.child.kill('SIGKILL')
    await killed.over
    expect(fs.existsSync(left)).toBe(true)
    await run(base, '').over
    expect(runs(base)).toEqual([path.basename(kept)])
    // Another sandbox's cannot be asked: after a day.
    const other = path.join(base, 'vocorum-run-1-1-1')
    fs.mkdirSync(other)
    sweepRuns(base)
    expect(fs.existsSync(other)).toBe(true)
    sweepRuns(base, Date.now() + 90_000_000)
    expect(fs.existsSync(other)).toBe(false)
    expect(fs.existsSync(kept)).toBe(true)
  } finally { going.child.kill('SIGKILL') }
})

test('no test names the system\'s temporary folder itself: it would be left there', () => {
  const said = fs.readdirSync(import.meta.dirname).filter((f) => f.endsWith('.ts') && f !== path.basename(import.meta.filename))
    .filter((f) => /(mkdtemp|mkdir|writeFile|copyFile|createWriteStream|screenshot)\w*\([^\n]*['"`]\/tmp/.test(fs.readFileSync(path.join(import.meta.dirname, f), 'utf8').replaceAll(/process\.env\['TMPDIR'\] \?\? '\/tmp'/g, '')))
  expect(said).toEqual([])
})
