// OpenCode listens on one fixed port. Another person's OpenCode on this computer or another program may hold it, and
// Windows reserves whole ranges, other ones after each restart. Kimaki then ends at every start, with the reason in its
// log alone. OpenCode is given a free port here, by the command that this message names.

import fs from 'node:fs'
import { agentUpdating } from './agent-update.ts'
import { loadConfig, type HubConfig, type HubPaths } from './config.ts'
import { awayHere, connecting } from './connect-machine.ts'
import { portTaken, takeOtherPort } from './opencode-free-port.ts'

const CHECK_MS = 30_000

/** Gives OpenCode another port when this computer's agent cannot start for that reason. Null: nothing to do. */
export async function otherPort(config: HubConfig, paths: HubPaths): Promise<{ from: number; to: number } | null> {
  const from = await portTaken(paths)
  if (!from || !(await awayHere(config, paths, fs.readdirSync(paths.root).filter((name) => name.endsWith('.env')).map((name) => name.slice(0, -4))))) return null
  return takeOtherPort(paths, from)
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
