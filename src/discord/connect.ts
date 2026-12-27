// "Move from Discord" (Settings, Setup and health; `vocorum discord connect`): the Kimaki that talks to
// Discord on the hub's computer and the hub's own work together, so one agent answers in both places.
//
//   ~/.kimaki, started the person's way  ─▶ stopped, how it was started written down (was)
//   the machine's bot                    ─▶ put into the Discord servers
//   the same folder, the hub's Kimaki    ─▶ kimaki-discord service ──names──▶ kimaki-data
//   the hub's agent                      ─▶ started again          ──names──▶ ~/.kimaki
//   history (import.ts)                  ─▶ after both are online, so nothing falls between
//
// The bot, its channels, threads and routines stay the person's: only the program that runs them is another,
// since a Kimaki as its makers publish it does not know a second one. `disconnect` starts that one again as it
// was and deletes nothing. discord-side.json says what was done; each step may run twice, and one that fails
// goes back to how it was.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { createClient } from '@libsql/client'
import { HttpError } from '../auth.ts'
import { envLine, hubCertificate, initHub, loadConfig, TRUSTED, type HubConfig, type HubPaths } from '../config.ts'
import { thisProcess } from '../folder-owner.ts'
import { agentEnv, keptCommand, kimakiService, portFree, renewKimaki } from '../kimaki-setup.ts'
import { agentCommand, agentPath, launchdFile, readEnv, runningPid, serviceManager, serviceName, startAgent, stopAgent, systemdFile, WINDOWS, type AgentService } from '../platform.ts'
import { flushNames, writeWhole } from '../whole-file.ts'
import { detach, HubAdmin, jobs, kimakiLogin, readJson, startApart, writeJson } from './local.ts'
import { dropOwnServer, takeChoices } from './one-computer.ts'
import { restOf, type DiscordRest } from './rest.ts'
import { keyNames, keysIn, terminalKeys, withKeys, type Keys } from './terminal-keys.ts'
import { discordPeer, going, readSide, sideFile, type DiscordSide, type Named, type Was } from './side.ts'

const run = promisify(execFile)
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const JOB = 'discord-connect'
const REPO = path.resolve(import.meta.dirname, import.meta.dirname.endsWith('dist') ? '..' : '../..')
const CLI = path.join(REPO, 'bin/vocorum.js')

const settingsFile = (paths: HubPaths) => path.join(paths.root, 'discord-side.settings')
/** Their database and start script as they were, until they have them back. */
const keptDir = (paths: HubPaths) => path.join(paths.root, 'discord-side.kept')
const SCRIPT = 'autostart.command'

const discordService = async (paths: HubPaths) => ({ name: `${(await kimakiService(paths)).replace(/^kimaki-hub$/, 'kimaki')}-discord`, pid: path.join(paths.root, 'discord-side.pid'), port: Number(readEnv(settingsFile(paths))['KIMAKI_LOCK_PORT']) || 29988 })

// --- what is there

export type Found = { dataDir: string; bot: Named; /** Kimaki's shared bot, not one of the person's own. */ shared: boolean; you: (Named & { avatar?: string }) | null; servers: Array<Named & { icon: string | null }>; threads: number }

type DiscordUser = { id: string; username?: string; global_name?: string | null; avatar?: string | null }
const called = (user: DiscordUser): Named => ({ id: user.id, name: user.global_name || user.username || user.id })
const withPicture = (user: DiscordUser) => ({ ...called(user), ...(user.avatar && { avatar: user.avatar }) })

/** The Kimaki on this computer that talks to Discord, and what Discord says of it. Null: none. */
export async function lookAtDiscord(dataDir = path.join(os.homedir(), '.kimaki')): Promise<Found | null> {
  const login = await kimakiLogin(dataDir)
  if (!login) return null
  const rest = restOf(login)
  const [me, servers, threads] = await Promise.all([rest.get<DiscordUser>('/users/@me'), rest.servers(), threadsIn(dataDir)])
  return { dataDir, bot: called(me), shared: login.api !== undefined, you: await ownerOf(rest, servers ?? [], login.api !== undefined), servers: (servers ?? []).map(({ id, name, icon }) => ({ id, name, icon: icon ?? null })), threads }
}

/** Whether the two are together already in a way of the person's own, which is his to change. */
export async function togetherByHand(paths: HubPaths, dataDir: string): Promise<boolean> {
  const names = (command: string[] | null) => { const at = command?.indexOf('--peer-data-dir') ?? -1; return at < 0 ? [] : command![at + 1]!.split(',').map((dir) => path.resolve(dir)) }
  if (names(await agentCommand({ name: await kimakiService(paths), pid: path.join(paths.root, 'kimaki.pid') })).includes(path.resolve(dataDir))) return true
  const at = await running(portOf(dataDir), dataDir).catch(() => null)
  return at !== null && names((await commandOf(at.pid)).command).length > 0
}

// A bot of one's own belongs to the account that made it. The shared one is let into a server by who runs that.
async function ownerOf(rest: DiscordRest, servers: Array<{ id: string; owner_id?: string }>, shared: boolean): Promise<Found['you']> {
  if (!shared) {
    const app = await rest.maybe<{ owner?: DiscordUser; team?: { owner_user_id?: string; members?: Array<{ user: DiscordUser }> } | null }>('/oauth2/applications/@me')
    const you = app?.team ? app.team.members?.find((m) => m.user.id === app.team!.owner_user_id)?.user : app?.owner
    return you ? withPicture(you) : null
  }
  const [owner, ...others] = new Set(servers.map((g) => g.owner_id))
  if (!owner || others.length) return null
  // Whoever helps to run a server may add it too: only where nobody else is, the owner is this person.
  if (!(await Promise.all(servers.map((g) => onlyOne(rest, g.id, owner)))).every(Boolean)) return null
  const member = await rest.maybe<{ user?: DiscordUser }>(`/guilds/${servers[0]!.id}/members/${owner}`)
  return member?.user ? withPicture(member.user) : null
}

async function onlyOne(rest: DiscordRest, server: string, owner: string): Promise<boolean> {
  const members = await rest.maybe<Array<{ user: DiscordUser & { bot?: boolean } }>>(`/guilds/${server}/members?limit=1000`)
  if (members) return members.every((m) => m.user.bot || m.user.id === owner)
  // Its list may be refused; the number has the bot in it.
  const count = (await rest.maybe<{ approximate_member_count?: number }>(`/guilds/${server}?with_counts=true`))?.approximate_member_count
  return count !== undefined && count <= 2
}

async function threadsIn(dataDir: string): Promise<number> {
  const db = createClient({ url: `file:${path.join(dataDir, 'kimaki.db')}` })
  try { return Number((await db.execute('SELECT count(*) AS n FROM thread_sessions')).rows[0]?.['n'] ?? 0) } finally { db.close() }
}

// --- the person's own Kimaki

type Running = { pid: number; wrapper: number | null }
type Status = { dataDir?: string; opencode?: { url?: string | null } }
// Only our edition writes it down; its makers' is found where it always is.
const portOf = (dataDir: string) => { try { return Number(fs.readFileSync(path.join(dataDir, 'lock-port'), 'utf8')) || 29988 } catch { return 29988 } }

/** What the Kimaki of this folder says at its port, once Discord and OpenCode have let it in. Null: it does not run, or that one has another folder. */
async function statusOf(port: number, dataDir: string): Promise<Status | 'starts' | null> {
  const file = path.join(dataDir, 'lock-token')
  if (!fs.existsSync(file)) return null
  const answer = await fetch(`http://127.0.0.1:${port}/kimaki/status`, { method: 'POST', headers: { authorization: `Bearer ${fs.readFileSync(file, 'utf8').trim()}`, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(5000) }).catch(() => null)
  return answer?.ok ? ((await answer.json()) as Status) : answer?.status === 503 ? 'starts' : null
}

async function running(port: number, dataDir: string): Promise<Running | null> {
  if ((await statusOf(port, dataDir)) === null) {
    if (!fs.existsSync(path.join(dataDir, 'lock-token')) && !(await portFree(port))) throw new HttpError(409, 'Kimaki on Discord is an old version. Start the new one once, with: npx -y kimaki@latest')
    return null
  }
  const health = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json() as Promise<{ pid?: unknown; wrapperPid?: unknown }>).catch(() => null)
  return typeof health?.pid === 'number' ? { pid: health.pid, wrapper: typeof health.wrapperPid === 'number' ? health.wrapperPid : null } : null
}
const text = (cmd: string, args: string[]) => run(cmd, args, { timeout: 30_000, windowsHide: true }).then((r) => r.stdout.trim(), () => '')

// A service may have started npx or a shell, and that Kimaki.
const forKimaki = async (pid: number, kimaki: number) => {
  if (pid === kimaki) return true
  const command = pid > 1 ? (await commandOf(pid)).command : null
  // Whatever else runs in a tmux would end with it.
  return !!command?.length && !/^(tmux|screen)\b/i.test(path.basename(command[0]!)) && /kimaki/i.test(command.join(' '))
}
async function above(pid: number): Promise<number[]> {
  const all = [pid]
  while (all.at(-1)! > 1 && all.length < 20) all.push(Number(await text('ps', ['-o', 'ppid=', '-p', String(all.at(-1))])) || 1)
  return all
}

/** What launchd runs for the person at the screen. `launchctl list` names another set where it is asked over ssh. */
export const launchdJobs = (printed: string) =>
  new Map([...(/\bservices = \{\n([^}]*)/.exec(printed)?.[1] ?? '').matchAll(/^\s*([1-9]\d*)\s+\S+\s+(\S+)\s*$/gm)].map((m) => [Number(m[1]), m[2]!]))

async function startedBy(pid: number): Promise<Was> {
  const { command, cwd } = await commandOf(pid)
  if (process.platform === 'linux') {
    const group = (() => { try { return fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8') } catch { return '' } })()
    const unit = /\/([^/\s]+\.service)\s*$/m.exec(group)?.[1]
    if (unit && !unit.startsWith('user@')) {
      if (await forKimaki(Number(await text('systemctl', ['--user', 'show', '-p', 'MainPID', '--value', unit])), pid)) {
        const file = await text('systemctl', ['--user', 'show', '-p', 'FragmentPath', '--value', unit])
        if (file) return { how: 'systemd', name: unit, file, words: command }
      } else if (await forKimaki(Number(await text('systemctl', ['show', '-p', 'MainPID', '--value', unit])), pid)) {
        throw new HttpError(409, `Kimaki on Discord is started by ${unit}, which only an administrator can stop. Type: sudo systemctl disable --now ${unit}`)
      }
    }
  }
  if (process.platform === 'darwin') {
    const printed = await text('launchctl', ['print', `gui/${process.getuid?.()}`])
    // Whether it would come up again with the computer cannot be known then.
    if (!printed) throw new HttpError(409, 'Nobody is signed in at the screen of this Mac. Sign in there, then move.')
    const jobs = launchdJobs(printed)
    let label: string | undefined
    // A Terminal is a job there too, and so is all that was typed into it.
    for (const one of await above(pid)) if (!label && jobs.has(one) && (await forKimaki(one, pid))) label = jobs.get(one)
    const file = label && /^\s*path = (.+\.plist)$/m.exec(await text('launchctl', ['print', `gui/${process.getuid?.()}/${label}`]))?.[1]
    if (label && file) return { how: 'launchd', name: label, file, words: command }
  }
  return { how: 'command', command, cwd }
}

async function commandOf(pid: number): Promise<{ command: string[] | null; cwd: string }> {
  const home = os.homedir()
  if (process.platform === 'linux') {
    try { return { command: fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').slice(0, -1), cwd: fs.readlinkSync(`/proc/${pid}/cwd`) } } catch { return { command: null, cwd: home } }
  }
  if (WINDOWS) {
    const line = await text('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}').CommandLine`])
    return { command: line ? [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!) : null, cwd: home }
  }
  const line = await text('ps', ['-ww', '-o', 'args=', '-p', String(pid)])
  return { command: line ? line.split(/\s+/) : null, cwd: home }
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const ended = async (pid: number, ms: number) => { for (const until = Date.now() + ms; alive(pid); await wait(200)) if (Date.now() > until) return false; return true }

/** The names of what comes along from the Terminal it was started in. */
export async function namesFromTerminal(dataDir: string): Promise<string[]> {
  const at = await running(portOf(dataDir), dataDir).catch(() => null)
  if (!at) return []
  // It takes the person's shell to know, and the page asks again and again.
  if (names?.pid !== at.pid) names = { pid: at.pid, are: terminalKeys(at.pid).then(keyNames) }
  return names.are
}
let names: { pid: number; are: Promise<string[]> } | null = null

async function stopTheirs(was: Was, at: Running) {
  if (was.how === 'systemd') await run('systemctl', ['--user', 'disable', '--now', was.name], { timeout: 120_000 })
  else if (was.how === 'launchd') {
    const target = `gui/${process.getuid?.()}/${was.name}`
    await text('launchctl', ['disable', target])
    await text('launchctl', ['bootout', target])
  } else try { process.kill(at.wrapper ?? at.pid) } catch {}
  if (await ended(at.pid, 30_000)) return
  for (const pid of [at.wrapper, at.pid]) try { if (pid) process.kill(pid, 'SIGKILL') } catch {}
  if (!(await ended(at.pid, 5000))) throw new Error('Kimaki on Discord does not stop')
}

const COMES_BACK_MS = 8000
/** Whether something this hub does not know starts theirs again: pm2, a loop, a service of another kind. */
async function comesBack(dataDir: string, stopped: number): Promise<boolean> {
  for (const port = portOf(dataDir); Date.now() < stopped + COMES_BACK_MS; await wait(500)) if (await running(port, dataDir).catch(() => null)) return true
  return false
}

async function startTheirs(was: Was, dataDir: string, keys: Keys, root: string) {
  if (was.how === 'systemd') return void (await run('systemctl', ['--user', 'enable', '--now', was.name], { timeout: 60_000 }))
  if (was.how === 'launchd') {
    const domain = `gui/${process.getuid?.()}`
    await text('launchctl', ['enable', `${domain}/${was.name}`])
    // The one that was removed may not be gone yet.
    for (const until = Date.now() + 15_000; ; await wait(500)) {
      const error = await run('launchctl', ['bootstrap', domain, was.file]).then(() => null, (e: { stderr?: string; message: string }) => e.stderr?.trim() || e.message)
      if (error === null) return
      if (Date.now() > until) throw new Error(`${was.name} did not start: ${error}`)
    }
  }
  if (was.how === 'off' || (await running(portOf(dataDir), dataDir).catch(() => null))) return
  const script = path.join(dataDir, SCRIPT)
  const log = path.join(dataDir, 'kimaki.log'), cwd = fs.existsSync(was.cwd) ? was.cwd : os.homedir()
  // Kimaki's own way, which its plugin in OpenCode takes too: on a Mac in a window of its own.
  if (fs.existsSync(script)) return void (process.platform === 'darwin' ? await run('open', ['-g', script]) : await startApart('/bin/sh', [script], log, theirEnv(keys, root), cwd))
  if (!was.command?.length) throw new Error('Start your Kimaki on Discord the way you did before')
  await startApart(was.command[0]!, was.command.slice(1), log, theirEnv(keys, root), cwd)
}
// Their own OpenCode stays theirs; the hub's would be gone after an uninstall.
const theirEnv = (keys: Keys, root: string) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([name, value]) => !/^(KIMAKI|VOCORUM|OPENCODE)_/.test(name) || (name === 'OPENCODE_PATH' && !value!.startsWith(root)))), ...keys })

// --- what is kept of theirs

const databaseVersion = async (file: string) => {
  const db = createClient({ url: `file:${file}` })
  try { return Number((await db.execute('PRAGMA user_version')).rows[0]?.['user_version'] ?? 0) } finally { db.close() }
}

async function keepTheirs(paths: HubPaths, dataDir: string) {
  const to = keptDir(paths), part = `${to}.part`
  if (fs.existsSync(to)) return
  fs.rmSync(part, { recursive: true, force: true })
  fs.mkdirSync(part, { mode: 0o700 })
  const db = createClient({ url: `file:${path.join(dataDir, 'kimaki.db')}` })
  try { await db.execute({ sql: 'VACUUM INTO ?', args: [path.join(part, 'kimaki.db')] }) } finally { db.close() }
  const script = path.join(dataDir, SCRIPT)
  if (fs.existsSync(script)) fs.copyFileSync(script, path.join(part, SCRIPT))
  fs.renameSync(part, to)
  flushNames(paths.root)
}

// Their threads since then are in the same database, so it stays. Only one that another version of Kimaki
// changed is put back as it was: an older Kimaki could not read it.
async function giveBackTheirs(paths: HubPaths, dataDir: string) {
  const from = keptDir(paths), script = path.join(from, SCRIPT), db = path.join(dataDir, 'kimaki.db'), old = path.join(from, 'kimaki.db')
  // It is missing only where this was cut off before.
  if (fs.existsSync(old) && (!fs.existsSync(db) || (await databaseVersion(old)) !== (await databaseVersion(db)))) {
    fs.copyFileSync(old, `${db}.part`)
    if (fs.existsSync(db)) {
      for (const end of ['-wal', '-shm']) fs.rmSync(`${db}${end}`, { force: true })
      fs.renameSync(db, `${db}.vocorum`)
    }
    fs.renameSync(`${db}.part`, db)
  }
  if (fs.existsSync(script)) {
    fs.copyFileSync(script, path.join(dataDir, SCRIPT))
    fs.chmodSync(path.join(dataDir, SCRIPT), 0o755)
  }
  fs.rmSync(from, { recursive: true, force: true })
}

// --- the Discord side, run by the hub's Kimaki

// What a person chose at their own start goes on; a folder, a port or who started it is the hub's to say.
const THEIRS = new Set(['--worktrees', '--allow-all-users', '--no-analytics', '--sort-channels'])
const THEIRS_WITH = new Set(['--disable-skills', '--disable-prompt', '--machine-name', '--default-channel'])
export function theirChoices(args: string[]): string[] {
  return args.flatMap((arg, i) => {
    const [name] = arg.split('=')
    if (THEIRS.has(arg)) return [arg]
    if (THEIRS_WITH.has(name!)) return arg.includes('=') ? [arg] : args[i + 1] !== undefined ? [arg, args[i + 1]!] : []
    return []
  })
}
const wordsOf = async (was: Was, dataDir: string): Promise<string[]> => {
  if (was.how === 'command' && was.command) return was.command
  if ((was.how === 'systemd' || was.how === 'launchd') && was.words?.length) return was.words
  const file = was.how === 'systemd' || was.how === 'launchd' ? was.file : path.join(dataDir, SCRIPT)
  const written = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  if (was.how === 'launchd') return [...written.matchAll(/<string>(.*?)<\/string>/gs)].map((m) => m[1]!)
  return [...((was.how === 'systemd' ? /^ExecStart=(.*)$/m : /^exec (.*)$/m).exec(written)?.[1] ?? '').matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]!)
}

// It fetches files from the hub, as the hub's own agent does (agent-cert.ts).
const certificate = (paths: HubPaths) => { const config = loadConfig(paths); return config && hubCertificate(config, paths) }

async function service(paths: HubPaths, command: string[]): Promise<AgentService> {
  const { name, pid } = await discordService(paths)
  return { name, description: 'Kimaki on Discord, together with Vocorum', after: serviceName(paths), command, envFile: settingsFile(paths), env: { PATH: agentPath() }, cwd: os.homedir(), log: path.join(paths.root, 'kimaki-discord.log'), pid }
}

const ownData = (paths: HubPaths) => path.join(paths.root, 'kimaki-data')

const keptKeys = (paths: HubPaths): Keys => (fs.existsSync(settingsFile(paths)) ? keysIn(fs.readFileSync(settingsFile(paths), 'utf8')) : {})

async function startOurs(paths: HubPaths, side: DiscordSide, machineEnv: string, keys = keptKeys(paths)) {
  const command = keptCommand(machineEnv)!
  // Somebody else's Kimaki may have the usual port: ours would end it.
  const usual = portOf(side.dataDir), free = (await running(usual, side.dataDir)) !== null || (await portFree(usual))
  const { text: settings } = await agentEnv(paths, { command, lockPort: free ? usual : undefined })
  // Its projects stay in the folder it had them in.
  const own = settings.replace(/^KIMAKI_PROJECTS_ROOT=.*\n/m, ''), ca = certificate(paths)
  writeWhole(settingsFile(paths), withKeys(ca ? `${envLine(TRUSTED, ca)}\n${own}` : own, keys))
  await startAgent(await service(paths, [...command, '--data-dir', side.dataDir, '--peer-data-dir', ownData(paths), '--coordinator', 'false', '--no-autostart', ...theirChoices(await wordsOf(side.was!, side.dataDir))]), paths.root)
}

/** Starts it again where it should run: after an update stopped it (agent-update.ts). */
export async function startDiscordSide(paths: HubPaths) {
  const side = readSide(paths), machine = side?.was && (await agentHere(paths))
  if (side?.was && machine) await startOurs(paths, side, machine.env)
}
/** Once the person's devices come in, the hub names its files by another address: started again, it can read them. */
export async function trustNow(paths: HubPaths) {
  if (!discordPeer(paths) || !fs.existsSync(settingsFile(paths)) || (readEnv(settingsFile(paths))[TRUSTED] ?? null) === certificate(paths)) return
  if (await notWhileUpdating(paths).then(() => false, () => true)) return
  await stopDiscordSide(paths)
  await startDiscordSide(paths)
}
export async function stopDiscordSide(paths: HubPaths) {
  if (discordPeer(paths)) await stopAgent(await discordService(paths))
}

// --- the steps

async function agentHere(paths: HubPaths): Promise<{ machine: string; env: string } | null> {
  const { agentOfThisComputer } = await import('../connect-machine.ts')
  const machine = await agentOfThisComputer(paths)
  return machine ? { machine, env: fs.readFileSync(path.join(paths.root, `${machine}.env`), 'utf8') } : null
}

const helpOf = (command: string[]) => run(command[0]!, [...command.slice(1), '--help'], { timeout: 60_000, windowsHide: true }).then((r) => r.stdout.replace(/\s+/g, ' '), () => '')
const KNOWS_PEERS = '--peer-data-dir'
const STARTED_AGAIN = 'Something on this computer starts Kimaki on Discord again. Turn that off first, then move.'
// One without it says nothing on Discord any more once the copy is off.
const ANSWERS_ALONE = 'with the copy off, Discord still answers what is written there'

/** Whether Discord goes on by itself where nothing is copied there: so with this computer's agent, or not yet. */
export async function withoutCopy(paths: HubPaths): Promise<boolean> {
  const here = await agentHere(paths).catch(() => null)
  return here !== null && (await helpOf(keptCommand(here.env)!)).includes(ANSWERS_ALONE)
}

// `pid`: without a service manager nothing starts it again once it has ended.
async function until(what: string, ms: number, pid: string, is: () => Promise<boolean>) {
  for (const end = Date.now() + ms; !(await is()); await wait(1000)) if (Date.now() > end || (fs.existsSync(pid) && runningPid(pid) === null)) throw new Error(what)
}

export async function connectDiscord(config: HubConfig, paths: HubPaths, { copy, dataDir, log = () => {}, history = true }: { copy: boolean; dataDir?: string; log?: (line: string) => void; history?: boolean }): Promise<DiscordSide> {
  const before = readSide(paths)
  if (going(before) && before!.by!.pid !== process.pid) throw new Error('Discord is being connected already.')
  const { connectMachine, runs } = await import('../connect-machine.ts')
  const found = await lookAtDiscord(before?.dataDir ?? dataDir)
  if (!found) throw new Error('There is no Kimaki on this computer that talks to Discord.')
  if (!found.servers.length) throw new Error(`${found.bot.name} is in no server on Discord.`)
  let side: DiscordSide = { dataDir: found.dataDir, bot: found.bot, you: found.you, servers: found.servers.map(({ id, name }) => ({ id, name })), copy, stage: 'look', at: '', since: before?.was ? before.since : Date.now(), ...(before?.was && { was: before.was }) }
  const say = (next: Partial<DiscordSide>) => writeJson(sideFile(paths), (side = { ...side, ...next, at: new Date().toISOString(), by: thisProcess() }))
  const rest = () => { const { by: _, ...now } = side; writeJson(sideFile(paths), (side = now)) }
  try {
    say({ stage: 'look' })
    if (!(await agentHere(paths))) {
      log('Setting up the agent on this computer first...')
      await connectMachine(config, paths, { log })
    }
    const { machine, env } = (await agentHere(paths))!
    const help = await helpOf(keptCommand(env)!)
    if (!help.includes(KNOWS_PEERS)) throw new Error(`The agent ${machine} runs a Kimaki that cannot work together with a second one.`)
    if (!copy && !help.includes(ANSWERS_ALONE)) throw new Error('Without the copy to Discord this needs a newer Kimaki, which comes with an update of Vocorum.')
    const hub = new HubAdmin(config, paths)
    log(`${found.bot.name} is in ${found.servers.map((g) => g.name).join(', ')}.`)
    if (found.you) initHub(paths, { ownerDiscordIds: [...new Set([...(loadConfig(paths)?.ownerDiscordIds ?? []), found.you.id])] })
    // Their threads are here before the first word is said in one: an answer in a thread the hub lacks is drawn nowhere.
    const { importDiscord } = await import('./import.ts')
    await importDiscord(restOf((await kimakiLogin(found.dataDir))!), loadConfig(paths)!, paths, { guilds: found.servers.map((g) => g.id), layout: true, log: () => {} })
    await joinServers(config, paths, machine, found.servers.map((g) => g.id))
    await hub.call('POST', '/admin/reload', {})
    if (found.you) await hub.call('POST', '/admin/mirror/owner', found.you)
    // Its answers on Discord are this agent's own: the history has them once.
    await hub.call('POST', `/admin/mirror/machine-bots/${encodeURIComponent(machine)}`, { discord_user_id: found.bot.id, name: found.bot.name.slice(0, 64) })
    await hub.call('POST', '/admin/discord/copy', { copy })

    let keys: Keys | undefined
    if (!side.was) {
      const at = await running(portOf(found.dataDir), found.dataDir)
      const was: Was = at ? await startedBy(at.wrapper ?? at.pid) : { how: 'off' }
      say({ stage: 'switch', was, since: Date.now() })
      log('Stopping Kimaki on Discord...')
      if (at) {
        keys = await terminalKeys(at.pid, (name) => log(`${name} has a line break in it and could not come along.`))
        await stopTheirs(was, at)
        const stopped = Date.now()
        await keepTheirs(paths, found.dataDir)
        // Two with one login would answer everything twice.
        if (was.how === 'command' && (await comesBack(found.dataDir, stopped))) throw new Error(STARTED_AGAIN)
      }
    } else say({ stage: 'switch' })
    await keepTheirs(paths, found.dataDir)
    log('Starting both together...')
    if (keys && Object.keys(keys).length) writeWhole(path.join(paths.root, `${machine}.env`), withKeys(env, keys))
    await startOurs(paths, side, env, keys)
    await renewKimaki(config, paths, machine, found.dataDir, true)
    // Not only that one answers there: theirs could, started again by what this hub does not know.
    const ours = async () => { const at = await running(portOf(found.dataDir), found.dataDir); return !!at && (await commandOf(at.pid)).command?.includes(KNOWS_PEERS) === true }
    const { port, pid } = await discordService(paths), itsPid = path.join(paths.root, 'kimaki.pid')
    await until('Kimaki on Discord did not come online. Its log says why: kimaki-discord.log in the hub\'s folder', 180_000, pid, async () => { const status = await statusOf(port, found.dataDir); return status !== null && status !== 'starts' && (await ours()) })
    await until('The agent did not come online again. Its log says why: kimaki.log in the hub\'s folder', 180_000, itsPid, () => runs(config, paths, machine))
    // The first time: afterwards what was chosen here since would be lost.
    if (!before?.was) {
      takeChoices(found.dataDir, ownData(paths))
      const { restartHub } = await import('../setup.ts')
      if (await dropOwnServer(paths, { machine, theirs: found.dataDir, own: ownData(paths), servers: found.servers.map((g) => g.id), restart: () => restartHub(paths, REPO) })) log('The empty server Vocorum came with is gone.')
      await until('The agent did not come online again. Its log says why: kimaki.log in the hub\'s folder', 180_000, itsPid, () => runs(loadConfig(paths)!, paths, machine))
    }
    if (history) {
      say({ stage: 'history' })
      await startHistory(paths, found.dataDir)
    }
    // One that asks the registry first, or waits by a rule of its own, comes later than it was looked for above.
    if (!(await ours())) throw new Error(STARTED_AGAIN)
    say({ stage: 'ready' })
    rest()
    return side
  } catch (error) {
    const failed = (error as Error).message
    if (side.was) {
      log(`${failed} Going back to how it was.`)
      await goBack(config, paths, side).then(() => { delete side.was }, (e: Error) => log(e.message))
    }
    say({ stage: 'failed', failed })
    rest()
    throw error
  }
}

async function joinServers(config: HubConfig, paths: HubPaths, machine: string, ids: string[]) {
  const { outsideStore } = await import('../store.ts')
  const store = outsideStore(paths)
  try {
    await store.migrate()
    const now = (await store.botGuilds()).get(machine) ?? []
    await store.setBotGuilds(machine, [...new Set([...(now.length ? now : [config.guildId]), ...ids])])
  } finally {
    store.close()
  }
}

type Reads = Record<string, { channels: number; threads: number; complete: number; whole?: boolean } | undefined>
/** How far each server was read, from the import's report. */
export const readsOf = (paths: HubPaths) => readJson<{ guilds?: Reads }>(path.join(paths.root, 'import', 'report.json'), {}).guilds ?? {}

/** What Discord has and the hub lacks. `quick`: only the chats with something newer than the last run read, once all was read. */
export async function startHistory(paths: HubPaths, dataDir: string, { quick: wanted = false } = {}) {
  const reads = readsOf(paths), quick = wanted && (readSide(paths)?.servers ?? []).every((g) => reads[g.id]?.whole)
  if ((await jobs(paths)).some((job) => job.name === 'import' && job.running)) return
  await detach(paths, 'import', ['discord', 'import', 'all', '--kimaki', dataDir, ...(quick ? ['--quick'] : [])], { cli: CLI })
}

/** The Discord side is in, with Discord and with OpenCode. */
export async function discordRuns(paths: HubPaths): Promise<boolean> {
  const dataDir = discordPeer(paths)
  if (!dataDir) return false
  const status = await statusOf((await discordService(paths)).port, dataDir)
  return status !== null && status !== 'starts'
}

// Theirs last, so the two never answer with one login.
async function goBack(config: HubConfig | null, paths: HubPaths, side: DiscordSide, { agent = true, later }: Back = {}) {
  const ours = await discordService(paths)
  await stopAgent(ours)
  await removeService(ours.name, paths)
  const keys = keptKeys(paths)
  fs.rmSync(settingsFile(paths), { force: true })
  await giveBackTheirs(paths, side.dataDir)
  if (later) later(() => startTheirs(side.was!, side.dataDir, keys, paths.root))
  else await startTheirs(side.was!, side.dataDir, keys, paths.root)
  const { was: _, ...left } = side
  writeJson(sideFile(paths), left)
  const machine = await agentHere(paths).catch(() => null)
  // The keys of his Terminal go with it.
  if (machine) writeWhole(path.join(paths.root, `${machine.machine}.env`), withKeys(machine.env, {}))
  const here = agent && config && machine
  if (here) await renewKimaki(config, paths, here.machine, side.dataDir, false)
}

async function removeService(name: string, paths: HubPaths) {
  const manager = await serviceManager()
  if (manager === 'systemd' && fs.existsSync(systemdFile(name))) {
    await text('systemctl', ['--user', 'disable', name])
    fs.rmSync(systemdFile(name))
    await text('systemctl', ['--user', 'daemon-reload'])
  } else if (manager === 'launchd') fs.rmSync(launchdFile(name), { force: true })
  else if (manager === 'task') {
    await (await import('../platform.ts')).removeTask(name)
    fs.rmSync(path.join(paths.root, `${name}.vbs`), { force: true })
  }
}

/** `agent`: false where the hub's own is about to be removed. `later`: is given the start of theirs instead. */
type Back = { agent?: boolean; later?: (start: () => Promise<void>) => void }

/** The person's own Kimaki runs as before; what was copied stays in Vocorum. False: nothing was connected. */
export async function disconnectDiscord(config: HubConfig | null, paths: HubPaths, back: Back = {}): Promise<boolean> {
  const side = readSide(paths)
  if (going(side)) throw new Error('Discord is being connected. Try again in a moment.')
  if (side?.was) {
    writeJson(sideFile(paths), { ...side, stage: 'back', by: thisProcess() })
    await goBack(config, paths, side, back).catch((error: Error) => {
      writeJson(sideFile(paths), { ...side, failed: error.message })
      throw error
    })
  }
  fs.rmSync(sideFile(paths), { force: true })
  return side?.was !== undefined
}

/** Neither the other's agents nor the hub are stopped under it. */
export async function notWhileUpdating(paths: HubPaths) {
  const { agentUpdating } = await import('../agent-update.ts'), { updating } = await import('../updates.ts')
  if (agentUpdating(paths)) throw new HttpError(409, 'The agent is being updated. It comes back by itself.')
  if (updating(paths)) throw new HttpError(409, 'Vocorum is being updated. Try again in a moment.')
}

/** Starts it as a job of its own: it stops and starts agents, and goes on while the hub restarts. */
export async function startDiscordJob(paths: HubPaths, argv: string[]) {
  if (going(readSide(paths))) return
  await notWhileUpdating(paths)
  await detach(paths, JOB, ['discord', ...argv], { cli: CLI, unit: (await serviceManager()) !== null })
}
