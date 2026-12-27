// Whether there is memory to spare (src/memory-room.ts), and room on the graphics card (src/talk-best.ts watchCard).

import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, vi } from 'vitest'
import { falls, memoryRoom, onBattery, readMemory, roomOf } from '../src/memory-room.ts'
import { roomOnCard, watchCard } from '../src/talk-best.ts'

const GB = 1024 ** 3

test('plenty, some or none: by the share that is free, and by whether others wait for it already', () => {
  const of = (all: number, free: number, waits = 0, fell = 0) => roomOf({ all: all * GB, free: free * GB, waits, fell: fell * GB })
  expect([of(8, 4), of(8, 1.9), of(8, 0.5)]).toEqual(['plenty', 'some', 'none'])
  expect([of(64, 20), of(64, 12), of(64, 4)]).toEqual(['plenty', 'some', 'none'])
  // Little, as it is all day long; and little because somebody just took it.
  expect([of(8, 1.1), of(8, 1.1, 0, 0.5), of(8, 4, 0, 3)]).toEqual(['some', 'none', 'plenty'])
  // On 4 GB it is never plenty beside a system and a browser.
  expect(of(4, 2)).toBe('some')
  // Waiting with much of it free is the disk's fault, not that of the memory.
  expect([of(8, 1.9, 8), of(64, 30, 8)]).toEqual(['none', 'plenty'])
})

test('it reads what the kernel says; what it cannot read is not taken for room', async () => {
  expect(readMemory('MemTotal:       8000000 kB\nMemFree:  1 kB\nMemAvailable:   4000000 kB\n', 'some avg10=7.25 avg60=0.00 avg300=0.00 total=1\nfull avg10=1.00')).toEqual({ all: 8000000 * 1024, free: 4000000 * 1024, waits: 7.25 })
  expect(readMemory('')).toBeNull()
  expect(await memoryRoom(undefined, 'freebsd')).toBe('some')
  expect(['plenty', 'some', 'none']).toContain(await memoryRoom(undefined, 'win32'))
  if (process.platform === 'linux') expect(['plenty', 'some', 'none']).toContain(await memoryRoom())
})

test('what was taken counts from when one began to look, and anew after what was its own', () => {
  const fallen = falls()
  expect([fallen(8), fallen(7), fallen(9), fallen(5), fallen(5, true), fallen(4)]).toEqual([0, 1, 0, 4, 0, 1])
})

test('on its battery: the computer itself, not its mouse', async () => {
  const power = fs.mkdtempSync(path.join(os.tmpdir(), 'power-'))
  const has = (name: string, files: Record<string, string>) => { fs.mkdirSync(path.join(power, name), { recursive: true }); for (const [file, says] of Object.entries(files)) fs.writeFileSync(path.join(power, name, file), `${says}\n`) }
  has('mouse', { type: 'Battery', scope: 'Device', status: 'Discharging' })
  has('BAT0', { type: 'Battery', status: 'Charging' })
  expect(await onBattery('linux', power)).toBe(false)
  has('BAT0', { status: 'Discharging' })
  expect(await onBattery('linux', power)).toBe(true)
  fs.rmSync(power, { recursive: true })
  expect(await onBattery('linux', power)).toBe(false)
})

test('little on the card is somebody else\'s need only where it was more: Best fills a small one by itself', () => {
  const card = (totalMb: number, freeMb: number, fell = 0) => roomOnCard({ totalMb, freeMb, fell })
  expect([card(12282, 3547), card(12282, 1500), card(12282, 1100), card(12282, 1100, 400), card(4096, 200), card(4096, 200, 600)]).toEqual(['plenty', 'some', 'some', 'none', 'some', 'none'])
})

function tools() {
  const made: Array<EventEmitter & { stdout: EventEmitter; killed: boolean }> = []
  const watch = watchCard(() => {
    const tool = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), killed: false, kill() { tool.killed = true } })
    made.push(tool)
    return tool as unknown as ChildProcess
  })
  return { made, watch, says: (text: string) => made.at(-1)!.stdout.emit('data', text) }
}

test('the card: one tool says it again and again while somebody asks, always of the largest card, and ends when nobody does', async () => {
  vi.useFakeTimers()
  const { made, watch, says } = tools()
  expect(watch.room()).toBe('some')
  // Two cards, whose lines come in pieces.
  says('0, Small, 2048, 100\n')
  says('1, Large, 122')
  says('82, 9000\n')
  expect(watch.room()).toBe('plenty')
  says('0, Small, 2048, 100\n')
  expect([watch.room(), made.length]).toEqual(['plenty', 1])
  says('1, Large, 12282, 400\n')
  expect([watch.room(true), watch.room()]).toEqual(['some', 'some'])
  says('1, Large, 12282, 900\n')
  watch.room()
  says('1, Large, 12282, 500\n')
  expect(watch.room()).toBe('none')
  await vi.advanceTimersByTimeAsync(4000)
  expect(made[0]!.killed).toBe(false)
  await vi.advanceTimersByTimeAsync(1000)
  expect(made[0]!.killed).toBe(true)
  watch.room()
  expect(made).toHaveLength(2)
  watch.stop()
  expect(made[1]!.killed).toBe(true)
  vi.useRealTimers()
})

test('a tool that ends, or that cannot be started, is tried again after half a minute; until then the room is not known', async () => {
  vi.useFakeTimers()
  const { made, watch } = tools()
  watch.room()
  made[0]!.emit('error', new Error('ENOENT'))
  await vi.advanceTimersByTimeAsync(29_000)
  expect([watch.room(), made.length]).toEqual(['some', 1])
  await vi.advanceTimersByTimeAsync(1000)
  expect([watch.room(), made.length]).toEqual(['some', 2])
  watch.stop()
  let tries = 0
  const none = watchCard(() => { tries++; throw new Error('spawn ENOMEM') })
  expect([none.room(), none.room(), tries]).toEqual(['some', 'some', 1])
  none.stop()
  vi.useRealTimers()
})
