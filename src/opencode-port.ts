// OpenCode listens on one fixed port. Another person's OpenCode on this computer or another program may hold it, and
// Windows reserves whole ranges, other ones after each restart. Kimaki then ends at every start, with the reason in its
// log alone. OpenCode is given a free port here, by the command that this message names.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { agentUpdating } from './agent-update.ts'
import { loadConfig, type HubConfig, type HubPaths } from './config.ts'
import { awayHere, connecting } from './connect-machine.ts'
import { opencodeCommand, portFree } from './kimaki-setup.ts'
import { startAgentsAgain } from './platform.ts'

const CONNECTED = 'connected to OpenCode'
const TAKEN = /^[|│ ]*Error: Managed service port (\d+) on \S+ is already in use/gm
const TAIL = 64 * 1024
const CHECK_MS = 30_000
// A Kimaki that cannot start tries again every 10 s, or has just ended.
const RECENT_MS = 2 * 60_000

function tail(file: string): string {
  const fd = fs.openSync(file, 'r')
  try {
    const size = fs.fstatSync(fd).size
    const text = Buffer.alloc(Math.min(size, TAIL))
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

/** Gives OpenCode another port when this computer's agent cannot start for that reason. Null: nothing to do. */
export async function otherPort(config: HubConfig, paths: HubPaths): Promise<{ from: number; to: number } | null> {
  const log = path.join(paths.root, 'kimaki.log')
  if (!fs.existsSync(log) || Date.now() - fs.statSync(log).mtimeMs > RECENT_MS) return null
  const from = portInTheWay(tail(log))
  // Another one is set already, and Kimaki has not started with it yet.
  if (!from || (chosenPort() ?? from) !== from || (await portFree(from))) return null
  if (!(await awayHere(config, paths, fs.readdirSync(paths.root).filter((name) => name.endsWith('.env')).map((name) => name.slice(0, -4))))) return null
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

export function watchPort(paths: HubPaths): NodeJS.Timeout {
  return setInterval(() => {
    const config = loadConfig(paths)
    if (!config || connecting(paths) || agentUpdating(paths)) return
    void otherPort(config, paths).then((moved) => {
      if (moved) console.log(`vocorum: port ${moved.from} is held by another program, so OpenCode uses ${moved.to} now`)
    }).catch((error: unknown) => console.warn(`vocorum: OpenCode got no other port (${(error as Error).message})`))
  }, CHECK_MS).unref()
}
