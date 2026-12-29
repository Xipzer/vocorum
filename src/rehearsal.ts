// A rehearsal: a hub started on a copy of a hub's data, to try a version or a piece of work. The copy
// brings the real hub's settings and people, so it says what it is with VOCORUM_REHEARSAL=1. It then
// answers on its own port on this computer and does nothing outside its folder:
//
//   what the settings would start    config.ts reads them without the private listener, the public
//                                    address, updates, shared services and alarms (quiet)
//   what this computer runs          no service is asked or changed, no agents' folders are read
//                                    (quietEnvironment), no job of its own is started: updates,
//                                    imports, agents (discord/local.ts detach)
//   what is sent                     no push, no schedule or reminder, no Discord sign-in
//   where it answers                 never on the real hub's port (portTaken)
//
// A version that belongs to one hub's data starts on other data only as a rehearsal (foreignData).

import fs from 'node:fs'
import path from 'node:path'

const said = () => (process.env['VOCORUM_REHEARSAL'] ?? '').split(',').filter((part) => part && part !== '0')

export const rehearsal = () => said().length > 0
// Schedules can be the very thing that is tried: VOCORUM_REHEARSAL=schedules lets them run in the copy.
export const schedulesRun = () => !rehearsal() || said().includes('schedules')

export const REHEARSAL_REFUSES = 'This hub runs on a copy of the data, to try something. Only the real hub does this.'

const QUIETED = ['privateListener', 'copyAlerts', 'sharedServices', 'publicUrl', 'updates', 'passes', 'connect']

export function quiet<T extends { publicUrl?: unknown; updates?: unknown }>(config: T): T {
  const { privateListener: _p, copyAlerts: _c, sharedServices: _s, passes: _q, connect: _n, ...rest } = config as T & Record<string, unknown>
  return { ...rest, connect: null, publicUrl: null, updates: 'off' } as unknown as T
}

// What is saved while the word is set, by a command in a shell where it was left as well: what `quiet` left out stays
// as it is in the file, or one such command would take a real hub off its address for good.
export function unquiet<T extends object>(config: T, file: object): T {
  const kept = Object.fromEntries(QUIETED.filter((key) => key in file).map((key) => [key, (file as Record<string, unknown>)[key]]))
  return { ...Object.fromEntries(Object.entries(config).filter(([key]) => !QUIETED.includes(key))), ...kept } as T
}

export function quietEnvironment(root: string) {
  const nothing = process.platform === 'win32' ? 'false' : '/bin/false'
  Object.assign(process.env, { VOCORUM_SYSTEMCTL: nothing, VOCORUM_JOURNALCTL: nothing, VOCORUM_KIMAKI_DIRS: path.join(root, 'none'), VOCORUM_PREVIEW_FETCH: 'off' })
}

// Why this version does not start on the data in `root`, or null. `owner`: the data its folder belongs to.
export function foreignData(owner: string | null | undefined, root: string): string | null {
  const real = (dir: string) => { try { return fs.realpathSync(dir) } catch { return path.resolve(dir) } }
  if (!owner) return null
  const own = real(owner) === real(root)
  if (own && rehearsal()) return `${root} is the real hub's data. VOCORUM_REHEARSAL is for a copy: take it out of the environment, or name the copy with VOCORUM_DIR.`
  if (own || rehearsal()) return null
  return `This version belongs to the hub in ${owner}, and was started on the data in ${root}. To try something on a copy, start it with VOCORUM_REHEARSAL=1: it then installs, sends and posts nothing.`
}

// Why a copy does not start on this port, or null: it is the one of the hub in `owner`. That hub restarts many times a
// day, and a copy that answers there meanwhile gets what its agents write, and keeps it from starting again.
export function portTaken(owner: string, root: string, port: number): string | null {
  if (!rehearsal() || !port || path.resolve(owner) === path.resolve(root)) return null
  let real: unknown
  try { real = JSON.parse(fs.readFileSync(path.join(owner, 'config.json'), 'utf8')).port } catch { return null }
  return real === port ? `Port ${port} is the one of the hub in ${owner}. Give this copy another "port" in ${path.join(root, 'config.json')}; 0 takes any that is free.` : null
}
