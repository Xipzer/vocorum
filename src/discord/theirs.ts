// The person's own Kimaki on Discord, on a hub's computer (connect.ts) or on one that was added to a hub
// (added.ts): how it was started, stopped and started again as it was, and the hub's Kimaki in its place.
//
// It and everything it imports run on Node.js alone (tests/add-computer.test.ts): an added computer has no packages.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { envLine, hubCertificate, loadConfig, TRUSTED, type HubPaths } from '../config.ts'
import { thisProcess } from '../folder-owner.ts'
import { HttpError } from '../http-error.ts'
import { caFile, joined } from '../join-computer.ts'
import { agentEnv, keptCommand, kimakiService, portFree, renewKimaki } from '../kimaki-setup.ts'
import { noMoreBeside } from '../memory-short.ts'
import { agentPath, launchdFile, readEnv, runningPid, serviceManager, serviceName, startAgent, stopAgent, systemdFile, lineWords, unitWords, WINDOWS, type AgentService } from '../platform.ts'
import { startApart } from '../start-apart.ts'
import { flushNames, flushTree, takePlace, writeJson, writeWhole } from '../whole-file.ts'
import { kimakiLogin, openTheirs, theirKimaki } from './login.ts'
import { restOf, type DiscordRest } from './rest.ts'
import { cutsOf, discordPeer, going, readSide, sideFile, type DiscordSide, type Named, type Was } from './side.ts'
import { keysIn, terminalKeys, withKeys, type Keys } from './terminal-keys.ts'

const run = promisify(execFile)
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export const settingsFile = (paths: HubPaths) => path.join(paths.root, 'discord-side.settings')
/** Their database and start script as they were, until they have them back. */
const keptDir = (paths: HubPaths) => path.join(paths.root, 'discord-side.kept')
const SCRIPT = 'autostart.command'

const discordService = async (paths: HubPaths) => ({ name: `${(await kimakiService(paths)).replace(/^kimaki-hub$/, 'kimaki')}-discord`, pid: path.join(paths.root, 'discord-side.pid'), port: Number(readEnv(settingsFile(paths))['KIMAKI_LOCK_PORT']) || 29988 })

export type Found = { dataDir: string; bot: Named; /** Kimaki's shared bot, not one of the person's own. */ shared: boolean; you: (Named & { avatar?: string }) | null; servers: Array<Named & { icon: string | null }>; threads: number }

export type DiscordUser = { id: string; username?: string; global_name?: string | null; avatar?: string | null }
const called = (user: DiscordUser): Named => ({ id: user.id, name: user.global_name || user.username || user.id })
export const withPicture = (user: DiscordUser) => ({ ...called(user), ...(user.avatar && { avatar: user.avatar }) })

/** The Kimaki on this computer that talks to Discord, and what Discord says of it. Null: none. */
export async function lookAtDiscord(dataDir = theirKimaki()): Promise<Found | null> {
  const login = await kimakiLogin(dataDir)
  if (!login) return null
  const rest = restOf(login)
  const [me, servers, threads] = await Promise.all([rest.get<DiscordUser>('/users/@me'), rest.servers(), threadsIn(dataDir)])
  return { dataDir, bot: called(me), shared: login.api !== undefined, you: await ownerOf(rest, servers ?? [], login.api !== undefined), servers: (servers ?? []).map(({ id, name, icon }) => ({ id, name, icon: icon ?? null })), threads }
}

// A bot of one's own belongs to the account that made it. The shared one is let into a server by who runs that.
export async function ownerOf(rest: DiscordRest, servers: Array<{ id: string; owner_id?: string }>, shared: boolean): Promise<Found['you']> {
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
  const db = openTheirs(path.join(dataDir, 'kimaki.db'))
  try { return Number(db.prepare('SELECT count(*) AS n FROM thread_sessions').get()?.['n'] ?? 0) } finally { db.close() }
}

// --- the person's own Kimaki

type Running = { pid: number; wrapper: number | null }
type Status = { dataDir?: string; opencode?: { url?: string | null } }
// Only our edition writes it down; its makers' is found where it always is.
export const portOf = (dataDir: string) => { try { return Number(fs.readFileSync(path.join(dataDir, 'lock-port'), 'utf8')) || 29988 } catch { return 29988 } }

/** What the Kimaki of this folder says at its port, once Discord and OpenCode have let it in. Null: it does not run, or that one has another folder. */
async function statusOf(port: number, dataDir: string): Promise<Status | 'starts' | null> {
  const file = path.join(dataDir, 'lock-token')
  if (!fs.existsSync(file)) return null
  const answer = await fetch(`http://127.0.0.1:${port}/kimaki/status`, { method: 'POST', headers: { authorization: `Bearer ${fs.readFileSync(file, 'utf8').trim()}`, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(5000) }).catch(() => null)
  return answer?.ok ? ((await answer.json()) as Status) : answer?.status === 503 ? 'starts' : null
}

export async function running(port: number, dataDir: string): Promise<Running | null> {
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

export async function commandOf(pid: number): Promise<{ command: string[] | null; cwd: string }> {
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

/** Its service ends, and does not come up with the computer any more. */
async function serviceOff(was: Was) {
  if (was.how === 'systemd') {
    await run('systemctl', ['--user', 'disable', '--now', was.name], { timeout: 120_000 })
    // Kimaki ends on a stop with a number that systemd takes for a failure.
    await run('systemctl', ['--user', 'reset-failed', was.name], { timeout: 10_000 }).catch(() => {})
  }
  if (was.how !== 'launchd') return
  const target = `gui/${process.getuid?.()}/${was.name}`
  await text('launchctl', ['disable', target])
  await text('launchctl', ['bootout', target])
}

async function stopTheirs(was: Was, at: Running) {
  if (was.how === 'systemd' || was.how === 'launchd') await serviceOff(was)
  else try { process.kill(at.wrapper ?? at.pid) } catch {}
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
  const db = openTheirs(file)
  try { return Number(db.prepare('PRAGMA user_version').get()?.['user_version'] ?? 0) } finally { db.close() }
}

async function keepTheirs(paths: HubPaths, dataDir: string) {
  const to = keptDir(paths), part = `${to}.part`
  if (fs.existsSync(to)) return
  fs.rmSync(part, { recursive: true, force: true })
  fs.mkdirSync(part, { mode: 0o700 })
  const db = openTheirs(path.join(dataDir, 'kimaki.db'))
  try { db.prepare('VACUUM INTO ?').run(path.join(part, 'kimaki.db')) } finally { db.close() }
  const script = path.join(dataDir, SCRIPT)
  if (fs.existsSync(script)) fs.copyFileSync(script, path.join(part, SCRIPT))
  await flushTree(part)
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
    await takePlace(`${db}.part`, db)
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
  return was.how === 'systemd' ? unitWords(/^ExecStart=(.*)$/m.exec(written)?.[1] ?? '') : lineWords(/^exec (.*)$/m.exec(written)?.[1] ?? '')
}

// It fetches files from the hub, as the hub's own agent does (agent-cert.ts).
export const certificate = (paths: HubPaths) => { const config = loadConfig(paths); return config ? hubCertificate(config, paths) : joined(paths) && caFile(paths) }

async function service(paths: HubPaths, command: string[]): Promise<AgentService> {
  const { name, pid } = await discordService(paths)
  return { name, description: 'Kimaki on Discord, together with Vocorum', after: serviceName(paths), command, envFile: settingsFile(paths), env: { PATH: agentPath() }, cwd: os.homedir(), log: path.join(paths.root, 'kimaki-discord.log'), pid }
}

export const ownData = (paths: HubPaths) => path.join(paths.root, 'kimaki-data')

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
export async function stopDiscordSide(paths: HubPaths) {
  if (discordPeer(paths)) await stopAgent(await discordService(paths))
}

// --- the steps

export async function agentHere(paths: HubPaths): Promise<{ machine: string; env: string } | null> {
  const added = joined(paths)
  const machine = added ? added.machine : await (await import('../connect-machine.ts')).agentOfThisComputer(paths)
  return machine ? { machine, env: fs.readFileSync(path.join(paths.root, `${machine}.env`), 'utf8') } : null
}

export const helpOf = (command: string[]) => run(command[0]!, [...command.slice(1), '--help'], { timeout: 60_000, windowsHide: true }).then((r) => r.stdout.replace(/\s+/g, ' '), () => '')
const KNOWS_PEERS = '--peer-data-dir'
export const STARTED_AGAIN = 'Something on this computer starts Kimaki on Discord again. Turn that off first, then move.'
// One without it says nothing on Discord any more once the copy is off.
export const ANSWERS_ALONE = 'with the copy off, Discord still answers what is written there'

// `pid`: without a service manager nothing starts it again once it has ended.
async function until(what: string, ms: number, pid: string, is: () => Promise<boolean>) {
  for (const end = Date.now() + ms; !(await is()); await wait(1000)) if (Date.now() > end || (fs.existsSync(pid) && runningPid(pid) === null)) throw new Error(what)
}

type Say = (next: Partial<DiscordSide>) => void
export type Move = { side: () => DiscordSide; say: Say; log: (line: string) => void }

export const isSettled = (side: DiscordSide | null) => side?.was !== undefined && (side.settled === true || side.stage === 'ready')

/** The move of this Kimaki, written down at each step. One that fails goes back to how it was. */
export async function move(paths: HubPaths, found: Found, { copy, log, job }: { copy: boolean; log: (line: string) => void; job?: boolean }, work: (at: Move) => Promise<void>): Promise<DiscordSide> {
  const before = readSide(paths)
  let side: DiscordSide = { dataDir: found.dataDir, bot: found.bot, you: found.you, servers: found.servers.map(({ id, name }) => ({ id, name })), copy, stage: 'look', at: '', since: before?.was ? before.since : Date.now(), ...(before?.was && { was: before.was, ...(isSettled(before) && { settled: true }) }), ...(job && { job, ...cutsOf(before) }) }
  const say: Say = (next) => writeJson(sideFile(paths), (side = { ...side, ...next, at: new Date().toISOString(), by: thisProcess() }))
  const rest = () => { const { by: _, ...now } = side; writeJson(sideFile(paths), (side = now)) }
  try {
    say({ stage: 'look' })
    await work({ side: () => side, say, log })
    delete side.cuts
    say({ stage: 'ready' })
    rest()
    return side
  } catch (error) {
    const failed = (error as Error).message
    if (side.was) {
      log(`${failed} Going back to how it was.`)
      await goBack(paths, side).then(() => { delete side.was; delete side.settled }, (e: Error) => log(e.message))
    }
    say({ stage: 'failed', failed })
    rest()
    throw error
  }
}

/** Whose Kimaki is not being moved at this moment, or it is this program that does. */
export async function mayMove(paths: HubPaths, dataDir?: string): Promise<Found> {
  const before = readSide(paths)
  if (going(before) && before!.by!.pid !== process.pid) throw new Error('Discord is being connected already.')
  const found = await lookAtDiscord(before?.dataDir ?? dataDir)
  // Discord may have let it wait for minutes: moved or given back meanwhile, it is not this one's any more.
  if (JSON.stringify(readSide(paths)) !== JSON.stringify(before)) throw new Error('Discord is being connected already.')
  if (!found) throw new Error('There is no Kimaki on this computer that talks to Discord.')
  if (!found.servers.length) throw new Error(`${found.bot.name} is in no server on Discord.`)
  return found
}

/** This computer's agent, whose Kimaki can stand beside another one. */
export async function ableAgent(paths: HubPaths, copy: boolean): Promise<{ machine: string; env: string }> {
  const { machine, env } = (await agentHere(paths))!
  const help = await helpOf(keptCommand(env)!)
  if (!help.includes(KNOWS_PEERS)) throw new Error(`The agent ${machine} runs a Kimaki that cannot work together with a second one.`)
  if (!copy && !help.includes(ANSWERS_ALONE)) throw new Error('Without the copy to Discord this needs a newer Kimaki, which comes with an update of Vocorum.')
  return { machine, env }
}

/** Theirs stops, and both sides start with the hub's Kimaki. `online`: whether this computer's agent is on the hub. Answers whether it is still ours that talks to Discord. */
export async function switchOver(paths: HubPaths, { side, say, log }: Move, { machine, env, online }: { machine: string; env: string; online: () => Promise<boolean> }): Promise<{ ours: () => Promise<boolean>; agentBack: (online: () => Promise<boolean>) => Promise<void> }> {
  const { dataDir } = side(), before = side().was, at = await running(portOf(dataDir), dataDir)
  let keys: Keys | undefined
  // Cut off before theirs was stopped, it is there again with the computer.
  if (!before || (at && (await commandOf(at.pid)).command?.includes(KNOWS_PEERS) === false)) {
    const was: Was = at ? await startedBy(at.wrapper ?? at.pid) : { how: 'off' }
    if (at) keys = { ...(before && keptKeys(paths)), ...(await terminalKeys(at.pid, (name) => log(`${name} has a line break in it and could not come along.`))) }
    say({ stage: 'switch', was, since: Date.now() })
    log('Stopping Kimaki on Discord...')
    if (at && keys) {
      // Nothing else has them once it is stopped, and the computer may go off before ours has started with them.
      if (Object.keys(keys).length) writeWhole(settingsFile(paths), withKeys('', keys))
      await stopTheirs(was, at)
      const stopped = Date.now()
      await keepTheirs(paths, dataDir)
      // Two with one login would answer everything twice.
      if (was.how === 'command' && (await comesBack(dataDir, stopped))) throw new Error(STARTED_AGAIN)
    }
  } else {
    say({ stage: 'switch' })
    // Or it is only about to come up. One that is gone meanwhile needs no end.
    await serviceOff(before).catch(() => {})
  }
  await keepTheirs(paths, dataDir)
  log('Starting both together...')
  keys ??= keptKeys(paths)
  if (Object.keys(keys).length) writeWhole(path.join(paths.root, `${machine}.env`), withKeys(env, keys))
  await startOurs(paths, side(), env, keys)
  await renewKimaki(paths, machine, dataDir, true)
  // Not only that one answers there: theirs could, started again by what Vocorum does not know.
  const ours = async () => { const at = await running(portOf(dataDir), dataDir); return !!at && (await commandOf(at.pid)).command?.includes(KNOWS_PEERS) === true }
  const { port, pid } = await discordService(paths), itsPid = path.join(paths.root, 'kimaki.pid')
  await until('Kimaki on Discord did not come online. Its log says why: kimaki-discord.log in the hub\'s folder', 180_000, pid, async () => { const status = await statusOf(port, dataDir); return status !== null && status !== 'starts' && (await ours()) })
  const agentBack = (is: () => Promise<boolean>) => until('The agent did not come online again. Its log says why: kimaki.log in the hub\'s folder', 180_000, itsPid, is)
  await agentBack(online)
  return { ours, agentBack }
}

/** The Discord side is in, with Discord and with OpenCode. */
export async function discordRuns(paths: HubPaths): Promise<boolean> {
  const dataDir = discordPeer(paths)
  if (!dataDir) return false
  const status = await statusOf((await discordService(paths)).port, dataDir)
  return status !== null && status !== 'starts'
}

// Theirs last, so the two never answer with one login.
async function goBack(paths: HubPaths, side: DiscordSide, { agent = true, later }: Back = {}) {
  const ours = await discordService(paths)
  await stopAgent(ours)
  await removeService(ours.name, paths)
  const keys = keptKeys(paths)
  await giveBackTheirs(paths, side.dataDir)
  if (later) later(() => startTheirs(side.was!, side.dataDir, keys, paths.root))
  else await startTheirs(side.was!, side.dataDir, keys, paths.root)
  // Only now: cut off before, the next try has them from here.
  fs.rmSync(settingsFile(paths), { force: true })
  const { was: _, ...left } = side
  writeJson(sideFile(paths), left)
  const machine = await agentHere(paths).catch(() => null)
  // The keys of his Terminal go with it.
  if (machine) writeWhole(path.join(paths.root, `${machine.machine}.env`), withKeys(machine.env, {}))
  if (agent && machine) await renewKimaki(paths, machine.machine, side.dataDir, false)
}

async function removeService(name: string, paths: HubPaths) {
  const manager = await serviceManager()
  if (manager === 'systemd' && fs.existsSync(systemdFile(name))) {
    await text('systemctl', ['--user', 'disable', name])
    fs.rmSync(systemdFile(name))
    noMoreBeside(name)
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
export async function disconnectDiscord(paths: HubPaths, { job, ...back }: Back & { job?: boolean } = {}): Promise<boolean> {
  const now = readSide(paths), side = now && { ...now, ...cutsOf(now) }
  if (going(side)) throw new Error('Discord is being connected. Try again in a moment.')
  if (side?.was) {
    writeJson(sideFile(paths), { ...side, stage: 'back', at: new Date().toISOString(), by: thisProcess(), ...(job && { job }) })
    await goBack(paths, side, back).catch((error: Error) => {
      writeJson(sideFile(paths), { ...side, failed: error.message })
      throw error
    })
  }
  fs.rmSync(sideFile(paths), { force: true })
  return side?.was !== undefined
}

