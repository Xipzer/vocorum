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
import { mendedFor, needsStart } from './agent-cert.ts'
import { botEnv, envLine, envValue, hubCertificate, quotedPaths, readSecret, trusting, type HubConfig, type HubPaths } from './config.ts'
import { freeMb, LEAST_MB } from './disk-room.ts'
import { firstStart } from './first-start.ts'
import { agentCommand, agentPath, agentServiceName, launchdFile, readEnv, serviceManager, serviceName, startAgent, stopAgent, systemdFile, WINDOWS, xml } from './platform.ts'
import { projectsRootFor } from './projects-root.ts'
import { ADMIN_MACHINE, kimakiName, TALK_MACHINE } from './machine-names.ts'
import { mendNative } from './native-parts.ts'
import { flushNames, flushTree, writeWhole } from './whole-file.ts'

const run = promisify(execFile)

// What a hub Kimaki starts with besides its folders, unless the person said otherwise: coordinator
// mode off, so a message in a project channel starts its own thread, as on the hub's own machines.
const DEFAULT_ARGS = ['--coordinator', 'false']
const COORDINATOR = /^--coordinator(=|$)/

export async function kimakiService(paths: HubPaths) {
  return agentServiceName(paths)
}
// How its service begins to run it, whatever somebody gave it after that.
const startLine = (paths: HubPaths, platform: NodeJS.Platform): { file: string; line: RegExp; said: (command: string[]) => string } =>
  platform === 'darwin'
    ? { file: launchdFile(agentServiceName(paths)), line: /(<string>-c<\/string><string>[^<]*<\/string>).*?(<string>--data-dir<\/string>)/s, said: (command) => command.map((part) => `<string>${xml(part)}</string>`).join('') }
    : { file: systemdFile(agentServiceName(paths)), line: /^(ExecStart=).*?( --data-dir )/m, said: (command) => command.join(' ') }
const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '')

/** The hub starts and stops its Kimaki; one whose service somebody wrote is his. */
export function startsKimaki(paths: HubPaths, platform = process.platform): boolean {
  if ([`${agentServiceName(paths)}.vbs`, 'kimaki.pid'].some((name) => fs.existsSync(path.join(paths.root, name)))) return true
  const { file, line } = startLine(paths, platform)
  return line.test(read(file))
}

/** Its service runs `command` from its next start on, with all that somebody gave it: startAgent leaves one that is there as it is. */
export function serviceRuns(paths: HubPaths, command: string[], platform = process.platform) {
  const { file, line, said } = startLine(paths, platform), text = read(file)
  const next = text.replace(line, (_, before: string, after: string) => `${before}${said(command)}${after}`)
  if (next !== text) writeWhole(file, next)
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
    const { launchdFile, loadLaunchd } = await import('./platform.ts')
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
    await loadLaunchd(name, { changed: true, exec })
    return { changed: true, file }
  }
  return null
}

export const portFree = (port: number) =>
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

// What the hub gets for its agent, also on a computer that has a Kimaki already: that one is of
// another version, may lack what the app shows, and is updated by somebody else. The versions are written in agent-programs/, every file checked against the lock there, no install script
// run. They go into the hub's own folder, so no administrator is asked and nothing else on the
// computer changes. Kimaki alone would fetch OpenCode with a script from the internet, and not at
// all on Windows.
export const PROGRAMS = path.resolve(import.meta.dirname, '../src/agent-programs')
export const ownPrograms = (paths: HubPaths) => path.join(paths.root, 'kimaki')
/** Measured on Linux; the other computers differ by a few MB. */
export const PROGRAMS_SIZE = { downloadMb: 190, diskMb: 600 }

/** Of the files in this folder, whole ones and parts. */
const sizeOf = (at: string): number => (fs.existsSync(at) ? fs.readdirSync(at, { withFileTypes: true }) : []).reduce((sum, e) => {
  try { return sum + (e.isDirectory() ? sizeOf(path.join(at, e.name)) : fs.lstatSync(path.join(at, e.name)).size) } catch { return sum }
}, 0)

const partOf = (paths: HubPaths) => `${ownPrograms(paths)}.part`
const downloadOf = (paths: HubPaths) => path.join(partOf(paths), 'download')
/** What an earlier try left that the next need not download: the whole files, in megabytes. */
export const cameInMb = (paths: HubPaths) => Math.round(sizeOf(path.join(downloadOf(paths), '_cacache/content-v2')) / 1e6)

/** What is free, where that is too little to download and unpack them; what an earlier try left counts as done. Null: enough. */
export function tooLittleRoom(paths: HubPaths): { freeMb: number; needMb: number } | null {
  const free = freeMb(paths.root)
  const needMb = PROGRAMS_SIZE.downloadMb + PROGRAMS_SIZE.diskMb
  return free >= needMb || free + sizeOf(partOf(paths)) / 1e6 >= needMb ? null : { freeMb: free, needMb }
}

export const ownKimaki = (paths: HubPaths) => path.join(ownPrograms(paths), 'node_modules/kimaki/dist/cli.js')
/** The Kimaki for this hub: its own, else (set up by hand) the one on PATH. Null: none. */
export async function findKimaki(paths: HubPaths): Promise<string | null> {
  if (fs.existsSync(ownKimaki(paths))) return ownKimaki(paths)
  return await (WINDOWS ? run('where.exe', ['kimaki']) : run('sh', ['-c', 'command -v kimaki'])).then((r) => r.stdout.trim().split(/\r?\n/)[0]!.trim(), () => '') || null
}

// A version as numbers: how much of ours is in it comes last, and a plain one has none.
const numbers = (version: string) => { const [, ...n] = /^(\d+)\.(\d+)\.(\d+)(?:-vocorum\.(\d+))?/.exec(version) ?? []; return n.map((part) => Number(part ?? 0)) }
/** A Kimaki installed from npm, older than the one the hub brings, and so without what the app offers beside a message:
 *  its version. Null: ours, a newer one, or one he built himself. */
export function olderKimaki(command: string[] | null): string | null {
  try {
    const real = fs.realpathSync(command!.at(-1)!)
    // npm on Windows puts what starts it beside the folder it is in.
    const dir = /^.*[\\/]node_modules[\\/]kimaki(?=[\\/])/.exec(real)?.[0] ?? path.join(path.dirname(real), 'node_modules', 'kimaki')
    const { name, version } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name: string; version: string }
    const ours = numbers((JSON.parse(fs.readFileSync(path.join(PROGRAMS, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version: string }> }).packages['node_modules/kimaki']!.version), its = numbers(version)
    const at = ours.findIndex((part, i) => part !== its[i])
    return name === 'kimaki' && its.length && at >= 0 && its[at]! < ours[at]! ? version : null
  } catch {
    return null
  }
}

/** The oldest OpenCode our Kimaki starts with (MIN_OPENCODE_VERSION there). */
const OLDEST_OPENCODE = [2, 0, 29]
const runsKimaki = (version: number[]) => {
  const at = OLDEST_OPENCODE.findIndex((part, i) => part !== version[i])
  return at < 0 || version[at]! > OLDEST_OPENCODE[at]!
}

/** This computer's OpenCode: `own` when it is the hub's, else one Kimaki finds by itself. Null: none it can use. */
async function findOpencode(paths: HubPaths): Promise<{ own: string | null; file: string } | null> {
  const exe = WINDOWS ? 'opencode.exe' : 'opencode'
  for (const file of ['opencode', path.join(os.homedir(), '.opencode', 'bin', exe)]) {
    const version = await run(file, ['--version'], { timeout: 10_000, windowsHide: true }).then((r) => /(\d+)\.(\d+)\.(\d+)/.exec(r.stdout)?.slice(1).map(Number), () => undefined)
    if (version && runsKimaki(version)) return { own: null, file }
  }
  const own = ownOpencode(paths)
  return own ? { own, file: own } : null
}
export const opencodeCommand = async (paths: HubPaths): Promise<string | null> => (await findOpencode(paths))?.file ?? null

/** The OpenCode in the hub's own folder. */
export const ownOpencode = (paths: HubPaths): string | null => opencodeIn(ownPrograms(paths))

export function opencodeIn(programs: string): string | null {
  const scope = path.join(programs, 'node_modules/@opencode')
  return (fs.existsSync(scope) ? fs.readdirSync(scope).map((name) => path.join(scope, name, 'bin', WINDOWS ? 'opencode.exe' : 'opencode')).find((file) => fs.existsSync(file)) : undefined) ?? null
}

/** The Kimaki this machine was set up with, while it is there: it is started again with the same one. */
export function keptKimaki(paths: HubPaths, machine: string): string | null {
  const file = path.join(paths.root, `${machine}.env`), kimaki = fs.existsSync(file) ? keptCommand(fs.readFileSync(file, 'utf8'))?.at(-1) : null
  return kimaki && path.isAbsolute(kimaki) && fs.existsSync(kimaki) ? kimaki : null
}
/** `kept`: the Kimaki it has already (keptKimaki). */
export const hasPrograms = async (paths: HubPaths, kept: string | null = null) => (kept !== null || fs.existsSync(ownKimaki(paths))) && (await findOpencode(paths)) !== null

/** `got`: called as it downloads, with the megabytes so far, then with the share that is on the disk (flushTree). `cancelled`: asked meanwhile; it then stops and leaves nothing. `ready`: all is there, and takes its place next. */
export async function installPrograms(paths: HubPaths, got: (mb: number, saved?: number) => void = () => {}, cancelled: () => boolean = () => false, ready: () => Promise<void> = async () => {}): Promise<void> {
  const dir = await fetchPrograms(paths, got, cancelled)
  await ready()
  fs.rmSync(ownPrograms(paths), { recursive: true, force: true })
  fs.renameSync(dir, ownPrograms(paths))
  flushNames(paths.root)
  if (!(await hasPrograms(paths))) throw new Error(`Kimaki was downloaded to ${ownPrograms(paths)}, but does not run on this computer.`)
}

/** This Node's own npm, else the one on PATH. */
export function npmCommand(): [string, string[]] {
  const beside = path.join(path.dirname(process.execPath), WINDOWS ? 'node_modules/npm/bin/npm-cli.js' : '../lib/node_modules/npm/bin/npm-cli.js')
  return fs.existsSync(beside) ? [process.execPath, [beside]] : ['npm', []]
}

/** The same, up to a whole folder beside its place, which it returns. */
export async function fetchPrograms(paths: HubPaths, got: (mb: number, saved?: number) => void = () => {}, cancelled: () => boolean = () => false): Promise<string> {
  const short = tooLittleRoom(paths)
  if (short) throw new Error(`There is not enough space in ${paths.root}: Kimaki and OpenCode need ${short.needMb} MB, and ${short.freeMb} MB are free.`, { cause: Object.assign(new Error('no room'), { code: 'ENOSPC' }) })
  // Beside its place until it is whole: a computer turned off half-way leaves no Kimaki that cannot run.
  const dir = partOf(paths), cache = downloadOf(paths)
  fs.mkdirSync(dir, { recursive: true })
  // npm begins a file anew that was cut in the middle, and leaves the half where it is.
  fs.rmSync(path.join(cache, '_cacache/tmp'), { recursive: true, force: true })
  for (const file of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(PROGRAMS, file), path.join(dir, file))
  // One folder of its own holds what has come in, whole files and parts, so its size is how far it is.
  let mb = 0
  const timer = setInterval(() => { try { got(mb = Math.round(sizeOf(cache) / 1e6)) } catch {} }, 2_000)
  const stop = new AbortController()
  const asked = setInterval(() => { if (cancelled()) stop.abort() }, 300)
  const [cmd, pre] = npmCommand()
  try {
    const npm = run(cmd, [...pre, 'ci', '--ignore-scripts', '--no-fund', '--no-audit', '--cache', cache], { cwd: dir, timeout: 15 * 60_000, windowsHide: true, maxBuffer: 16 << 20, signal: stop.signal })
    const ended = new Promise((resolve) => npm.child.once('close', resolve))
    try {
      await npm
    } catch (error) {
      // Cancelled, it is told before npm has ended, which would write into the folder again.
      const kill = setTimeout(() => npm.child.kill('SIGKILL'), 5_000)
      if (npm.child.pid) await ended
      clearTimeout(kill)
      throw error
    }
    await mendNative(dir)
    // All has come in.
    clearInterval(timer)
    let said = 0
    await flushTree(dir, {
      signal: stop.signal,
      at: (share) => {
        if (Date.now() - said < 1_000) return
        said = Date.now()
        got(mb, share)
      },
    })
    // Only now, also when it fails: a next try carries on with the files that have come in.
    fs.rmSync(cache, { recursive: true, force: true })
    return dir
  } catch (error) {
    // A full disk is worse with half of it there: the hub could save no message.
    if (stop.signal.aborted || freeMb(paths.root) < LEAST_MB) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    throw error
  } finally {
    clearInterval(timer)
    clearInterval(asked)
  }
}

// A Kimaki given as its cli.js runs on this node.
export function kimakiCommand(file: string): string[] {
  if (!file) throw new Error('This computer has no agent yet. Give it one first: vocorum kimaki connect. Or pass --kimaki <path to a Kimaki of your own>.')
  if (/\.m?js$/.test(file)) return [process.execPath, file]
  const resolved = resolveKimaki(file)
  return resolved === file ? [file] : resolved.split(/\s+/)
}

// The line in <machine>.env that says how this Kimaki is run, for `vocorum projects` and New project.
// A folder with a space in it (C:\Users\Sam Smith) is written as a list, so it is read back whole.
const keptLine = (command: string[]) => `# kimaki: ${command.some((part) => /\s/.test(part)) ? JSON.stringify(command) : command.join(' ')}`
export function keptCommand(env: string): string[] | null {
  const kept = /^# kimaki: (.+)$/m.exec(env)?.[1]?.trim()
  if (!kept) return null
  return kept.startsWith('[') ? (JSON.parse(kept) as string[]) : kept.split(/\s+/)
}

/** A machine's env file, once this Kimaki starts it: it names that one, and an OpenCode that is there and that it can use. */
export async function runBy(paths: HubPaths, text: string, command: string[]): Promise<string> {
  const next = /^# kimaki: /m.test(text) ? text.replace(/^# kimaki: .*$/m, () => keptLine(command)) : `${text.trimEnd()}\n${keptLine(command)}\n`
  const opencode = /^OPENCODE_PATH=(.+)$/m.exec(text)?.[1]
  if (opencode && fs.existsSync(envValue(opencode))) return quotedPaths(next)
  const own = (await findOpencode(paths))?.own, line = own ? `${envLine('OPENCODE_PATH', own)}\n` : ''
  return opencode ? next.replace(/^OPENCODE_PATH=.*\n?/m, () => line) : next.replace(/^# kimaki: /m, (kept) => line + kept)
}

// A login that came with a backup from another computer names folders and programs of that one.
export async function mendPaths(envFile: string, command: string[], paths: HubPaths, config: HubConfig) {
  const text = fs.readFileSync(envFile, 'utf8')
  const { KIMAKI_PROJECTS_ROOT: projects } = readEnv(envFile)
  let next = await runBy(paths, text, command)
  // The folder itself is made with the first project; the one it stands in is there on its own computer.
  if (projects && !fs.existsSync(path.dirname(projects))) {
    next = next.replace(/^KIMAKI_PROJECTS_ROOT=.*$/m, () => envLine('KIMAKI_PROJECTS_ROOT', config.projectsRoot ?? projectsRootFor()))
  }
  next = mendedFor(paths, config, path.basename(envFile, '.env'), next)
  if (next !== text) writeWhole(envFile, next)
}

/** The rest of a machine's env file, after its login: how its Kimaki and OpenCode are run (keptCommand). */
export async function agentEnv(paths: HubPaths, { command, lockPort, projectsRoot }: { command: string[]; lockPort?: number | undefined; projectsRoot?: string | null | undefined }) {
  let port = lockPort ?? 29990
  if (!lockPort) while (!(await portFree(port))) port++
  const opencode = (await findOpencode(paths))?.own
  return { lockPort: port, text: `\nKIMAKI_LOCK_PORT=${port}\n${envLine('KIMAKI_PROJECTS_ROOT', projectsRoot ?? projectsRootFor())}\n${opencode ? `${envLine('OPENCODE_PATH', opencode)}\n` : ''}${keptLine(command)}\n` }
}

/** Starts the Kimaki of this folder as the person's own service. */
export async function startKimaki(paths: HubPaths, { machine, command, args, keep }: { machine: string; command: string[]; args: string[]; keep: boolean }) {
  return startAgent({ name: await kimakiService(paths), description: `Kimaki on Vocorum (${machine})`, after: serviceName(paths), command: [...command, ...args], envFile: path.join(paths.root, `${machine}.env`), env: { PATH: agentPath() }, cwd: os.homedir(), log: path.join(paths.root, 'kimaki.log'), pid: path.join(paths.root, 'kimaki.pid') }, paths.root, { keep })
}

const PEER = '--peer-data-dir'
/** These arguments with one more Kimaki named beside it, or without it. */
export function withPeer(args: string[], dir: string, beside: boolean): string[] {
  const at = args.indexOf(PEER), others = (at < 0 ? [] : args[at + 1]!.split(',')).filter((other) => other && path.resolve(other) !== path.resolve(dir))
  const rest = at < 0 ? args : [...args.slice(0, at), ...args.slice(at + 2)], all = beside ? [...others, dir] : others
  if (!all.length) return rest
  const after = rest.indexOf('--data-dir') + 2
  return [...rest.slice(0, after), PEER, all.join(','), ...rest.slice(after)]
}

/** Starts the hub's agent again with the Kimaki of another folder beside it, or without it. What else it was started with stays. */
export async function renewKimaki(paths: HubPaths, machine: string, dir: string, beside: boolean): Promise<void> {
  const envFile = path.join(paths.root, `${machine}.env`), command = keptCommand(fs.readFileSync(envFile, 'utf8'))!
  const service = { name: await kimakiService(paths), pid: path.join(paths.root, 'kimaki.pid'), port: Number(readEnv(envFile)['KIMAKI_LOCK_PORT']) }
  const now = await agentCommand(service), from = now?.indexOf('--data-dir') ?? -1
  // systemd and launchd start one that runs again by themselves when its definition is another.
  if (!['systemd', 'launchd'].includes((await serviceManager()) ?? '')) await stopAgent(service)
  await startKimaki(paths, { machine, command, args: withPeer(from < 0 ? kimakiArgs(paths, machine) : now!.slice(from), dir, beside), keep: false })
}

// Coordinator mode off: a message in a project channel starts its own thread, as on the hub's own
// machines. The person's own --coordinator after -- wins.
export const kimakiArgs = (paths: HubPaths, machine: string, extra: string[] = [], peerDataDir?: string) => {
  const name = extra.some((arg) => /^--machine-name(=|$)/.test(arg)) ? undefined : kimakiName(machine)
  return ['--data-dir', path.join(paths.root, 'kimaki-data'), ...(peerDataDir ? ['--peer-data-dir', peerDataDir] : []), ...(extra.some((arg) => COORDINATOR.test(arg)) ? [] : DEFAULT_ARGS), ...(name ? ['--machine-name', name] : []), ...extra]
}

export type KimakiOptions = { machine: string; guilds: string[]; kimaki?: string; lockPort?: number; peerDataDir?: string; service: boolean; /** The first one: it answers in Home #general. */ general?: boolean; extraArgs: string[] }

export async function kimakiSetup(config: HubConfig, paths: HubPaths, options: KimakiOptions) {
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(options.machine)) throw new Error('Machine names are lower case letters, digits and dashes')
  // These names carry rights of their own on the hub: "talk" posts as the person who spoke in a talk room
  // (talk-post.ts), "admin" alone is in the Admin server (admin.ts). A Kimaki never takes them.
  if (options.machine === TALK_MACHINE) throw new Error(`"${TALK_MACHINE}" is reserved for the Talk bot (vocorum talk setup); choose another machine name`)
  if (options.machine === ADMIN_MACHINE) throw new Error(`"${ADMIN_MACHINE}" is reserved for the Admin agent (vocorum admin setup); choose another machine name`)
  const command = kimakiCommand(options.kimaki ?? (await findKimaki(paths)) ?? '')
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
      await mendPaths(envFile, command, paths, config)
    } else {
      // The command is kept so vocorum projects can run this same Kimaki later.
      const { lockPort: port, text } = await agentEnv(paths, { command, lockPort: options.lockPort, projectsRoot: config.projectsRoot })
      lockPort = port
      // Last, so its login is written down right after it is made.
      const minted = await store.addBot(options.machine, options.guilds.length ? options.guilds : undefined)
      writeWhole(envFile, trusting(`${botEnv(config, minted, { local: true })}${text}`, hubCertificate(config, paths)))
    }
  } finally {
    store.close()
  }
  await fetch(`http://127.0.0.1:${config.port}/admin/reload`, { method: 'POST', headers: { authorization: `Bearer ${readSecret(paths.adminToken)}` }, signal: AbortSignal.timeout(5000) }).catch(() => null)

  const { discordPeer } = await import('./discord/side.ts')
  const args = kimakiArgs(paths, options.machine, options.extraArgs, options.peerDataDir ?? discordPeer(paths) ?? undefined)
  const log = path.join(paths.root, 'kimaki.log')
  await firstStart(paths, { machine: options.machine, command, guild: config.guildId, general: options.general ? async () => (await import('./kimaki-general.ts')).generalFor(config, paths, options.machine) : undefined })
  await needsStart(paths, config, options.machine)
  const unit = options.service
    ? await startKimaki(paths, { machine: options.machine, command, args, keep: resumed })
    : null
  const manual = WINDOWS
    ? `Get-Content ${envFile} | ? { $_ -match '^[A-Z_]+=' } | % { $k, $v = $_ -split '=', 2; Set-Item "env:$k" $v }; ${command.join(' ')} ${args.join(' ')}`
    : `set -a; . ${envFile}; set +a; ${command.join(' ')} ${args.join(' ')}`
  return { machine: options.machine, envFile, dataDir, lockPort, unit, resumed, command: manual, log }
}
