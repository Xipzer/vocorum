// Linux ends one program when the memory runs out. systemd then stops the whole service or scope that program was in: one heavy
// command of one agent ended OpenCode and every agent beside it, one film the hub. And where systemd-oomd watches (Ubuntu's
// desktop), the hub and its agent are ended last. Talk is never swapped out. Said beside the units, so one the person wrote stays as it is.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { HubPaths } from './config.ts'
import { serviceName, systemdFile } from './platform.ts'
import { writeWhole } from './whole-file.ts'

const run = promisify(execFile)

const NAME = '40-vocorum.conf'
const besideUnit = (name: string) => path.join(`${systemdFile(name)}.d`, NAME)
/** The scope Kimaki gives OpenCode, whatever its number. */
const SCOPE = () => path.join(path.dirname(systemdFile('any')), 'kimaki-opencode-.scope.d', NAME)
const others = (kind: string, last = '') => `# Written by Vocorum: one program ended for its memory does not take the others with it.\n[${kind}]\nOOMPolicy=continue\n${last}`

/** Talk holds its models only while there is memory to spare (talk/rest.ts). Swapped out meanwhile, a first word after an hour
 *  came after 24 s, where they load anew in 7. */
const stays = (unit: string) => (/^ExecStart=.* talk run$/m.test(fs.readFileSync(systemdFile(unit), 'utf8')) ? 'MemorySwapMax=0\n' : '')

/** Beside this unit, and beside OpenCode's scope. systemd takes it at its next daemon-reload, for what runs already too. Whether anything was written. */
export function goesOnBeside(unit: string): boolean {
  const missing = [{ file: besideUnit(unit), text: others('Service', `ManagedOOMPreference=avoid\n${stays(unit)}`) }, { file: SCOPE(), text: others('Scope') }].filter(({ file, text }) => !fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text)
  for (const { file, text } of missing) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    writeWhole(file, text)
  }
  return missing.length > 0
}

/** What an earlier version set up: the hub's unit, and its agents', whose secrets lie in its folder. Only by a hub that runs as that service. */
export async function othersStay(paths: HubPaths, { group = () => fs.readFileSync('/proc/self/cgroup', 'utf8'), exec = async (...args: string[]) => void (await run('systemctl', ['--user', ...args], { timeout: 30_000 })) } = {}): Promise<void> {
  const hub = serviceName(paths)
  if (process.platform !== 'linux' || !group().trimEnd().endsWith(`/${hub}.service`)) return
  const secrets = (text: string) => [...text.matchAll(/^EnvironmentFile=-?(.+)$/gm)].map((m) => path.dirname(m[1]!.trim().replace(/^%h(?=\/)/, os.homedir())))
  const its = (name: string) => name === hub || secrets(fs.readFileSync(systemdFile(name), 'utf8')).some((dir) => dir === paths.root || dir.startsWith(`${paths.root}/`))
  const units = fs.readdirSync(path.dirname(systemdFile(hub))).filter((file) => file.endsWith('.service')).map((file) => file.slice(0, -'.service'.length)).filter((name) => fs.existsSync(systemdFile(name)) && its(name))
  if (units.map(goesOnBeside).includes(true)) await exec('daemon-reload')
}

/** Goes with the unit; OpenCode's with the last one. */
export function noMoreBeside(unit: string) {
  const drop = (file: string) => {
    fs.rmSync(file, { force: true })
    try { fs.rmdirSync(path.dirname(file)) } catch { /* something of the person's is in it, or it was never there */ }
  }
  drop(besideUnit(unit))
  if (!fs.readdirSync(path.dirname(systemdFile(unit))).some((dir) => dir.endsWith('.service.d') && fs.existsSync(path.join(path.dirname(systemdFile(unit)), dir, NAME)))) drop(SCOPE())
}
