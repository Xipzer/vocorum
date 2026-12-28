// What makes a file of a new UI bundle from the one an app has (ui-difference.mjs): made as the bundle comes out for the ones
// the devices have (ui-bundles.ts), else when the first app asks for it, by a program of its own, and kept, since the others
// ask for the same. An app takes nothing on its word: it checks what comes
// out of it as it checks a whole file.

import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const PROGRAM = path.resolve(import.meta.dirname, '../src/ui-difference.mjs')
/** What all of them may take of the disk. */
const ROOM = 32e6
/** So many wait for their turn: more are asked for by nobody who only wants to be up to date. */
const MOST = 16

/** A file and the sha256 of what is in it, unpacked where it ends in .br. */
export type Side = { file: string; sum: string }

export class UiDifferences {
  private readonly making = new Map<string, Promise<void>>()
  private last = Promise.resolve()
  private running: ChildProcess | undefined
  private over = false

  // patience: how long an app waits for one that is being made. On a weak line it comes sooner than the whole file even so.
  constructor(private readonly dir: string, private readonly patience = 2000) {}

  private into(from: Side, to: Side) {
    return path.join(this.dir, `${from.sum}-${to.sum}.br`)
  }

  /** Makes it, unless it is there or as many wait already. It ends when that is over. */
  async make(from: Side, to: Side, most: number): Promise<void> {
    const into = this.into(from, to)
    let making = this.making.get(into)
    if (!making && !fs.existsSync(into)) {
      if (this.making.size >= MOST) return
      // One at a time: a hub may run on a small computer.
      making = this.last = this.last
        .then(() => (this.over ? undefined : this.run({ from, to, into, most, room: ROOM })))
        .catch((error: Error) => console.error(`[ui] no difference is made: ${error.message}`))
        .finally(() => this.making.delete(into))
      this.making.set(into, making)
    }
    await making
  }

  /** The file it is in, packed. Null: it is not made yet, or not smaller than `most` bytes. */
  async between(from: Side, to: Side, most: number): Promise<{ file: string; size: number } | null> {
    const into = this.into(from, to)
    await Promise.race([this.make(from, to, most), new Promise((resolve) => setTimeout(resolve, this.patience).unref())])
    const size = fs.statSync(into, { throwIfNoEntry: false })?.size
    return size ? { file: into, size } : null
  }

  // The memory it takes, a hundred MB, is given back as it ends: a thread's stays with the hub.
  private run(job: { from: Side; to: Side; into: string; most: number; room: number }): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = this.running = spawn(process.execPath, [PROGRAM, JSON.stringify(job)], { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true, timeout: 60_000 })
      child.unref()
      child.on('error', reject)
      child.on('close', () => resolve())
    })
  }

  /** Ends the one being made; those that wait behind it do not begin. */
  stop() {
    this.over = true
    this.running?.kill()
  }
}
