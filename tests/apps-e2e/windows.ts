// Windows, driven from WSL: the NSIS installer installs for the current user,
// the app runs with WebView2's debugging port open to localhost only, and a
// small node.exe bridge evaluates in its page. Notifications are read back from
// Windows' toast history.
//
// On a PC where the person has Vocorum installed, nothing of theirs is touched: the
// release's program runs from the test folder with its own profile, and the checks
// that need the installed app (installing, updating, the notification) are left out.

import { execFile, execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { promisify } from 'node:util'
import type { AppRun } from './types.ts'

const POWERSHELL = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function ps(command: string): string {
  return execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', cwd: '/mnt/c' }).replace(/\r/g, '').trim()
}
/** Behind a locked screen the app tells the hub that nobody looks. */
export const isLocked = () => ps('@(Get-Process LogonUI -ErrorAction SilentlyContinue).Count') !== '0'
const toWsl = (p: string) => execFileSync('wslpath', ['-u', p], { encoding: 'utf8' }).trim()
const quote = (s: string) => `'${s.replace(/'/g, "''")}'`

const local = ps('$env:LOCALAPPDATA')
const work = `${local}\\VocorumE2E`
const installed = `${local}\\Vocorum\\vocorum-app.exe`
const node = ps('(Get-Command node).Source')

// The person's own Vocorum is on this PC.
export const occupied = fs.existsSync(toWsl(installed))

// The throwaway hub listens before Windows forwards WSL's ports. Windows' clock can also be a
// few seconds behind WSL, so TLS rejects a freshly issued server certificate as not yet valid.
// Check both from the client's side before the app's one-shot enrolment. Never retry a pairing.
export async function waitForEnrolment(link: string, serverCert: string) {
  const params = new URL(link).searchParams
  const port = Number(params.get('hp'))
  if (params.get('a') !== '127.0.0.1' || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Expected a loopback test hub')
  const { stdout } = await promisify(execFile)('/mnt/c/Windows/System32/curl.exe', [
    '-q', '--noproxy', '*', '--fail', '--silent', '--show-error', '--max-time', '2',
    '--retry-connrefused', '--retry', '5', '--retry-delay', '1', `http://127.0.0.1:${port}/vocorum-ca.crt`,
  ], { cwd: '/mnt/c', encoding: 'buffer', timeout: 15_000, maxBuffer: 16 * 1024 })
  if (createHash('sha256').update(stdout).digest('hex') !== params.get('fp')) throw new Error('Windows reached the wrong test hub')
  const validFrom = Math.max(new X509Certificate(stdout).validFromDate.getTime(), new X509Certificate(fs.readFileSync(serverCert)).validFromDate.getTime())
  const ahead = validFrom - Number(ps('[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()'))
  if (!Number.isFinite(ahead) || ahead > 15_000) throw new Error('Check the Windows and WSL clocks: test hub certificate not yet valid')
  if (ahead > 0) {
    console.log(`Waiting ${ahead} ms for the test hub certificate to be valid on Windows`)
    await sleep(ahead)
  }
}

// The program under test: the installed one, or a copy in the test folder.
let program = installed
// Only what this test started: the person's app has the same process name.
const ours = `Get-Process vocorum-app -ErrorAction SilentlyContinue | ? { $_.Path -like ${quote(`${work}\\*`)}${occupied ? '' : ` -or $_.Path -eq ${quote(installed)}`} }`
const stopOurs = () => ps(`${ours} | Stop-Process -Force; exit 0`)

// The test's folder on Windows, as WSL sees it.
export const folder = () => toWsl(work)

export function prepareWindows() {
  const exe = process.env['VOCORUM_E2E_EXE']
  if (occupied && !exe) throw new Error(`Vocorum is installed on this PC (${installed}). Set VOCORUM_E2E_EXE to the release's built vocorum-app.exe to test beside it.`)
  fs.mkdirSync(toWsl(work), { recursive: true })
  if (occupied) {
    program = `${work}\\app\\vocorum-app.exe`
    fs.mkdirSync(path.dirname(toWsl(program)), { recursive: true })
    fs.copyFileSync(exe!, toWsl(program))
  }
  for (const file of ['windows-bridge.mjs']) fs.copyFileSync(path.join(import.meta.dirname, file), path.join(toWsl(work), file))
  fs.copyFileSync(path.resolve(import.meta.dirname, '../../apps/desktop/scripts/measure.mjs'), path.join(toWsl(work), 'measure.mjs'))
}

export function installWindows(installer: string) {
  const target = `${work}\\${path.basename(installer)}`
  fs.copyFileSync(installer, toWsl(target))
  stopOurs()
  ps(`Start-Process -Wait ${quote(target)} -ArgumentList '/S'; Start-Sleep 2; exit 0`)
  stopOurs()
  if (!fs.existsSync(toWsl(installed))) throw new Error('the installer did not install the app')
  return ps(`(Get-Item ${quote(installed)}).VersionInfo.ProductVersion`)
}

/** The picture the app's shortcut in a test profile has now, a path. */
export const shortcutIcon = (profile: string) => ps(`(New-Object -ComObject WScript.Shell).CreateShortcut(${quote(`${work}\\${path.basename(profile)}\\shortcuts\\Vocorum.lnk`)}).IconLocation`)

// Removes what the test put on the PC. The installed app, its notifications and its
// saved keys are removed only when the test installed them.
export function cleanWindows() {
  stopOurs()
  if (!occupied) {
    ps(`Start-Sleep 1; if (Test-Path ${quote(`${local}\\Vocorum\\uninstall.exe`)}) { Start-Process -Wait ${quote(`${local}\\Vocorum\\uninstall.exe`)} -ArgumentList '/S' }; exit 0`)
    ps(`[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null; [Windows.UI.Notifications.ToastNotificationManager]::History.Clear('dev.xipz.vocorum')`)
    // Device keys that older releases kept in Credential Manager for their test profiles.
    ps(`foreach ($c in (cmdkey /list | Select-String 'target=(\\S*dev\\.xipz\\.vocorum\\S*)' | % { $_.Matches[0].Groups[1].Value })) { cmdkey /delete:$c | Out-Null }; exit 0`)
  }
  // Windows lets go of the web view's files a moment after its processes: WSL calls that by several names.
  ps(`foreach ($n in 1..20) { Remove-Item -Recurse -Force -ErrorAction SilentlyContinue ${quote(work)}; if (!(Test-Path ${quote(work)})) { break }; Start-Sleep -Milliseconds 500 }; exit 0`)
  fs.rmSync(toWsl(work), { recursive: true, force: true })
}

function start(link: string | null, env: Record<string, string>, dataDir: string, extra: string[] = []) {
  const vars = Object.entries({ VOCORUM_DATA_DIR: dataDir, VOCORUM_NO_APPROVAL_KEY: '1', ...env })
    .map(([k, v]) => `$env:${k}=${quote(v)}`)
    .join('; ')
  const args = [...extra, ...(link ? ['--pair', `"${link}"`] : [])].map(quote).join(',')
  return Number(ps(`${vars}; (Start-Process ${quote(program)} ${args && `-ArgumentList ${args}`} -PassThru).Id`))
}

// The test's app in front of all windows, or the desktop. False: Windows did not allow it.
export const inFront = (app: boolean) => ps(`Add-Type -Name U -Namespace W -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern IntPtr GetShellWindow(); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); public delegate bool F(IntPtr h, IntPtr l); [DllImport("user32.dll")] public static extern bool EnumWindows(F f, IntPtr l); [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, System.Text.StringBuilder b, int n); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h); [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, IntPtr x);'
$p = (${ours}).Id; $w = [W.U]::GetShellWindow()
if (${app ? '$true' : '$false'}) { [W.U]::EnumWindows({ param($h, $l) $q = 0; [void][W.U]::GetWindowThreadProcessId($h, [ref]$q); $b = New-Object Text.StringBuilder 64; [void][W.U]::GetClassName($h, $b, 64); if ($q -eq $p -and [W.U]::IsWindowVisible($h) -and "$b" -eq 'Tauri Window') { $script:w = $h }; $true }, [IntPtr]::Zero) | Out-Null }
# Only a program that has just had a key pressed may do this: one that means nothing.
[W.U]::keybd_event(0xFC, 0, 0, [IntPtr]::Zero); [void][W.U]::SetForegroundWindow($w); [W.U]::keybd_event(0xFC, 0, 2, [IntPtr]::Zero); Start-Sleep -Milliseconds 400; [W.U]::GetForegroundWindow() -eq $w`) === 'True'

export async function launchWindows({ link, env = {}, profile }: { link: string; env?: Record<string, string>; profile?: string }): Promise<AppRun> {
  const port = 9300 + Math.floor(Math.random() * 500)
  const dataDir = profile ? execFileSync('wslpath', ['-w', profile], { encoding: 'utf8' }).trim() : `${work}\\profile-${port}`
  // The app's own shortcut, as the installer puts one in the Start menu: a test profile has it in its folder.
  if (!profile) ps(`New-Item -ItemType Directory -Force ${quote(`${dataDir}\\shortcuts`)} | Out-Null; $s = (New-Object -ComObject WScript.Shell).CreateShortcut(${quote(`${dataDir}\\shortcuts\\Vocorum.lnk`)}); $s.TargetPath = ${quote(program)}; $s.Save()`)
  const pid = start(profile ? null : link, { WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`, ...env }, dataDir)
  const bridge: ChildProcessWithoutNullStreams = spawn(toWsl(node), [`${work}\\windows-bridge.mjs`, String(port)], { cwd: '/mnt/c' })
  const answers = new Map<number, (m: { value?: unknown; error?: string }) => void>()
  readline.createInterface({ input: bridge.stdout }).on('line', (line) => {
    const m = JSON.parse(line) as { id: number; value?: unknown; error?: string }
    answers.get(m.id)?.(m)
    answers.delete(m.id)
  })
  let id = 0
  return {
    dir: toWsl(work),
    profile: `${toWsl(work)}/${dataDir.split('\\').at(-1)}`,
    async eval<T>(expression: string): Promise<T> {
      const n = ++id
      const answer = new Promise<{ value?: unknown; error?: string }>((resolve) => answers.set(n, resolve))
      bridge.stdin.write(JSON.stringify({ id: n, expression }) + '\n')
      const m = await answer
      if (m.error) throw new Error(m.error)
      return m.value as T
    },
    async measure(seconds: number) {
      const out = execFileSync(toWsl(node), [`${work}\\measure.mjs`, '--pid', String(pid), '--seconds', String(seconds)], { encoding: 'utf8', cwd: '/mnt/c' })
      const json = JSON.parse(out.slice(out.indexOf('{')))
      return { memoryMB: json.memoryMB as number, cpuPercent: json.cpuPercent as number, byProcess: json.byProcess as { name: string; memoryMB: number }[] }
    },
    async notified(text: string) {
      const history = ps(`[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null; foreach ($t in [Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory('dev.xipz.vocorum')) { if ($t.Content) { $t.Content.GetXml() } }`)
      return history.includes(text)
    },
    async press(text: string) {
      const all = ps(`[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null; foreach ($t in [Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory('dev.xipz.vocorum')) { if ($t.Content) { $t.Content.GetXml() } }`)
      return all.split('\n').find((xml) => xml.includes(text))?.match(/activationType="protocol"[^>]*launch="([^"]*)"|launch="([^"]*)"[^>]*activationType="protocol"/)?.slice(1).find(Boolean) ?? false
    },
    async stop() {
      bridge.kill()
      ps(`Stop-Process -Id ${pid} -ErrorAction SilentlyContinue; exit 0`)
      await sleep(1500)
    },
  }
}

// Installs `from`, pairs it, and waits until it has updated itself to `version`.
export async function updateWindows({ from, version, link, timeoutMs = 300_000 }: { from: string; version: string; link: string; timeoutMs?: number }) {
  const before = installWindows(from)
  const dataDir = `${work}\\profile-update`
  // Releases before 0.2.4 ignore VOCORUM_DATA_DIR: keep the person's own profile aside meanwhile.
  const profiles = [`${ps('$env:APPDATA')}\\dev.xipz.vocorum`, `${local}\\dev.xipz.vocorum`].map(toWsl)
  const aside = profiles.filter((p) => fs.existsSync(p)).map((p) => (fs.renameSync(p, `${p}.e2e-aside`), p))
  start(link, { VOCORUM_UPDATE_AUTO: '1' }, dataDir, ['--hidden'])
  const deadline = Date.now() + timeoutMs
  try {
    while (Date.now() < deadline) {
      await sleep(5000)
      const now = fs.existsSync(toWsl(installed)) ? ps(`(Get-Item ${quote(installed)}).VersionInfo.ProductVersion`) : ''
      if (now === version) {
        await sleep(8000)
        const running = ps(`@(Get-Process vocorum-app -ErrorAction SilentlyContinue | ? { $_.Path -eq ${quote(installed)} }).Count`)
        return { before, after: now, running: Number(running) > 0 }
      }
    }
    return { before, after: ps(`(Get-Item ${quote(installed)}).VersionInfo.ProductVersion`), running: false }
  } finally {
    stopOurs()
    await sleep(1500)
    for (const p of profiles) fs.rmSync(p, { recursive: true, force: true })
    for (const p of aside) fs.renameSync(`${p}.e2e-aside`, p)
  }
}
