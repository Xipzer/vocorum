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
//
// A version that belongs to one hub's data starts on other data only as a rehearsal (foreignData).

import fs from 'node:fs'
import path from 'node:path'

const said = () => (process.env['VOCORUM_REHEARSAL'] ?? '').split(',').filter((part) => part && part !== '0')

export const rehearsal = () => said().length > 0
// Schedules can be the very thing that is tried: VOCORUM_REHEARSAL=schedules lets them run in the copy.
export const schedulesRun = () => !rehearsal() || said().includes('schedules')

export const REHEARSAL_REFUSES = 'This hub runs on a copy of the data, to try something. Only the real hub does this.'

export function quiet<T extends { publicUrl?: unknown; updates?: unknown }>(config: T): T {
  const { privateListener: _p, copyAlerts: _c, sharedServices: _s, ...rest } = config as T & Record<string, unknown>
  return { ...rest, publicUrl: null, updates: 'off' } as unknown as T
}

export function quietEnvironment(root: string) {
  const nothing = process.platform === 'win32' ? 'false' : '/bin/false'
  Object.assign(process.env, { VOCORUM_SYSTEMCTL: nothing, VOCORUM_JOURNALCTL: nothing, VOCORUM_KIMAKI_DIRS: path.join(root, 'none'), VOCORUM_PREVIEW_FETCH: 'off' })
}

// Why this version does not start on the data in `root`, or null. `owner`: the data its folder belongs to.
export function foreignData(owner: string | null | undefined, root: string): string | null {
  const real = (dir: string) => { try { return fs.realpathSync(dir) } catch { return path.resolve(dir) } }
  if (!owner || rehearsal() || real(owner) === real(root)) return null
  return `This version belongs to the hub in ${owner}, and was started on the data in ${root}. To try something on a copy, start it with VOCORUM_REHEARSAL=1: it then installs, sends and posts nothing.`
}
