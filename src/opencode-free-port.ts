// The port of this computer's OpenCode: whether another program holds it (opencode-port.ts says when that is), and a free one.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { HubPaths } from './config.ts'
import { opencodeCommand, portFree } from './kimaki-setup.ts'
import { oldInLog, type OldOpencode } from './opencode-old.ts'
import { startAgentsAgain } from './platform.ts'

const CONNECTED = 'connected to OpenCode'
const TAKEN = /^[|│ ]*Error: Managed service port (\d+) on \S+ is already in use/gm
const TAIL = 64 * 1024
// A Kimaki that cannot start tries again every 10 s, or has just ended.
const RECENT_MS = 2 * 60_000

function tail(file: string, from = 0): string {
  const fd = fs.openSync(file, 'r')
  try {
    const size = fs.fstatSync(fd).size
    const text = Buffer.alloc(Math.min(size - from, TAIL))
    return text.toString('utf8', 0, fs.readSync(fd, text, 0, text.length, size - text.length))
  } finally {
    fs.closeSync(fd)
  }
}

/** The port that kept Kimaki from its last start, by its log. */
export const portInTheWay = (log: string): number | null => Number([...log.slice(log.lastIndexOf(CONNECTED) + 1).matchAll(TAKEN)].at(-1)?.[1]) || null

function chosenPort(): number | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(process.env['XDG_CONFIG_HOME'] || path.join(os.homedir(), '.config'), 'opencode', 'service.json'), 'utf8')).port ?? null
  } catch {
    return null
  }
}

function lately(paths: HubPaths): string {
  const log = path.join(paths.root, 'kimaki.log')
  return !fs.existsSync(log) || Date.now() - fs.statSync(log).mtimeMs > RECENT_MS ? '' : tail(log)
}

export const logSize = (paths: HubPaths): number => fs.statSync(path.join(paths.root, 'kimaki.log'), { throwIfNoEntry: false })?.size ?? 0

/** Null: that is not why this computer's agent did not start. `from`: how long the log was before this try, as the last one may have ended so too. */
export function oldOpencode(paths: HubPaths, from: number): OldOpencode | null {
  const size = logSize(paths)
  return size === 0 ? null : oldInLog(tail(path.join(paths.root, 'kimaki.log'), size >= from ? from : 0), CONNECTED)
}

/** The port that keeps this computer's agent from starting now. */
export async function portTaken(paths: HubPaths): Promise<number | null> {
  const from = portInTheWay(lately(paths))
  // Another one is set already, and Kimaki has not started with it yet.
  return !from || (chosenPort() ?? from) !== from || (await portFree(from)) ? null : from
}

export async function takeOtherPort(paths: HubPaths, from: number): Promise<{ from: number; to: number } | null> {
  const opencode = await opencodeCommand(paths)
  if (!opencode) return null
  // Below 32768, where systems hand out ports by themselves.
  let to = from
  for (let i = 0; i < 50 && (to === from || !(await portFree(to))); i++) to = 20_000 + Math.floor(Math.random() * 10_000)
  if (!(await portFree(to))) throw new Error('no port can be opened on this computer')
  await promisify(execFile)(opencode, ['service', 'set', 'port', String(to)], { timeout: 30_000, windowsHide: true })
  // A service manager starts it again by itself.
  await startAgentsAgain(paths.root)
  return { from, to }
}
