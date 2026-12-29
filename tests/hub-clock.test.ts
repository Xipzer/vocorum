// The hub's times on a device whose clock is wrong (web/src/hub-clock.ts).
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { heardHubTime, hubNow } from '../web/src/hub-clock.ts'
import { ahead, relative, timeLeft } from '../web/src/time-format.ts'

const MIN = 60_000, HOUR = 60 * MIN, HUB = Date.UTC(2026, 11, 4, 12)
let device = 0
const said = (at = HUB) => new Date(at).toUTCString()
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(HUB); heardHubTime(said(), 0) })
afterEach(() => { vi.useRealTimers() })
const wrongBy = (ms: number) => { device = HUB + ms; vi.setSystemTime(device); heardHubTime(said(), 40) }

for (const [name, by] of [['an hour ahead', HOUR], ['four minutes behind', -4 * MIN], ['an hour behind', -HOUR]] as const) test(`${name}, a device counts from the hub's time`, () => {
  wrongBy(by)
  expect(Math.abs(hubNow() - HUB)).toBeLessThan(1500)
  // A code of ten minutes, a message of now, and one of two hours ago.
  expect(timeLeft(HUB + 10 * MIN - hubNow())).toBe('10m')
  expect([relative(HUB), relative(HUB - 2 * HOUR), ahead(HUB + 3 * HOUR)]).toEqual(['just now', '2 h ago', 'in 3 h'])
})

test('a device that is right keeps its own clock, also on a slow line and when asleep in between', () => {
  for (const [late, took] of [[0, 20], [900, 950], [2500, 100], [-2500, 100], [30_000, 30_100], [2 * HOUR, 2 * HOUR]] as const) {
    vi.setSystemTime(HUB + late)
    heardHubTime(said(), took)
    expect(hubNow()).toBe(Date.now())
  }
})

test('the difference stands from answer to answer, and is gone once the clock is put right', () => {
  wrongBy(HOUR)
  const off = hubNow() - Date.now()
  for (const later of [300, 5_700, MIN]) {
    vi.setSystemTime(device + later)
    heardHubTime(said(HUB + later), 60)
    expect(hubNow() - Date.now()).toBe(off)
  }
  vi.setSystemTime(HUB + 2 * MIN)
  heardHubTime(said(HUB + 2 * MIN), 60)
  expect(hubNow()).toBe(Date.now())
})

test('a start without the hub counts on from what was known, so what he writes then stands after what waits already', async () => {
  const kept = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) })
  const start = async () => { vi.resetModules(); return await import('../web/src/hub-clock.ts') }
  try {
    const first = await start()
    vi.setSystemTime(HUB - HOUR)
    first.heardHubTime(said(), 40)
    const before = first.hubNow()
    vi.setSystemTime(HUB - HOUR + MIN)
    const next = await start()
    expect(next.hubNow() - before).toBe(MIN)
    // Put right since: nothing is kept any more.
    vi.setSystemTime(HUB + 2 * MIN)
    next.heardHubTime(said(HUB + 2 * MIN), 40)
    expect([next.hubNow() - Date.now(), kept.size]).toEqual([0, 0])
  } finally { vi.unstubAllGlobals() }
})

test('an answer that says no time changes nothing', () => {
  wrongBy(HOUR)
  const off = hubNow() - Date.now()
  for (const nothing of [null, '', 'soon']) heardHubTime(nothing, 10)
  expect(hubNow() - Date.now()).toBe(off)
})

test('how long something took here is measured by this device alone', () => {
  // One end by the hub's clock and one by the device's: on a device an hour ahead every message had waited an hour, and was sent again.
  const dir = path.resolve(import.meta.dirname, '../web/src')
  const mixed = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((name) => /\.tsx?$/.test(name)).filter((name) => /performance\.now\(\), \w+: hubNow\(\)/.test(fs.readFileSync(path.join(dir, name), 'utf8')))
  expect(mixed).toEqual([])
})
