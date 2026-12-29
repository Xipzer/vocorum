// What differs between Linux, macOS and Windows on the host side: where the
// tools are, which ports are listening, and the Windows service (a Task
// Scheduler task, since a real Windows service needs an administrator).

import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { envValue, HUB_NODE_FLAGS, type HubPaths } from './config.ts'
import { runningPid, writePid } from './folder-owner.ts'
import { goesOnBeside } from './memory-short.ts'
import { writeWhole } from './whole-file.ts'

export { runningPid }

const run = promisify(execFile)
export const WINDOWS = process.platform === 'win32'

// node:sqlite with statement.columns(): Node 22.16 or newer.
export const NODE_MIN = '22.16'
export function nodeSupported(version = process.versions.node) {
  const [major = 0, minor = 0] = version.split('.').map(Number)
  return major > 22 || (major === 22 && minor >= 16)
}

// Where these tools live when they are not on PATH: macOS ships Tailscale inside its app,
// and on Windows openssl usually comes with Git (its own installer's, or the one scripts/install.ps1 fetched).
const KNOWN: Record<string, string[]> = {
  openssl: WINDOWS ? [`${process.env['LOCALAPPDATA']}\\vocorum-git\\usr\\bin\\openssl.exe`, 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe', 'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe', 'C:\\Program Files\\OpenSSL-Win64\\bin\\openssl.exe'] : [],
  tailscale: process.platform === 'darwin' ? ['/Applications/Tailscale.app/Contents/MacOS/Tailscale'] : WINDOWS ? ['C:\\Program Files\\Tailscale\\tailscale.exe'] : [],
}

function inFolder(dir: string, name: string, windows = WINDOWS): string | null {
  for (const ext of windows ? (process.env['PATHEXT'] ?? '.EXE;.CMD;.BAT').split(';').flatMap((e) => [e.toLowerCase(), e]) : ['']) {
    const file = path.join(dir, name + ext)
    try { if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file } catch {}
  }
  return null
}
function onPath(name: string): string | null {
  for (const dir of (process.env['PATH'] ?? '').split(path.delimiter).filter(Boolean)) {
    const file = inFolder(dir, name)
    if (file) return file
  }
  return null
}

const between = (windows: boolean) => (windows ? ';' : ':')
/** What goes to the end of a PATH that has no Node.js: the folder of the one the hub runs on, where its npm, npx and
 *  corepack stand too. At the end, so whatever is there already is found first. */
export function nodeAfter(PATH: string, node = process.execPath, windows = WINDOWS): string {
  const dir = path.dirname(node), mark = between(windows), dirs = PATH.split(mark).filter(Boolean)
  return dirs.some((at) => inFolder(at.replace(/^"(.*)"$/, '$1'), 'node', windows)) ? '' : PATH && !PATH.endsWith(mark) ? mark + dir : dir
}
export const withNode = (PATH: string, node = process.execPath, windows = WINDOWS) => PATH + nodeAfter(PATH, node, windows)
/** What goes to the end of an agent's PATH: that, and where the `vocorum` command stands (own-command.ts), which is on
 *  no PATH on many Linux computers and Macs. On Windows it is on everybody's. */
export function agentAfter(PATH: string, node = process.execPath, windows = WINDOWS, home = os.homedir()): string {
  const after = nodeAfter(PATH, node, windows), bin = `${home}/.local/bin`
  if (windows || PATH.split(':').includes(bin) || !inFolder(bin, 'vocorum', windows)) return after
  return `${after}${/[^:]$/.test(PATH + after) ? ':' : ''}${bin}`
}
/** The PATH an agent is given. The install script puts the Node.js it brought in front for what it starts itself: an agent
 *  finds the person's own first. */
export function agentPath(PATH = process.env['PATH'] ?? '/usr/local/bin:/usr/bin:/bin', node = process.execPath, windows = WINDOWS, home = os.homedir()): string {
  const dir = path.dirname(node), mark = between(windows)
  const own = /[\\/]\.?vocorum-node([\\/]|$)/.test(dir) ? PATH.split(mark).filter((at) => at !== dir).join(mark) : PATH
  return own + agentAfter(own, node, windows, home)
}

/** Takes npm.ps1 and npx.ps1 out of the Node.js that scripts/install.ps1 fetched. An agent's shell on Windows is PowerShell, which
 *  takes them before npm.cmd and npx.cmd beside them, and Windows as it comes lets no script run. npm writes such a pair there for
 *  each program it installs with -g, too. The .cmd of the same name does the same, and needs nothing allowed. */
export function dropScripts(local = process.env['LOCALAPPDATA']): void {
  const dir = local && path.join(local, 'vocorum-node')
  if (!dir || !fs.existsSync(dir)) return
  try {
    const names = new Set(fs.readdirSync(dir))
    for (const name of names) if (name.endsWith('.ps1') && names.has(`${name.slice(0, -4)}.cmd`)) fs.rmSync(path.join(dir, name), { force: true })
  } catch (error) {
    console.error(`npm may not run for an agent here: ${(error as Error).message}`)
  }
}

const found = new Map<string, string>()
// Where a tool is: its name on PATH, or a known install location.
function whereIs(name: 'openssl' | 'tailscale'): string {
  // One that is not here may be installed while the hub runs.
  const at = found.get(name) ?? onPath(name) ?? KNOWN[name]?.find((file) => fs.existsSync(file))
  if (at) found.set(name, at)
  return at ?? name
}

/** The command to run for openssl. Tailscale is asked by tailscale() alone. */
export const tool = (name: 'openssl') => whereIs(name)

/** Asks Tailscale. The program inside its Mac app takes itself for the window app when a service starts it, as the hub is
 *  started, and answers nothing: it is told that it is the command. */
export const tailscale = (args: string[], timeout = 5000) =>
  run(whereIs('tailscale'), args, { timeout, windowsHide: true, env: { ...process.env, TAILSCALE_BE_CLI: '1' } })

async function out(cmd: string, args: string[], timeout = 8000) {
  try {
    return (await run(cmd, args, { timeout, windowsHide: true })).stdout
  } catch {
    return null
  }
}

/** Who listens, in what Windows' netstat says. Its word for that is in the language of that Windows (ABHÖREN): one that listens is
 *  known by the other end it does not have. */
export const listenersIn = (netstat: string) => netstat.split('\n').map((l) => l.trim().split(/\s+/))
  .filter((c) => c[0] === 'TCP' && /^(0\.0\.0\.0|\[::\]):0$/.test(c[2] ?? '')).map((c) => ({ at: c[1]!, pid: Number(c.at(-1)) }))

// Local addresses with a listening TCP socket ("127.0.0.1:47100", "[::1]:47100"), or null when unknown.
export async function listeningSockets(): Promise<string[] | null> {
  if (process.platform === 'linux') {
    const ss = await out('ss', ['-ltnH'])
    return ss === null ? null : ss.split('\n').map((l) => l.trim().split(/\s+/)[3] ?? '').filter(Boolean)
  }
  if (process.platform === 'darwin') {
    const lsof = await out('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fn'])
    return lsof === null ? null : lsof.split('\n').filter((l) => l.startsWith('n')).map((l) => l.slice(1))
  }
  if (WINDOWS) {
    const netstat = await out('netstat', ['-ano', '-p', 'TCP'])
    const v6 = await out('netstat', ['-ano', '-p', 'TCPv6'])
    if (netstat === null) return null
    return listenersIn(`${netstat}\n${v6 ?? ''}`).map((l) => l.at)
  }
  return null
}

/** Whether a folder stands in the PATH this person has on Windows. */
export const inUserPath = async (dir: string) => WINDOWS && ((await out('reg', ['query', 'HKCU\\Environment', '/v', 'Path'])) ?? '').toLowerCase().includes(dir.toLowerCase())

// The process listening on a loopback port (Windows: to stop a hub the task started).
export async function pidOnPort(port: number): Promise<number | null> {
  if (!WINDOWS) return null
  const netstat = await out('netstat', ['-ano', '-p', 'TCP'])
  return listenersIn(netstat ?? '').find((l) => l.at === `127.0.0.1:${port}`)?.pid ?? null
}

// --- Windows: a Task Scheduler task that starts the hub at logon, hidden, and again if it stops.

export const taskName = (service: string) => `\\Vocorum\\${service}`

// wscript runs node with no window and starts it again 5 s after it fails, like systemd's
// Restart=on-failure (Task Scheduler only retries a task that failed to start).
export function launcher(paths: HubPaths, repo: string): Buffer {
  const quote = (s: string) => `""${s}""`
  const cmd = [process.execPath, ...HUB_NODE_FLAGS, path.join(repo, 'dist', 'hub.mjs'), 'start'].map(quote).join(' ')
  const log = path.join(paths.root, 'hub.log')
  return vbsFile(`' Starts the Vocorum hub with no window. Written by vocorum setup.
Set shell = CreateObject("WScript.Shell")
shell.Environment("Process")("VOCORUM_DIR") = "${paths.root}"
shell.CurrentDirectory = "${repo}"
Do
  code = shell.Run("cmd /c ""${cmd} >> ${quote(log)} 2>&1""", 0, True)
  If code = 0 Then Exit Do
  WScript.Sleep 5000
Loop
`)
}

// wscript reads a file as this Windows' old code page unless it starts as UTF-16 does: a hub in the folder
// of somebody called Zoë never started.
const vbsFile = (text: string) => Buffer.from(`\ufeff${text}`, 'utf16le')

/** A path for a .cmd file, which cmd reads in yet another code page: the person's own folder by its variable, never by its letters. */
export function cmdPath(file: string, env = process.env): string {
  for (const name of ['LOCALAPPDATA', 'USERPROFILE']) {
    const dir = env[name]
    if (dir && file.toLowerCase().startsWith(`${dir.toLowerCase()}\\`)) return `%${name}%${file.slice(dir.length)}`
  }
  return file
}

const ps = (script: string) => out('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], 30_000)

export async function installTask(paths: HubPaths, repo: string, service: string): Promise<{ changed: boolean; file: string }> {
  const file = path.join(paths.root, 'hub-service.vbs')
  const body = launcher(paths, repo)
  const same = fs.existsSync(file) && fs.readFileSync(file).equals(body) && (await taskState(service)) !== null
  if (same) return { changed: false, file }
  fs.writeFileSync(file, body)
  await registerTask(service, file, `Vocorum hub (${paths.root})`)
  return { changed: true, file }
}

// A task that runs a .vbs launcher at logon for this user, with no administrator.
async function registerTask(service: string, launcherFile: string, description: string) {
  const name = taskName(service)
  const folder = name.slice(0, name.lastIndexOf('\\') + 1)
  const leaf = name.slice(name.lastIndexOf('\\') + 1)
  const result = await ps(
    [
      `$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument '"${launcherFile}"'`,
      `$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME`,
      // Never stopped for running long or on battery; retried if it fails to start.
      `$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew`,
      `$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited`,
      `Register-ScheduledTask -TaskPath '${folder}' -TaskName '${leaf}' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description '${description.replace(/'/g, "''")}' -Force | Out-Null`,
      `'ok'`,
    ].join('; '),
  )
  if (!result?.includes('ok')) throw new Error(`Could not register the scheduled task ${name}. Run in PowerShell: Get-ScheduledTask -TaskPath '${folder}'`)
}

// "Running", "Ready", "Disabled", or null when there is no such task.
export async function taskState(service: string): Promise<string | null> {
  const name = taskName(service)
  const stdout = await ps(`(Get-ScheduledTask -TaskPath '${name.slice(0, name.lastIndexOf('\\') + 1)}' -TaskName '${name.slice(name.lastIndexOf('\\') + 1)}' -ErrorAction SilentlyContinue).State`)
  return stdout?.trim() || null
}

// Starts the task's hub; a running one is stopped first (the task's own process and the hub's).
export async function restartTask(service: string, port: number) {
  const name = taskName(service)
  await out('schtasks', ['/End', '/TN', name])
  const pid = await pidOnPort(port)
  if (pid) await out('taskkill', ['/PID', String(pid), '/T', '/F'])
  for (let i = 0; i < 20 && (await pidOnPort(port)); i++) await new Promise((r) => setTimeout(r, 250))
  if ((await out('schtasks', ['/Run', '/TN', name])) === null) throw new Error(`schtasks could not start ${name}. Is it installed? vocorum setup`)
}

/** Starts the hub's task again when the updater ended in the middle of its restart: in earlier versions an update from
 *  the app ended with the hub. The new version's trial start leaves this beside it (update-stage.ts). */
export function taskAgain(service: string, updater: number, run: string): Buffer {
  const name = taskName(service), cut = name.lastIndexOf('\\')
  return vbsFile(`On Error Resume Next
Set files = CreateObject("Scripting.FileSystemObject")
files.DeleteFile WScript.ScriptFullName
Set processes = GetObject("winmgmts:")
For i = 1 To 3600
  If processes.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE ProcessId = ${updater}").Count = 0 Then Exit For
  WScript.Sleep 1000
Next
WScript.Sleep 3000
said = files.OpenTextFile("${run}").ReadAll
If InStr(said, """step"": ""restart""") > 0 And InStr(said, """status"": ""running""") > 0 Then
  Set tasks = CreateObject("Schedule.Service")
  tasks.Connect
  Set task = tasks.GetFolder("${name.slice(0, cut)}").GetTask("${name.slice(cut + 1)}")
  If task.State <> 4 Then task.Run Null
End If
`)
}

/** The helper that deletes these once this command and the one that started it have ended. */
export function deleter(files: string[], pids: number[]): Buffer {
  // rd, and the longest form of the path: the other ways stop at the long names in node_modules.
  return vbsFile(`Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
Set processes = GetObject("winmgmts:")
For i = 1 To 240
  If processes.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE ${pids.map((pid) => `ProcessId = ${pid}`).join(' OR ')}").Count = 0 Then Exit For
  WScript.Sleep 500
Next
WScript.Sleep 500
For Each at In Array(${files.map((file) => `"${file}"`).join(', ')})
  For i = 1 To 30
    If files.FileExists(at) Then shell.Run "cmd /c del /f /q ""\\\\?\\" & at & """", 0, True
    If files.FolderExists(at) Then shell.Run "cmd /c rd /s /q ""\\\\?\\" & at & """", 0, True
    If Not (files.FileExists(at) Or files.FolderExists(at)) Then Exit For
    WScript.Sleep 1000
  Next
Next
files.DeleteFile WScript.ScriptFullName
`)
}

/** Windows deletes no program that runs, so a helper does it after this command. */
export function deleteLater(files: string[]) {
  const file = path.join(os.tmpdir(), `vocorum-remove-${process.pid}.vbs`)
  fs.writeFileSync(file, deleter(files, [process.pid, process.ppid]))
  // Not in one of the folders it deletes. wscript and not PowerShell, which does nothing without a console.
  spawn('wscript.exe', [file], { cwd: os.tmpdir(), detached: true, stdio: 'ignore' }).unref()
}

export async function removeTask(service: string) {
  await out('schtasks', ['/Delete', '/TN', taskName(service), '/F'])
}

// --- macOS

/** As a launchd file holds it. */
export const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
export const plain = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
export const launchdLabel = (service: string) => `dev.${service}`
export const launchdFile = (service: string) => path.join(os.homedir(), `Library/LaunchAgents/${launchdLabel(service)}.plist`)

// "running", "not running", or null when launchd does not know the agent.
export async function launchdState(service: string): Promise<string | null> {
  const stdout = await out('launchctl', ['print', `gui/${process.getuid?.()}/${launchdLabel(service)}`])
  if (stdout === null) return null
  return /^\s*state = (.+)$/m.exec(stdout)?.[1]?.trim() ?? 'unknown'
}

type Exec = (cmd: string, args: string[]) => Promise<unknown>

// Loads a launchd agent, or makes sure the one that is loaded runs. changed: its file is new or was
// written again. bootout returns before the old agent is gone, and until then launchd refuses to load
// it again, so that is asked for until it is taken (9 s on a real Mac, with a hub that closes its databases). What launchd refuses for good is an error.
export async function loadLaunchd(service: string, { changed = false, restart = false, waitMs = 15_000, exec = (cmd, args) => run(cmd, args, { timeout: 15_000 }) }: { changed?: boolean; restart?: boolean; waitMs?: number; exec?: Exec } = {}): Promise<void> {
  const domain = `gui/${process.getuid?.()}`
  const target = `${domain}/${launchdLabel(service)}`
  const refused = (...args: string[]) => exec('launchctl', args).then(() => null, (e: { stderr?: string; message: string }) => e.stderr?.trim() || e.message)
  const loaded = (await refused('print', target)) === null
  let error: string | null
  if (loaded && !changed) error = await refused('kickstart', ...(restart ? ['-k'] : []), target)
  else {
    if (loaded) {
      // A file launchd cannot read would leave nothing running: the old agent stays until it can.
      const file = launchdFile(service)
      const broken = await exec('plutil', ['-lint', '-s', file]).then(() => null, (e: { stdout?: string; stderr?: string; message: string }) => e.stdout?.trim() || e.stderr?.trim() || e.message)
      if (broken !== null) throw new Error(`${launchdLabel(service)} still runs as it did: its new file is not valid (${broken})`)
      await refused('bootout', target)
    }
    const until = performance.now() + waitMs
    while ((error = await refused('bootstrap', domain, launchdFile(service))) !== null && performance.now() < until) await new Promise((r) => setTimeout(r, 500))
  }
  if (error !== null) throw new Error(`${launchdLabel(service)} could not be started: ${error}`)
}

// The service for this hub: "vocorum" for ~/.vocorum, its own name for any
// other state folder, so a second hub (or a trial run) never touches the first.
export function serviceName(paths: HubPaths) {
  if (path.resolve(paths.root) === path.join(os.homedir(), '.vocorum')) return 'vocorum'
  const base = path.basename(paths.root).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'hub'
  return `vocorum-${base}`
}
/** The service of its agent, or of its admin agent. */
export const agentServiceName = (paths: HubPaths, admin = false) =>
  admin ? `kimaki-${serviceName(paths)}-admin`.replace('kimaki-vocorum-admin', 'kimaki-admin') : `kimaki-${serviceName(paths)}`.replace(/^kimaki-vocorum$/, 'kimaki-hub')

/** Linux: whether this account's services start with the computer and go on when nobody is logged in. */
export const lingers = async () => (await out('loginctl', ['show-user', os.userInfo().username, '-p', 'Linger']))?.includes('yes') ?? false
/** Setup switched that on for the hub: uninstall takes it back. */
export const lingerMark = (paths: HubPaths) => path.join(paths.root, 'lingers')

export const backgroundPid = (paths: HubPaths) => runningPid(path.join(paths.root, 'hub.pid'))

// Is there a service manager this user can install into? Containers and WSL often have none.
// Windows: a Task Scheduler task (a real Windows service needs an administrator).
export async function serviceManager(): Promise<'systemd' | 'launchd' | 'task' | null> {
  if (process.platform === 'darwin') return 'launchd'
  if (WINDOWS) return 'task'
  if (process.platform !== 'linux') return null
  return (await out('systemctl', ['--user', 'show-environment'])) === null ? null : 'systemd'
}

// --- an agent (Kimaki) as a service: its secrets stay in its env file, read when it starts, never
// copied into the service definition. `after`: the systemd unit it starts after; `pid`: where its
// process id is kept when no service manager runs it.

export type AgentService = { name: string; description: string; command: string[]; envFile: string; env: Record<string, string>; cwd: string; log: string; after?: string; pid: string }

export const taskFile = (root: string, service: string) => path.join(root, `${service}.vbs`)
export const systemdFile = (service: string) => path.join(os.homedir(), `.config/systemd/user/${service}.service`)

export function readEnv(file: string): Record<string, string> {
  const env: Record<string, string> = {}
  if (!fs.existsSync(file)) return env
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line)
    if (m) env[m[1]!] = envValue(m[2]!)
  }
  return env
}

// Starts an agent with what this computer has: its service manager, else in the background. Run
// again it changes nothing but starts one that is stopped; a changed definition restarts it. An
// agent that could not be started is an error, never "started". keep: a definition that is there
// stays as it is (the person may have changed it).
export async function startAgent(service: AgentService, root: string, { keep = false, service: managed = true } = {}): Promise<string> {
  const manager = managed ? await serviceManager() : null
  // From here on the manager starts it.
  if (manager) fs.rmSync(startFile(service.pid), { force: true })
  if (manager === 'launchd' || manager === 'task') return installAgentService(service, root, keep)
  if (manager === 'systemd') {
    const file = systemdFile(service.name)
    const body = `[Unit]
Description=${service.description}
${service.after ? `After=${service.after}.service\n` : ''}
[Service]
Type=simple
WorkingDirectory=${service.cwd}
EnvironmentFile=${service.envFile}
${Object.entries(service.env).map(([k, v]) => unitLine(k, v)).join('')}ExecStart=${unitCommand(service.command)}
Restart=on-failure
RestartSec=10
# Kimaki's supervisor forwards one SIGTERM to the bot; signalling the whole group
# sends two, the second kills it and the unit ends "failed".
KillMode=mixed
StandardOutput=append:${service.log}
StandardError=append:${service.log}

[Install]
WantedBy=default.target
`
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
    if (before !== null && !before.includes(`EnvironmentFile=${service.envFile}\n`)) throw new Error(`${file} runs something else. Remove it, or pass --no-service.`)
    const changed = before === null || (!keep && before !== body)
    if (changed) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, body)
    }
    const control = async (...args: string[]) => {
      const error = await run('systemctl', ['--user', ...args], { timeout: 60_000 }).then(() => null, (e: { stderr?: string; message: string }) => e.stderr?.trim() || e.message)
      if (error) throw new Error(`${service.name} could not be started: ${error}`)
    }
    try { goesOnBeside(service.name) } catch (error) { console.error('[memory]', (error as Error).message) }
    await control('daemon-reload')
    await control('enable', '--now', service.name)
    if (before !== null && changed) await control('restart', service.name)
    return `systemd user unit ${service.name}.service`
  }
  let pid = runningPid(service.pid)
  if (!pid) {
    const log = fs.openSync(service.log, 'a', 0o600)
    // KIMAKI_DATA_DIR would be another Kimaki's folder.
    const { KIMAKI_DATA_DIR: _, ...env } = process.env
    const child = spawn(service.command[0]!, service.command.slice(1), { cwd: service.cwd, detached: true, stdio: ['ignore', log, log], env: { ...env, ...service.env, ...readEnv(service.envFile) } })
    const failed = await new Promise<Error | null>((resolve) => child.once('error', resolve).once('spawn', () => resolve(null)))
    fs.closeSync(log)
    if (failed) throw new Error(`${service.name} could not be started: ${failed.message}`)
    child.unref()
    pid = child.pid!
    writePid(service.pid, pid)
    writeWhole(startFile(service.pid), JSON.stringify(service))
  }
  return `in the background (pid ${pid}); it does not start after a reboot by itself`
}

/** What starts this agent now, word for word: what startAgent wrote, or what the person made of it since. Null: nothing does, or a Windows task, which is written anew each time. */
export async function agentCommand({ name, pid }: { name: string; pid: string }): Promise<string[] | null> {
  const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null)
  const manager = await serviceManager()
  if (manager === 'systemd') {
    const line = /^ExecStart=(.*)$/m.exec(read(systemdFile(name)) ?? '')?.[1]
    return line === undefined ? null : unitWords(line)
  }
  if (manager === 'launchd') {
    const words = [...(/<key>ProgramArguments<\/key><array>(.*?)<\/array>/s.exec(read(launchdFile(name)) ?? '')?.[1] ?? '').matchAll(/<string>(.*?)<\/string>/gs)].map((m) => plain(m[1]!))
    // After the shell that reads its env file.
    return words.length > 3 ? words.slice(3) : null
  }
  const started = manager === null ? read(startFile(pid)) : null
  return started ? (JSON.parse(started) as AgentService).command : null
}

// How an agent with no service manager was started, beside its process id: nothing else on this
// computer knows it after a reboot. Its secrets stay in its env file.
const startFile = (pid: string) => pid.replace(/pid$/, 'start.json')

/** Starts the agents in these folders that ran in the background and ended with the computer. One that was stopped stays so. One that does not start is said, and stops nothing: the hub is back without it. */
export async function startAgentsAgain(...roots: string[]): Promise<string[]> {
  const started: string[] = []
  for (const root of roots) for (const name of fs.existsSync(root) ? fs.readdirSync(root).filter((file) => file.endsWith('.start.json')) : []) {
    try {
      const service = JSON.parse(fs.readFileSync(path.join(root, name), 'utf8')) as AgentService
      // In a folder that was copied or moved by hand it names the agent of the old place.
      if (startFile(service.pid) !== path.join(root, name) || runningPid(service.pid)) continue
      await startAgent(service, root, { service: false })
      started.push(service.description)
    } catch (error) {
      console.error(`The agent of ${path.join(root, name)} did not start: ${(error as Error).message}`)
    }
  }
  return started
}

// Stops it and waits until it has ended; its definition stays, so it starts again with startAgent or
// with the computer. `port`: one it listens on, by which Windows finds it; 0: it writes its process id there itself.
export async function stopAgent(service: { name: string; pid: string; port: number }): Promise<void> {
  const manager = await serviceManager()
  const domain = `gui/${process.getuid?.()}`
  if (manager === 'systemd' && fs.existsSync(systemdFile(service.name))) await run('systemctl', ['--user', 'stop', service.name], { timeout: 120_000 })
  else if (manager === 'launchd') await out('launchctl', ['bootout', `${domain}/${launchdLabel(service.name)}`], 60_000)
  else if (manager === 'task') {
    await out('schtasks', ['/End', '/TN', taskName(service.name)])
    const pid = service.port ? await pidOnPort(service.port) : null
    if (pid) await out('taskkill', ['/PID', String(pid), '/T', '/F'])
  }
  if (manager === 'launchd') await gone(async () => (await launchdState(service.name)) === null, 20_000)
  if (manager === 'task' && service.port) await gone(async () => (await pidOnPort(service.port)) === null, 10_000)
  fs.rmSync(startFile(service.pid), { force: true })
  await endBackground(service.pid)
}

const gone = async (is: () => Promise<boolean>, ms: number) => {
  const until = performance.now() + ms
  while (!(await is()) && performance.now() < until) await new Promise((r) => setTimeout(r, 250))
  return is()
}

async function endBackground(file: string) {
  const pid = runningPid(file)
  if (!pid) return
  process.kill(pid)
  if (!(await gone(async () => runningPid(file) === null, 20_000))) process.kill(pid, 'SIGKILL')
  fs.rmSync(file, { force: true })
}

// --- what starts an agent, as text: a variable in it is read, and gets more at its end. All else stays as somebody wrote it.

export type Starter = 'background' | 'launchd' | 'task' | 'systemd'
type Placed = { value: string; from: number; to: number; as: (more: string) => string }

function placed(how: Exclude<Starter, 'background'>, text: string, variable: string): Placed | null {
  if (how !== 'systemd') {
    const m = new RegExp(how === 'launchd' ? `(<key>${variable}</key>\\s*<string>)([^<]*)` : `^(env\\("${variable}"\\) = ")((?:[^"\\r\\n]|"")*)`, 'm').exec(text)
    if (!m) return null
    const from = m.index + m[1]!.length, written = m[2]!
    const value = how === 'task' ? written.replace(/""/g, '"') : written.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    return { value, from, to: from + written.length, as: (more) => written + (how === 'task' ? more.replace(/"/g, '""') : xml(more)) }
  }
  const m = [...text.matchAll(new RegExp(`^Environment=(?:.*?\\s)?(["']?)${variable}=(.*)$`, 'gm'))].at(-1)
  if (!m) return null
  const quote = m[1]!, rest = m[2]!, start = m.index + m[0].length - rest.length
  const end = quote ? rest.indexOf(quote) : /^\S*/.exec(rest)![0].length
  // It goes on in the next line.
  if (end < 0 || rest.endsWith('\\')) return null
  const written = rest.slice(0, end), after = rest.slice(end)
  const value = written.replace(/%([%h])/g, (_, what) => (what === 'h' ? os.homedir() : '%'))
  if (quote) return { value, from: start, to: start + end, as: (more) => written + unitText(more) }
  // An earlier version wrote a PATH with a space in it bare, and systemd took what stands before that.
  const cut = /\S/.test(after) && !/\s["']?\w+=/.test(after)
  const whole = cut ? rest.trimEnd() : written
  return {
    value, from: start - variable.length - 1, to: start + (cut ? rest.length : end),
    as: (more) => (cut || /[\s"'\\]/.test(more) ? `"${variable}=${whole.replace(/["\\]/g, '\\$&')}${unitText(more)}"` : `${variable}=${whole}${unitText(more)}`),
  }
}
const unitText = (value: string) => value.replace(/["\\]/g, '\\$&').replace(/%/g, '%%')
// A folder with a space in it (/srv/Sam Smith) is one word.
/** A command as a unit's ExecStart says it, and back. */
export const unitCommand = (words: string[]) => words.map((word) => (/[\s"'\\;]/.test(word) || !word ? `"${unitText(word)}"` : unitText(word)).replace(/\$/g, '$$$$')).join(' ')
export const unitWords = (line: string) => lineWords(line).map((word) => word.replace(/%([%h])/g, (_, what) => (what === 'h' ? os.homedir() : '%')).replace(/\$\$/g, '$'))
/** The words of a line for a shell or systemd, without their quotes. */
export const lineWords = (line: string) => [...line.matchAll(/(?:"(?:[^"\\]|\\.)*"|'[^']*'|\\.|[^\s"'\\])+/g)].map(([word]) => word.replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'|\\(.)/g, (_, double?: string, single?: string, bare?: string) => double?.replace(/\\(.)/g, '$1') ?? single ?? bare!))
/** One variable of a unit. */
export const unitLine = (name: string, value: string) => `Environment=${/[\s"'\\]/.test(value) ? `"${name}=${unitText(value)}"` : `${name}=${unitText(value)}`}\n`

/** The same text, with more at the end of this variable; null where it has none. */
export function withMore(how: Starter, text: string, variable: string, more: (value: string) => string): string | null {
  if (how === 'background') {
    const service = JSON.parse(text) as AgentService, value = service.env[variable]
    const added = value === undefined ? null : more(value)
    return added === null ? null : !added ? text : JSON.stringify({ ...service, env: { ...service.env, [variable]: value + added } })
  }
  const at = placed(how, text, variable), added = at && more(at.value)
  return !at ? null : !added ? text : text.slice(0, at.from) + at.as(added) + text.slice(at.to)
}

/** What starts the agent with this env file here, by itself. Null: nothing the hub knows of. */
function startedWith(service: Pick<AgentService, 'name' | 'pid' | 'envFile'>): { how: Starter; file: string; text: string; /** What `systemctl edit` adds. */ beside: string } | null {
  const begun = startFile(service.pid)
  const [how, file]: [Starter, string] = fs.existsSync(begun) ? ['background', begun] : process.platform === 'darwin' ? ['launchd', launchdFile(service.name)] : WINDOWS ? ['task', taskFile(path.dirname(service.pid), service.name)] : ['systemd', systemdFile(service.name)]
  if (!fs.existsSync(file)) return null
  const text = fs.readFileSync(file, how === 'task' ? 'utf16le' : 'utf8')
  if (how === 'background') {
    // One that cannot be read starts nothing.
    try { return (JSON.parse(text) as AgentService).envFile === service.envFile ? { how, file, text, beside: '' } : null } catch { return null }
  }
  if (!text.includes(how === 'launchd' ? xml(service.envFile) : service.envFile)) return null
  const beside = how === 'systemd' && fs.existsSync(`${file}.d`) ? fs.readdirSync(`${file}.d`).filter((name) => name.endsWith('.conf')).sort().map((name) => fs.readFileSync(path.join(`${file}.d`, name), 'utf8')) : []
  return { how, file, text, beside: beside.join('\n') }
}

/** The value it gives a variable, and when it was written. */
export function definedFor(service: Pick<AgentService, 'name' | 'pid' | 'envFile'>, variable: string): { value: string | null; at: number } | null {
  const its = startedWith(service)
  if (!its) return null
  const value = its.how === 'background' ? (JSON.parse(its.text) as AgentService).env[variable] : placed(its.how, `${its.text}\n${its.beside}`, variable)?.value
  return { value: value ?? null, at: fs.statSync(its.file).mtimeMs }
}

/** Gives this variable more at its end, from the agent's next start on. Null: there is nothing to add, or he sets it in
 *  another place, which counts. Else what writes it. */
export function defineMore(service: Pick<AgentService, 'name' | 'pid' | 'envFile'>, variable: string, more: (value: string) => string): (() => Promise<void>) | null {
  const its = startedWith(service)
  if (!its || variable in readEnv(service.envFile) || (its.how === 'systemd' && placed('systemd', its.beside, variable))) return null
  const next = withMore(its.how, its.text, variable, more)
  if (next === null || next === its.text) return null
  return async () => {
    // One that is a link stays one.
    writeWhole(fs.realpathSync(its.file), its.how === 'task' ? Buffer.from(next, 'utf16le') : next)
    if (its.how === 'systemd') await run('systemctl', ['--user', 'daemon-reload'], { timeout: 30_000 })
  }
}

/** launchd starts an agent as it last read it, until it is loaded again. */
export const heldAsItWas = async (service: Pick<AgentService, 'name' | 'pid'>) =>
  process.platform === 'darwin' && !fs.existsSync(startFile(service.pid)) && (await launchdState(service.name)) !== null

/** Whether an agent runs; null where its service manager does not say. */
export async function agentRuns(service: Pick<AgentService, 'name' | 'pid'>): Promise<boolean | null> {
  if (runningPid(service.pid)) return true
  if (fs.existsSync(startFile(service.pid))) return false
  if (process.platform !== 'linux') return (await agentServiceState(service.name)) === 'running'
  if (!fs.existsSync(systemdFile(service.name))) return false
  // It ends with an error for one that is off, and says so all the same.
  const said = await run('systemctl', ['--user', 'is-active', service.name], { timeout: 8000 }).then((r) => r.stdout, (e: { stdout?: string }) => e.stdout ?? '')
  return said.trim() ? /^(active|reloading)$/.test(said.trim()) : null
}

/** Stops an agent and starts it as it was started before, with what its env file says now. */
export async function restartAgent(service: { name: string; pid: string; port: number }): Promise<void> {
  const begun = startFile(service.pid)
  if (fs.existsSync(begun)) {
    const before = JSON.parse(fs.readFileSync(begun, 'utf8')) as AgentService
    await endBackground(service.pid)
    await startAgent(before, path.dirname(service.pid), { service: false })
    return
  }
  // systemd goes on with it also when the hub ends meanwhile.
  if (process.platform === 'linux') {
    // What is written there may be newer than what it has read.
    await run('systemctl', ['--user', 'daemon-reload'], { timeout: 30_000 })
    return void (await run('systemctl', ['--user', 'restart', service.name], { timeout: 120_000 }))
  }
  await stopAgent(service)
  if (process.platform === 'darwin') await loadLaunchd(service.name)
  else if ((await out('schtasks', ['/Run', '/TN', taskName(service.name)])) === null) throw new Error(`schtasks could not start ${taskName(service.name)}`)
}

async function installAgentService(service: AgentService, root: string, keep: boolean): Promise<string> {
  if (process.platform === 'darwin') {
    const file = launchdFile(service.name)
    const args = ['/bin/sh', '-c', `set -a; . "${service.envFile}"; set +a; exec "$0" "$@"`, ...service.command]
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${launchdLabel(service.name)}</string>
<key>ProgramArguments</key><array>${args.map((a) => `<string>${xml(a)}</string>`).join('')}</array>
<key>EnvironmentVariables</key><dict>${Object.entries(service.env).map(([k, v]) => `<key>${xml(k)}</key><string>${xml(v)}</string>`).join('')}</dict>
<key>WorkingDirectory</key><string>${xml(service.cwd)}</string>
<key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict><key>Umask</key><integer>63</integer>
<key>StandardOutPath</key><string>${xml(service.log)}</string><key>StandardErrorPath</key><string>${xml(service.log)}</string>
</dict></plist>
`
    const changed = !fs.existsSync(file) || (!keep && fs.readFileSync(file, 'utf8') !== body)
    if (changed) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, body, { mode: 0o600 })
    }
    await loadLaunchd(service.name, { changed })
    return `launchd agent ${launchdLabel(service.name)}`
  }
  if (WINDOWS) {
    const file = taskFile(root, service.name)
    fs.writeFileSync(file, agentLauncher(service))
    await registerTask(service.name, file, service.description)
    await out('schtasks', ['/End', '/TN', taskName(service.name)])
    await out('schtasks', ['/Run', '/TN', taskName(service.name)])
    return `Task Scheduler task ${taskName(service.name)}`
  }
  throw new Error('No service manager here')
}

export function agentLauncher(service: Pick<AgentService, 'name' | 'command' | 'cwd' | 'description' | 'env' | 'envFile' | 'log'>): Buffer {
  const vbs = (s: string) => s.replace(/"/g, '""')
  const quote = (s: string) => `""${vbs(s)}""`
  const cmd = service.command.map(quote).join(' ')
  return vbsFile(`' Starts ${vbs(service.description)} with no window. Written by vocorum.
Set shell = CreateObject("WScript.Shell")
Set env = shell.Environment("Process")
Set file = CreateObject("ADODB.Stream")
file.Charset = "utf-8"
file.Open
file.LoadFromFile "${vbs(service.envFile)}"
For Each text In Split(file.ReadText, vbLf)
  line = Replace(text, vbCr, "")
  i = InStr(line, "=")
  If i > 1 And Left(line, 1) <> "#" Then
    value = Mid(line, i + 1)
    mark = Left(value, 1)
    If Len(value) > 1 And (mark = "'" Or mark = Chr(34)) And Right(value, 1) = mark Then value = Mid(value, 2, Len(value) - 2)
    env(Left(line, i - 1)) = value
  End If
Next
file.Close
${Object.entries({ ...service.env, VOCORUM_TASK: service.name }).map(([k, v]) => `env("${vbs(k)}") = "${vbs(v)}"`).join('\n')}
shell.CurrentDirectory = "${vbs(service.cwd)}"
Do
  code = shell.Run("cmd /c ""${cmd} >> ${quote(service.log)} 2>&1""", 0, True)
  If code = 0 Then Exit Do
  WScript.Sleep 10000
Loop
`)
}

// "running" or another state, null when not installed.
export async function agentServiceState(name: string): Promise<string | null> {
  if (process.platform === 'darwin') return launchdState(name)
  if (WINDOWS) return (await taskState(name))?.toLowerCase() ?? null
  return null
}
