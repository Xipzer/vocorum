import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { browserPlace, placesAt } from './browser-place.ts'

const root = path.resolve(import.meta.dirname, '..')
// A test file as its worker begins one: it says when it waits and when it has its place, then lives on.
const file = (folder: string, first = 0) => {
  const code = `import { browserPlace } from './tests/browser-place.ts'; const say = (w) => process.stdout.write(w + '\\n'); setInterval(() => {}, 1000); const back = await browserPlace({ folder: ${JSON.stringify(folder)}, places: 2, first: ${first}, wait: (oldest) => say('waits for ' + oldest) }); say('has'); process.stdin.once('data', back)`
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], { cwd: root, stdio: ['pipe', 'pipe', 'inherit'] })
  const said: string[] = []
  child.stdout.on('data', (d) => said.push(...String(d).trim().split('\n')))
  return { child, said, is: (words: string[]) => expect.poll(() => said).toEqual(words) }
}

test('two places: the third waits, and has one when a file is over or its process was killed, in the order they came', async () => {
  const folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'places-')), 'line')
  const files: Array<ReturnType<typeof file>> = []
  const behind = () => `waits for ${files[0]!.child.pid}`
  const next = async (words: string[]) => { const f = file(folder); files.push(f); await f.is(words); return f }
  try {
    const [first, second, third, fourth] = [await next(['has']), await next(['has']), await next([behind()]), await next([behind()])]
    first.child.stdin.write('over\n')
    await third.is([behind(), 'has'])
    expect(fourth.said).toEqual([behind()])
    second.child.kill('SIGKILL')
    await fourth.is([behind(), 'has'])
    expect(fs.readdirSync(folder)).toHaveLength(2)
  } finally { for (const f of files) f.child.kill('SIGKILL') }
})

test('one file of a run that goes first is put before those that wait; its next one stands in line as any other', async () => {
  const folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'places-')), 'line')
  const files: Array<ReturnType<typeof file>> = []
  const next = async (first: number, waits: boolean) => {
    const f = file(folder, first)
    files.push(f)
    await expect.poll(() => f.said.length).toBe(1)
    expect(f.said[0]!.startsWith('waits for ')).toBe(waits)
    return f
  }
  try {
    const [running, , waiting] = [await next(0, false), await next(0, false), await next(0, true)]
    // Two are still at work when it comes: it goes before the one that waits, and counts among the places.
    const night = await next(1, false), more = await next(1, true)
    running.child.stdin.write('over\n')
    await expect.poll(() => fs.readdirSync(folder)).toHaveLength(4)
    await new Promise((r) => setTimeout(r, 1200))
    expect([waiting.said.length, more.said.length]).toEqual([1, 1])
    night.child.stdin.write('over\n')
    await waiting.is([waiting.said[0]!, 'has'])
    expect(more.said).toHaveLength(1)
  } finally { for (const f of files) f.child.kill('SIGKILL') }
})

test('no line: with no places set, or where the folder cannot be used, a file begins at once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'places-')), blocked = path.join(dir, 'a file')
  fs.writeFileSync(blocked, '')
  let waited = 0
  for (const how of [{ folder: path.join(dir, 'none'), places: 0 }, { folder: blocked, places: 1 }]) (await browserPlace({ ...how, wait: () => waited++ }))()
  expect(waited).toBe(0)
  expect(fs.existsSync(path.join(dir, 'none'))).toBe(false)
})

test('half of the cores have a place, a quarter when the computer is overloaded, never fewer than two', () => {
  const cores = os.availableParallelism()
  expect([placesAt(0), placesAt(2 * cores), placesAt(2 * cores + 1)]).toEqual([2, 2, 4].map((part) => Math.max(2, Math.floor(cores / part))))
})
