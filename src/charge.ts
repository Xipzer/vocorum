// Whether this hub is the one in charge, when another computer can take over from it.
//
// Another program on this computer (a unit of its own, so that a new release of the hub finds a
// permission that still holds) asks the other computers and keeps the permission in a file,
// permit.json. It ends by itself. This side only reads it, before each commit: a hub that
// was cut off, or slept, stops writing without anybody telling it to.
//
// Without `in-charge.json` in the hub's folder nobody can take over, and nothing here does anything.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeRefused, writesOnlyWhile } from 'discord-digital-twin/src/may-write'
import type { HubPaths } from './config.ts'
import { rehearsal } from './rehearsal.ts'

type Moment = { up?: number; wall: number; host?: number; boot: string }
type Permit = { began: Moment | null; lasts: number; why: string; holder?: string | null; epoch: number }

/** For good (moved.ts): what is sent here never comes to be taken, so it is refused and not waited for. */
export const MOVED = 'Your hub is on another computer now.'
/** For a moment (moved.ts): it saves for the last time, and what is sent meanwhile is sent again, there or here. */
export const MOVES = 'Your hub is moving to another computer.'
export const OTHER = 'Another computer runs the hub now. This one keeps what it has and takes nothing new.'
export const NOBODY = 'This computer cannot reach the others, so it cannot tell whether one of them runs the hub now. It shows what it has and takes nothing new.'

// A computer that slept may find any one of its clocks standing still.
const RTC = '/sys/class/rtc/rtc0/since_epoch'
// Reading that one asks Windows and takes 0.4 ms.
const RTC_EVERY_MS = 250

const text = (file: string) => {
  try {
    return fs.readFileSync(file, 'utf8').trim()
  } catch {
    return null
  }
}

export class Charge {
  private readonly file: string
  private readonly boot = text('/proc/sys/kernel/random/boot_id')
  private host: { at: number; value: number } | null = null

  constructor(folder: string, private readonly said = '') {
    this.file = path.join(folder, 'permit.json')
  }

  static of(paths: Pick<HubPaths, 'root'>): Charge | null {
    const said = path.join(paths.root, 'in-charge.json')
    if (rehearsal() || !fs.existsSync(said)) return null
    // One that cannot be read stops the start: it is not the same as none.
    const { folder } = JSON.parse(fs.readFileSync(said, 'utf8')) as { folder: string }
    return new Charge(folder.replace(/^~(?=\/)/, os.homedir()), said)
  }

  now(): Moment {
    const up = text('/proc/uptime')
    if (!this.host || Math.abs(performance.now() - this.host.at) > RTC_EVERY_MS) {
      const read = text(RTC)
      this.host = read === null ? null : { at: performance.now(), value: Number(read) }
    }
    return { wall: Date.now() / 1000, boot: this.boot ?? '', ...(up && { up: Number(up.split(' ')[0]) }), ...(this.host && { host: this.host.value }) }
  }

  permit(): Permit | null {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8')) as Permit
    } catch {
      return null
    }
  }

  // Why it may not write, or null. The most time that may have passed counts.
  refused(): string | null {
    const permit = this.permit()
    if (!permit?.began) return permit?.why === 'other' ? OTHER : NOBODY
    const { began } = permit
    const now = this.now()
    const passed = began.boot !== now.boot ? Infinity
      : Math.max(...(['up', 'wall', 'host'] as const).flatMap((clock) => began[clock] !== undefined && now[clock] !== undefined ? [now[clock]! - began[clock]!] : []))
    return passed >= 0 && passed < permit.lasts ? null : NOBODY
  }

  // What an app goes by when it looks for the hub that is in charge: the one with the highest number that says so.
  standing() {
    return { epoch: this.permit()?.epoch ?? 0, in_charge: this.refused() === null }
  }

  // Where else this hub may run. Read anew: an address can change while the hub runs.
  others(): Array<{ address: string; port: number }> {
    const { others = [] } = JSON.parse(fs.readFileSync(this.said, 'utf8')) as { others?: Array<{ address: string; port: number }> }
    return others.map(({ address, port }) => ({ address, port }))
  }

  // From here every commit asks. The start's own steps before the port opens keep what is already here in order.
  guard() {
    writesOnlyWhile(() => this.refused())
    return () => writesOnlyWhile(null)
  }

  // The rest of the start writes and tells others: it waits. The port is open, so he can read meanwhile.
  async permitted() {
    for (let said = false; writeRefused(); said = true) {
      if (!said) console.log(`[charge] ${writeRefused()}`)
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
}
