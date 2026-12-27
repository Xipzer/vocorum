// Linux ends one program when the memory runs out. systemd then stops the whole service or scope that program was in: one heavy
// command of one agent ended OpenCode and every agent beside it, one film the hub. And where systemd-oomd watches (Ubuntu's
// desktop), the hub and its agent are ended last. Said beside the units, so one the person wrote stays as it is.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import type { HubPaths } from './config.ts'
import { agentServiceName, serviceName, systemdFile } from './platform.ts'

const run = promisify(execFile)

const others = (kind: string, last = '') => `# Written by Vocorum: one program ended for its memory does not take the others with it.\n[${kind}]\nOOMPolicy=continue\n${last}`

/** The file beside each unit of this hub that is there, and beside the scope Kimaki gives OpenCode. */
const beside = (paths: HubPaths) => {
  const unit = (name: string) => path.join(`${systemdFile(name)}.d`, '40-vocorum.conf')
  const [hub, ...agents] = [serviceName(paths), agentServiceName(paths), agentServiceName(paths, true)].filter((name) => fs.existsSync(systemdFile(name)))
  if (!hub) return []
  return [...[hub, ...agents].map((name) => ({ file: unit(name), text: others('Service', 'ManagedOOMPreference=avoid\n') })), { file: unit('kimaki-opencode-').replace('.service.d', '.scope.d'), text: others('Scope') }]
}

/** Told systemd once, and at once for what already runs. Only by a hub that runs as that service. */
export async function othersStay(paths: HubPaths, { group = () => fs.readFileSync('/proc/self/cgroup', 'utf8'), exec = async (...args: string[]) => void (await run('systemctl', ['--user', ...args], { timeout: 30_000 })) } = {}): Promise<void> {
  if (process.platform !== 'linux' || !group().trimEnd().endsWith(`/${serviceName(paths)}.service`)) return
  const missing = beside(paths).filter(({ file, text }) => !fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text)
  for (const { file, text } of missing) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  if (missing.length) await exec('daemon-reload')
}

/** Uninstall takes a unit's back with the unit; OpenCode's own with the last hub of this account. */
export function noMoreBeside(unit: string) {
  const dirs = [`${systemdFile(unit)}.d`]
  const folder = path.dirname(systemdFile(unit))
  if (!fs.readdirSync(folder).some((name) => /^vocorum.*\.service$/.test(name) && name !== `${unit}.service`)) dirs.push(path.join(folder, 'kimaki-opencode-.scope.d'))
  for (const dir of dirs) {
    fs.rmSync(path.join(dir, '40-vocorum.conf'), { force: true })
    try { fs.rmdirSync(dir) } catch { /* something of the person's is in it, or it was never there */ }
  }
}
