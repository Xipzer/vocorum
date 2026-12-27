// Whether this computer has memory to spare, for a program that can give its own back (Talk). By what the system says of
// all programs together, not by a list of them. 'plenty': by a good margin. 'none': somebody needs it now.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import { promisify } from 'node:util'

const run = promisify(execFile)
export type Room = 'plenty' | 'some' | 'none'

const GB = 1024 ** 3
/** `free`: what a program could have without another one being pushed out. `waits`: the share of the last ten seconds in
 *  which somebody waited for memory, in percent. `fell`: how much of it was taken since one began to look. A small computer
 *  has little to spare all day long: that alone is not somebody who needs it now. */
export function roomOf({ free, all, waits = 0, fell = 0 }: { free: number; all: number; waits?: number; fell?: number }): Room {
  const little = Math.max(0.15 * all, 1.2 * GB)
  if (free < little / 2 || (free < little && fell > 0.25 * GB) || (waits > 5 && free < 0.25 * all)) return 'none'
  return free > Math.max(0.25 * all, 2 * GB) ? 'plenty' : 'some'
}

export function readMemory(meminfo: string, pressure = ''): Parameters<typeof roomOf>[0] | null {
  const kb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(meminfo)?.[1] ?? NaN) * 1024
  const free = kb('MemAvailable'), all = kb('MemTotal')
  return free >= 0 && all > 0 ? { free, all, waits: Number(/^some avg10=([\d.]+)/m.exec(pressure)?.[1] ?? 0) } : null
}

/** How much less there is than at most since one began to look. `anew`: one begins now, since what was taken was one's own. */
export function falls() {
  let most = 0
  return (free: number, anew = false) => {
    if (anew || free > most) most = free
    return most - free
  }
}

/** What a program says, or nothing where it does not run: short of memory none can be started, which throws at once. */
const said = async (program: string, ...args: string[]) => {
  try {
    return (await run(program, args, { timeout: 5000, windowsHide: true })).stdout
  } catch {
    return ''
  }
}
const text = (file: string) => { try { return fs.readFileSync(file, 'utf8') } catch { return '' } }

/** For a look every second: two small files of the kernel's own on Linux, a program of a millisecond on a Mac. */
export async function memoryRoom(fallen: (free: number) => number = () => 0, platform: string = process.platform): Promise<Room> {
  if (platform === 'linux') {
    const now = readMemory(text('/proc/meminfo'), text('/proc/pressure/memory'))
    return now ? roomOf({ ...now, fell: fallen(now.free) }) : 'some'
  }
  if (platform === 'win32') {
    const free = os.freemem()
    return roomOf({ free, all: os.totalmem(), fell: fallen(free) })
  }
  if (platform !== 'darwin') return 'some'
  // 1: normal, 2: warning, 4: critical; and how much is free, in percent.
  const [level, percent] = (await said('/usr/sbin/sysctl', '-n', 'kern.memorystatus_vm_pressure_level', 'kern.memorystatus_level')).trim().split(/\s+/).map(Number)
  if (!level || percent === undefined) return 'some'
  return level > 1 ? 'none' : percent > 25 ? 'plenty' : 'some'
}

export const BATTERY_MS = process.platform === 'win32' ? 5 * 60_000 : 30_000
/** It runs on its battery, so nothing is kept only for speed. */
export async function onBattery(platform: string = process.platform, power = '/sys/class/power_supply'): Promise<boolean> {
  if (platform === 'darwin') return (await said('/usr/bin/pmset', '-g', 'batt')).includes("'Battery Power'")
  // 1: it gives, and nothing charges it. PowerShell takes a second for it, so it is asked seldom (BATTERY_MS).
  if (platform === 'win32') return (await said('powershell.exe', '-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_Battery).BatteryStatus')).trim() === '1'
  try {
    // A mouse has a battery too: that one is not the system's.
    return fs.readdirSync(power).some((name) => text(`${power}/${name}/type`).trim() === 'Battery' && text(`${power}/${name}/scope`).trim() !== 'Device' && text(`${power}/${name}/status`).trim() === 'Discharging')
  } catch {
    return false
  }
}
