// Linux: the app under tauri-driver and WebKitWebDriver (WebDriver), in its own
// D-Bus session so a monitor sees every notification it sends. Updates run the
// AppImage itself, without a driver.

import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { AppRun, Launch } from './types.ts'

const MEASURE = path.resolve(import.meta.dirname, '../../apps/desktop/scripts/measure.mjs')
// A command put in front of every app run (a sandbox overlay, say): space separated.
const wrap = (process.env['VOCORUM_E2E_WRAP'] ?? '').split(' ').filter(Boolean)
const display = { DISPLAY: process.env['DISPLAY'] || ':0', WAYLAND_DISPLAY: process.env['WAYLAND_DISPLAY'] || 'wayland-0', XDG_RUNTIME_DIR: process.env['XDG_RUNTIME_DIR'] || '/mnt/wslg/runtime-dir' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// A run's processes (the driver pair, its D-Bus session and accessibility bus, the app and WebKit's)
// are one process group, ended whole. Ending only the first process (dbus-run-session, under the
// wrapper) left the rest running, by the dozen across runs, until the PC ran out of inotify
// instances and a release build failed.
const groups = new Set<number>()
// An AppImage unpacks itself (240 MB) at each start here and is ended before it can clean up.
const unpacked = new Set<string>()
// Before a hub takes a folder of its own, which goes with the run (tests/run-tmp.ts).
const updateLog = path.join(os.tmpdir(), 'vocorum-e2e-update.log')
process.once('exit', () => {
  for (const g of groups) try { process.kill(-g, 'SIGKILL') } catch {}
  for (const d of unpacked) fs.rmSync(d, { recursive: true, force: true })
})
function spawnGroup(command: string, args: string[], options: Parameters<typeof spawn>[2]): ChildProcess {
  const child = spawn(command, args, { ...options, detached: true })
  if (child.pid) groups.add(child.pid)
  return child
}
const alive = (group: number) => { try { process.kill(-group, 0); return true } catch { return false } }
async function endGroup(child: ChildProcess) {
  const group = child.pid
  if (!group) return
  try { process.kill(-group, 'SIGTERM') } catch {}
  for (let i = 0; i < 30 && alive(group); i++) await sleep(100)
  if (alive(group)) try { process.kill(-group, 'SIGKILL') } catch {}
  groups.delete(group)
}

function findPid(dataDir: string): number | null {
  for (const pid of fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    try {
      if (fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim() !== 'vocorum-app') continue
      if (fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(`VOCORUM_DATA_DIR=${dataDir}`)) return Number(pid)
    } catch {}
  }
  return null
}

function measure(pid: number, seconds: number) {
  const out = execFileSync('node', [MEASURE, '--pid', String(pid), '--seconds', String(seconds)], { encoding: 'utf8' })
  const json = JSON.parse(out.slice(out.indexOf('{')))
  return { memoryMB: json.memoryMB as number, cpuPercent: json.cpuPercent as number, byProcess: json.byProcess as { name: string; memoryMB: number }[] }
}

const free = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = net.createServer().once('error', () => resolve(false)).listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
  })

async function freePair() {
  for (let i = 0; i < 50; i++) {
    const port = 20_000 + Math.floor(Math.random() * 20_000)
    if ((await free(port)) && (await free(port + 1))) return port
  }
  throw new Error('no two free ports next to each other')
}

export async function launchLinux({ app, link, env = {}, profile, args = ['--pair', link] }: Launch): Promise<AppRun> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-e2e-'))
  const dataDir = profile ?? path.join(dir, 'profile')
  const monitor = path.join(dir, 'notifications.log')
  const unpack = path.join(dir, 'unpacked')
  fs.mkdirSync(unpack)
  unpacked.add(unpack)
  // Two free ports next to each other (tauri-driver and WebKitWebDriver); a random pick sometimes
  // landed on a port in use, and the app never started.
  const port = await freePair()
  const driver = process.env['VOCORUM_E2E_WEBDRIVER'] ?? 'WebKitWebDriver'
  // A desktop's own alerts, whose newest `press` takes.
  const desktop = path.join(import.meta.dirname, 'linux-alerts.py')
  const script = `python3 '${desktop}' '${dir}' > '${dir}/alerts.log' 2>&1 & dbus-monitor --session "interface='org.freedesktop.Notifications'" > '${monitor}' 2>&1 & exec tauri-driver --port ${port} --native-port ${port + 1} --native-driver '${driver}'`
  const child: ChildProcess = spawnGroup(wrap[0] ?? 'dbus-run-session', [...wrap.slice(1), ...(wrap.length ? ['dbus-run-session'] : []), '--', 'sh', '-c', script], {
    env: { ...process.env, ...display, VOCORUM_DATA_DIR: dataDir, VOCORUM_NO_APPROVAL_KEY: '1', APPIMAGE_EXTRACT_AND_RUN: '1', TMPDIR: unpack, ...env },
    stdio: ['ignore', 'ignore', fs.openSync(path.join(dir, 'driver.log'), 'w')],
  })
  const base = `http://127.0.0.1:${port}`
  let session: string | null = null
  for (let i = 0; i < 50 && !session; i++) {
    await sleep(200)
    const r = await fetch(`${base}/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ capabilities: { alwaysMatch: { 'tauri:options': { application: app, args } } } }) }).catch(() => null)
    if (r?.ok) session = ((await r.json()) as { value: { sessionId: string } }).value.sessionId
  }
  if (!session) throw new Error(`tauri-driver did not start the app (see ${dir}/driver.log)`)
  // The number and the words of each alert that stands: a later one may have taken the place of an earlier one.
  const standing = () => {
    const there = new Map<string, string>()
    const log = path.join(dir, 'alerts.log')
    for (const line of fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n') : []) {
      const [what, id, words] = line.split('\t')
      if (what === 'shown' || what === 'closed') there.delete(id!)
      if (what === 'shown') there.set(id!, words!)
    }
    return [...there]
  }
  const processes = () => {
    const all = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).flatMap((pid) => {
      try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
        return [{ pid: Number(pid), parent: Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]), name: fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim() }]
      } catch {
        return []
      }
    })
    const app = findPid(dataDir)
    const within = (pid: number): boolean => pid === app || all.some((p) => p.pid === pid && p.parent > 1 && within(p.parent))
    const pages = all.filter((p) => p.name.startsWith('WebKitWebProces') && within(p.pid))
    if (!app || !pages.length) throw new Error("the page's process was not found")
    return { app, pages: pages.map((p) => p.pid) }
  }
  return {
    dir,
    profile: dataDir,
    async eval<T>(expression: string): Promise<T> {
      const script = `const done = arguments[arguments.length - 1]; Promise.resolve().then(async () => (${expression})).then((v) => done({ v }), (e) => done({ e: String(e) }))`
      const r = await fetch(`${base}/session/${session}/execute/async`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ script, args: [] }) })
      const body = (await r.json()) as { value: { v?: T; e?: string; message?: string } }
      if (!r.ok || body.value.e || body.value.message) throw new Error(body.value.e ?? body.value.message ?? `WebDriver ${r.status}`)
      return body.value.v as T
    },
    async evalIn<T>(css: string, expression: string): Promise<T> {
      const post = async (at: string, body: object) => {
        const r = await fetch(`${base}/session/${session}/${at}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        if (!r.ok) throw new Error(`${at}: ${r.status} ${await r.text()}`)
        return ((await r.json()) as { value: unknown }).value
      }
      await post('frame', { id: await post('element', { using: 'css selector', value: css }) })
      try {
        return (await post('execute/sync', { script: `return (${expression})`, args: [] })) as T
      } finally {
        await post('frame', { id: null })
      }
    },
    crash() {
      const pid = findPid(dataDir)
      if (!pid) throw new Error('the app process is gone')
      process.kill(pid, 'SIGKILL')
    },
    async losePage() {
      for (const pid of processes().pages) process.kill(pid, 'SIGKILL')
    },
    processes,
    async measure(seconds: number) {
      const pid = findPid(dataDir)
      if (!pid) throw new Error('the app process is gone')
      return measure(pid, seconds)
    },
    async notified(text: string) {
      return fs.existsSync(monitor) && fs.readFileSync(monitor, 'utf8').includes(text)
    },
    async press(text: string) {
      const shown = standing().filter(([, words]) => words.includes(text))
      if (!shown.length) return false
      fs.writeFileSync(path.join(dir, 'press'), shown.at(-1)![0])
      return true
    },
    stands: (text: string) => standing().some(([, words]) => words.includes(text)),
    async screenshot(size) {
      if (size) {
        await fetch(`${base}/session/${session}/window/rect`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(size) })
        await sleep(800)
      }
      const r = await fetch(`${base}/session/${session}/screenshot`)
      const body = (await r.json()) as { value: string }
      if (!r.ok) throw new Error(`WebDriver screenshot ${r.status}`)
      return Buffer.from(body.value, 'base64')
    },
    async answersDialog() {
      const r = await fetch(`${base}/session/${session}/alert/accept`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
      if (!r.ok) throw new Error(`the dialog: ${r.status} ${await r.text()}`)
    },
    async actions(sources: unknown[]) {
      const r = await fetch(`${base}/session/${session}/actions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ actions: sources }) })
      if (!r.ok) throw new Error(`actions: ${r.status} ${await r.text()}`)
    },
    async stop() {
      await fetch(`${base}/session/${session}`, { method: 'DELETE' }).catch(() => {})
      await endGroup(child)
      fs.rmSync(unpack, { recursive: true, force: true })
      unpacked.delete(unpack)
    },
  }
}

// The app as a login item starts it: in the background, with no window and so no page, and no
// driver (WebDriver needs a page). Its state is read from its profile and from the hub.
export async function startLinuxHidden({ app, profile, env = {} }: { app: string; profile: string; env?: Record<string, string> }) {
  const log = path.join(path.dirname(profile), 'hidden.log')
  const child = spawnGroup(wrap[0] ?? 'dbus-run-session', [...wrap.slice(1), ...(wrap.length ? ['dbus-run-session'] : []), '--', app, '--hidden'], {
    env: { ...process.env, ...display, VOCORUM_DATA_DIR: profile, VOCORUM_NO_APPROVAL_KEY: '1', ...env },
    stdio: ['ignore', 'ignore', fs.openSync(log, 'a')],
  })
  for (let i = 0; i < 50 && !findPid(profile); i++) await sleep(200)
  if (!findPid(profile)) throw new Error(`the app did not start in the background (see ${log})`)
  return {
    log,
    async stop() {
      await endGroup(child)
      for (let i = 0; i < 25 && findPid(profile); i++) await sleep(200)
    },
  }
}

const sha256 = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

// Runs an older AppImage paired to the hub and waits until it has replaced itself with `to`.
export async function updateLinux({ from, to, link, timeoutMs = 300_000 }: { from: string; to: string; link: string; timeoutMs?: number }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-e2e-update-'))
  const dataDir = path.join(dir, 'profile')
  const file = path.join(dir, 'Vocorum.AppImage')
  fs.copyFileSync(from, file)
  fs.chmodSync(file, 0o755)
  // Releases before 0.2.4 ignore VOCORUM_DATA_DIR: keep the person's own profile aside meanwhile.
  const profiles = [path.join(os.homedir(), '.config/dev.xipz.vocorum'), path.join(os.homedir(), '.local/share/dev.xipz.vocorum')]
  const aside = profiles.filter((p) => fs.existsSync(p)).map((p) => (fs.renameSync(p, `${p}.e2e-aside`), p))
  const child = spawn(file, ['--hidden', '--pair', link], {
    env: { ...process.env, ...display, VOCORUM_DATA_DIR: dataDir, VOCORUM_NO_APPROVAL_KEY: '1', VOCORUM_UPDATE_AUTO: '1', APPIMAGE_EXTRACT_AND_RUN: '1', TMPDIR: dir },
    stdio: ['ignore', 'ignore', fs.openSync(updateLog, 'w')],
    detached: true,
  })
  child.unref()
  const want = sha256(to)
  const deadline = Date.now() + timeoutMs
  try {
    while (Date.now() < deadline) {
      await sleep(3000)
      if (sha256(file) === want) {
        // The updated app starts again on its own.
        for (let i = 0; i < 20 && !(findPid(dataDir) ?? appImagePid(file)); i++) await sleep(1000)
        return { replaced: true, running: Boolean(findPid(dataDir) ?? appImagePid(file)) }
      }
    }
    return { replaced: false, running: Boolean(findPid(dataDir) ?? appImagePid(file)) }
  } finally {
    const pid = findPid(dataDir) ?? appImagePid(file)
    if (pid) process.kill(pid)
    await sleep(1000)
    for (const p of profiles) fs.rmSync(p, { recursive: true, force: true })
    for (const p of aside) fs.renameSync(`${p}.e2e-aside`, p)
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// An app started from this AppImage (old releases do not carry VOCORUM_DATA_DIR).
function appImagePid(file: string): number | null {
  for (const pid of fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    try {
      if (fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim() !== 'vocorum-app') continue
      if (fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(`APPIMAGE=${file}`)) return Number(pid)
    } catch {}
  }
  return null
}
