// `vocorum kimaki setup <machine>`: a Kimaki on this machine that lives on the
// hub, next to (never instead of) a Kimaki on Discord. It gets its own bot
// token, its own data folder and its own lock port, so the two never answer
// for each other, and a service that stops cleanly.

import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { botEnv, readSecret, type HubConfig, type HubPaths } from './config.ts'
import { readEnv, startAgent, WINDOWS } from './platform.ts'
import { ADMIN_MACHINE } from './admin.ts'
import { TALK_MACHINE } from './talk-post.ts'

const run = promisify(execFile)

// What a hub Kimaki starts with besides its folders, unless the person said otherwise: coordinator
// mode off, so a message in a project channel starts its own thread, as on the hub's own machines.
const DEFAULT_ARGS = ['--coordinator', 'false']
const COORDINATOR = /^--coordinator(=|$)/

async function kimakiService(paths: HubPaths) {
  const { serviceName } = await import('./setup.ts')
  const hubUnit = serviceName(paths)
  return hubUnit === 'vocorum' ? 'kimaki-hub' : `kimaki-${hubUnit}`
}

// A hub Kimaki that an earlier version set up keeps the arguments it was started with. `vocorum
// setup` and an update bring its service to today's defaults and restart it once; a choice the person
// made (--coordinator in it) stays. Null: no hub Kimaki service on this computer.
export async function kimakiDefaults(
  paths: HubPaths,
  { platform = process.platform, run: exec = async (cmd: string, args: string[]) => void (await run(cmd, args)) }: { platform?: NodeJS.Platform; run?: (cmd: string, args: string[]) => Promise<void> } = {},
): Promise<{ changed: boolean; file: string } | null> {
  const name = await kimakiService(paths)
  if (platform === 'linux') {
    const file = path.join(os.homedir(), `.config/systemd/user/${name}.service`)
    if (!fs.existsSync(file)) return null
    const text = fs.readFileSync(file, 'utf8')
    const line = /^ExecStart=(.*)$/m.exec(text)
    if (!line || line[1]!.split(/\s+/).some((arg) => COORDINATOR.test(arg)) || !/ --data-dir \S+/.test(line[1]!)) return { changed: false, file }
    const start = line[1]!.replace(/( --data-dir \S+)/, `$1 ${DEFAULT_ARGS.join(' ')}`)
    fs.writeFileSync(file, text.replace(line[0], `ExecStart=${start}`))
    await exec('systemctl', ['--user', 'daemon-reload'])
    await exec('systemctl', ['--user', 'try-restart', name])
    return { changed: true, file }
  }
  if (platform === 'darwin') {
    const { launchdFile } = await import('./platform.ts')
    const file = launchdFile(name)
    if (!fs.existsSync(file)) return null
    const text = fs.readFileSync(file, 'utf8')
    const program = /<key>ProgramArguments<\/key><array>(.*?)<\/array>/s.exec(text)
    const args = [...(program?.[1] ?? '').matchAll(/<string>(.*?)<\/string>/gs)].map((m) => m[1]!)
    if (!program || args.some((arg) => COORDINATOR.test(arg)) || !args.includes('--data-dir')) return { changed: false, file }
    const at = /<string>--data-dir<\/string><string>.*?<\/string>/s.exec(program[1]!)
    if (!at) return { changed: false, file }
    const rewritten = program[0].replace(at[0], `${at[0]}${DEFAULT_ARGS.map((a) => `<string>${a}</string>`).join('')}`)
    fs.writeFileSync(file, text.replace(program[0], rewritten), { mode: 0o600 })
    await exec('launchctl', ['bootout', `gui/${process.getuid?.()}`, file]).catch(() => {})
    await exec('launchctl', ['bootstrap', `gui/${process.getuid?.()}`, file])
    return { changed: true, file }
  }
  return null
}

const portFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
  })

// Kimaki puts a small wrapper on PATH for its agents that pins KIMAKI_DATA_DIR to the
// Discord Kimaki's folder. Started through it, the hub Kimaki could open the Discord
// Kimaki's database. Use what the wrapper runs instead, without its environment.
export function resolveKimaki(file: string): string {
  let text = ''
  try {
    if (fs.statSync(file).size < 4096) text = fs.readFileSync(file, 'utf8')
  } catch {
    return file
  }
  if (!text.startsWith('#!/bin/sh') && !text.startsWith('#!/usr/bin/env sh')) return file
  const exec = /^exec\s+(.+?)\s+"\$@"\s*$/m.exec(text)
  if (!exec) {
    if (/KIMAKI_DATA_DIR/.test(text)) throw new Error(`${file} is a wrapper that sets KIMAKI_DATA_DIR. Pass the real Kimaki with --kimaki <path to kimaki/dist/cli.js>`)
    return file
  }
  return exec[1]!.replace(/'/g, '')
}

/** This computer's Kimaki: the one on PATH. Null: none. */
export async function findKimaki(): Promise<string | null> {
  return (await (WINDOWS ? run('where.exe', ['kimaki']) : run('sh', ['-c', 'command -v kimaki'])).then((r) => r.stdout.trim().split(/\r?\n/)[0]!.trim(), () => '')) || null
}

// A Kimaki given as its cli.js runs on this node.
function kimakiCommand(file: string): string[] {
  if (!file) throw new Error('No kimaki command found. Kimaki is the agent bot that answers in your channels: install it with npm install -g kimaki@latest (https://kimaki.dev), then run this again. Or pass --kimaki <path to kimaki>.')
  if (/\.m?js$/.test(file)) return [process.execPath, file]
  const resolved = resolveKimaki(file)
  return resolved === file ? [file] : resolved.split(/\s+/)
}

export type KimakiOptions = { machine: string; guilds: string[]; kimaki?: string; lockPort?: number; peerDataDir?: string; service: boolean; extraArgs: string[] }

export async function kimakiSetup(config: HubConfig, paths: HubPaths, options: KimakiOptions) {
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(options.machine)) throw new Error('Machine names are lower case letters, digits and dashes')
  // These names carry rights of their own on the hub: "talk" posts as the person who spoke in a talk room
  // (talk-post.ts), "admin" alone is in the Admin server (admin.ts). A Kimaki never takes them.
  if (options.machine === TALK_MACHINE) throw new Error(`"${TALK_MACHINE}" is reserved for the Talk bot (vocorum bots add ${TALK_MACHINE}, then vocorum bots user ${TALK_MACHINE} Talk); choose another machine name`)
  if (options.machine === ADMIN_MACHINE) throw new Error(`"${ADMIN_MACHINE}" is reserved for the Admin agent (vocorum admin setup); choose another machine name`)
  const command = kimakiCommand(options.kimaki ?? (await findKimaki()) ?? '')
  const dataDir = path.join(paths.root, 'kimaki-data')
  const envFile = path.join(paths.root, `${options.machine}.env`)
  const { outsideStore } = await import('./store.ts')
  const store = outsideStore(paths)
  await store.migrate()
  let lockPort: number
  // An earlier try that stopped before its Kimaki ran left its bot: carry on with it.
  let resumed = false
  try {
    const bot = fs.existsSync(envFile) && (await store.listBots()).some((b) => b.machine === options.machine && !b.revokedAt)
    if (fs.existsSync(envFile) && !(bot && options.service)) throw new Error(`${envFile} exists: this machine already has a hub bot. Revoke it first (vocorum bots revoke ${options.machine}) to make a new one.`)
    if (bot) {
      resumed = true
      lockPort = Number(readEnv(envFile)['KIMAKI_LOCK_PORT']) || 29990
    } else {
      lockPort = options.lockPort ?? 29990
      if (!options.lockPort) while (!(await portFree(lockPort))) lockPort++
      const minted = await store.addBot(options.machine, options.guilds.length ? options.guilds : undefined)
      // The command is kept so vocorum projects can run this same Kimaki later.
      // Where its new projects go: the same folder the hub uses (machine-projects.ts).
      const { projectsRootFor } = await import('./machine-projects.ts')
      fs.writeFileSync(envFile, `${botEnv(config, minted, { local: true })}\nKIMAKI_LOCK_PORT=${lockPort}\nKIMAKI_PROJECTS_ROOT=${config.projectsRoot ?? projectsRootFor()}\n# kimaki: ${command.join(' ')}\n`, { mode: 0o600 })
    }
  } finally {
    store.close()
  }
  await fetch(`http://127.0.0.1:${config.port}/admin/reload`, { method: 'POST', headers: { authorization: `Bearer ${readSecret(paths.adminToken)}` }, signal: AbortSignal.timeout(5000) }).catch(() => null)

  // Coordinator mode off: a message in a project channel starts its own thread, as on the hub's own
  // machines. The person's own --coordinator after -- wins.
  const coordinator = options.extraArgs.some((arg) => COORDINATOR.test(arg)) ? [] : DEFAULT_ARGS
  const args = [`--data-dir`, dataDir, ...(options.peerDataDir ? ['--peer-data-dir', options.peerDataDir] : []), ...coordinator, ...options.extraArgs]
  const log = path.join(paths.root, 'kimaki.log')
  const ca = config.privateListener ? path.join(paths.ca, 'ca.crt') : null
  const { serviceName } = await import('./setup.ts')
  const unit = options.service
    ? await startAgent({ name: await kimakiService(paths), description: `Kimaki on Vocorum (${options.machine})`, after: serviceName(paths), command: [...command, ...args], envFile, env: { PATH: process.env['PATH'] ?? '/usr/local/bin:/usr/bin:/bin', ...(ca && { NODE_EXTRA_CA_CERTS: ca }) }, cwd: os.homedir(), log, pid: path.join(paths.root, 'kimaki.pid') }, paths.root, { keep: resumed })
    : null
  const manual = WINDOWS
    ? `Get-Content ${envFile} | ? { $_ -match '^[A-Z_]+=' } | % { $k, $v = $_ -split '=', 2; Set-Item "env:$k" $v }; ${ca ? `$env:NODE_EXTRA_CA_CERTS='${ca}'; ` : ''}${command.join(' ')} ${args.join(' ')}`
    : `set -a; . ${envFile}; set +a; ${ca ? `NODE_EXTRA_CA_CERTS=${ca} ` : ''}${command.join(' ')} ${args.join(' ')}`
  return { machine: options.machine, envFile, dataDir, lockPort, unit, resumed, command: manual, log }
}
