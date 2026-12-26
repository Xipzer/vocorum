import fs from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import { onFlushed, settled } from 'discord-digital-twin/src/log-sync'
import { watchFlushes, watchLoop } from '../src/loop-held.ts'
import { startTestHub } from './helpers.ts'

afterEach(() => void vi.restoreAllMocks())

test('a thread that is held is written down once, with how much of it was work', async () => {
  const lines: string[] = [], stop = watchLoop((line) => void lines.push(line))
  const said = () => lines.map((line) => /held (\d+) ms, (\d+) of it at work$/.exec(line)!.slice(1).map(Number))
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 900)
    await vi.waitFor(() => expect(lines).toHaveLength(1))
    const [[waited, idle]] = said() as [[number, number]]
    expect(waited).toBeGreaterThan(600)
    expect(idle).toBeLessThan(waited / 2)
    for (const until = performance.now() + 900; performance.now() < until;);
    await vi.waitFor(() => expect(lines).toHaveLength(2))
    expect(said()[1]![0]).toBeGreaterThan(600)
    expect(said()[1]![1]).toBeGreaterThan(idle)
  } finally {
    stop()
  }
})

test('a flush that took a second is written down, and now and then how long they take as a rule', async () => {
  const t = await startTestHub(), lines: string[] = [], stop = watchFlushes((line) => void lines.push(line), 2000)
  const flush = fs.fdatasync
  try {
    const write = (n: number) => t.hub.store.db.execute(`CREATE TABLE more_${n} (n INTEGER)`)
    for (let n = 0; n < 3; n++) {
      await write(n)
      await settled()
    }
    vi.spyOn(fs, 'fdatasync').mockImplementation(((fd: number, done: (error: Error | null) => void) => void setTimeout(() => flush(fd, done), 1100)) as typeof fs.fdatasync)
    await write(3)
    await settled()
    const slow = lines.find((line) => line.includes('a flush took'))
    expect(Number(/^\[disk\] hub\.db: a flush took (\d+) ms$/.exec(slow ?? '')?.[1])).toBeGreaterThanOrEqual(1090)
    await vi.waitFor(() => expect(lines.some((line) => /^\[disk\] hub\.db: \d+ flushes, half under \d+ ms, 99 in 100 under \d+, longest \d{4}$/.test(line))).toBe(true), 4000)
  } finally {
    stop()
    await t.cleanup()
  }
}, 30_000)

test('a listener that fails is not taken for a disk that refused: the hub goes on saving', async () => {
  const t = await startTestHub()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const stop = onFlushed(() => { throw new Error('the log is full') })
  try {
    await t.hub.store.db.execute('CREATE TABLE more (n INTEGER)')
    await settled()
    await t.hub.store.db.execute('INSERT INTO more VALUES (1)')
    await settled()
  } finally {
    stop()
    await t.cleanup()
  }
}, 30_000)
