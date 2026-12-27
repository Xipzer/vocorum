// The computer the hub runs on, as its devices need to know it while it does not answer: what it is called, and whether it is
// one that goes to sleep. A laptop shut on a desk is the usual reason then, and nothing is wrong; a computer that always
// runs and does not answer is one to look after.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { HubPaths } from './config.ts'
import { writeWhole } from './whole-file.ts'

export type HubComputer = { kind: 'Mac' | 'PC' | 'computer'; sleeps: boolean }

const run = promisify(execFile)
const LOOK_MS = 30_000
// A look that comes this much too late slept through its time: no work holds the hub up for so long.
const SLEPT_MS = 60_000
const REMEMBERED_MS = 30 * 86_400_000

/** Whether it has a battery to run on. A mouse and a phone have one too: those are for a device, not the computer. */
export async function isLaptop(platform = process.platform, power = '/sys/class/power_supply'): Promise<boolean> {
  if (platform === 'darwin') return run('pmset', ['-g', 'batt'], { timeout: 5000 }).then((r) => r.stdout.includes('InternalBattery'), () => false)
  if (platform !== 'linux') return false
  const says = (dir: string, file: string) => { try { return fs.readFileSync(path.join(power, dir, file), 'utf8').trim() } catch { return '' } }
  try {
    return fs.readdirSync(power).some((dir) => says(dir, 'type') === 'Battery' && says(dir, 'scope') !== 'Device')
  } catch {
    return false
  }
}

export class SleepWatch {
  private laptop = false
  private slept = 0
  private timer: NodeJS.Timeout | null = null
  private at = 0

  constructor(private readonly paths: HubPaths, private readonly now = Date.now) {}

  private get file() { return path.join(this.paths.root, 'slept.json') }

  async start() {
    // The folder can come from another computer (a backup, a move): that one's sleep says nothing of this.
    try {
      const { at, on } = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { at?: number; on?: string }
      if (on === os.hostname()) this.slept = Number(at) || 0
    } catch { /* it never did */ }
    this.at = this.now()
    this.timer = setInterval(() => this.look(), LOOK_MS)
    this.timer.unref()
    this.laptop = await isLaptop()
  }

  look() {
    const now = this.now(), late = now - this.at - LOOK_MS
    this.at = now
    if (late < SLEPT_MS) return
    this.slept = now
    try { writeWhole(this.file, JSON.stringify({ at: now, on: os.hostname() }), { made: true }) } catch (error) { console.error('[hub] that it slept was not noted:', error) }
  }

  says(platform: NodeJS.Platform = process.platform): HubComputer {
    return { kind: platform === 'darwin' ? 'Mac' : platform === 'win32' ? 'PC' : 'computer', sleeps: this.laptop || this.now() - this.slept < REMEMBERED_MS }
  }

  sleptIn(ms: number) {
    return this.now() - this.slept < ms
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
  }
}
