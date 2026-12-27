// The nightly backup and the way back as a new person has them, on Linux, macOS and Windows: a hub of its own in a home
// folder of its own, no service, no agent, made-up messages. Nothing of this computer's own hub is read or changed.
//
//   node scripts/try-backup.mjs [--to sftp:<user>@<computer>:/<an empty folder>] [--keep]
//
// Without --to the folder of his own is one beside the hub. The night is not waited for: "Back up now" is pressed.
// Each line below is something docs/recovery.md promises. Exit 0: all of it works here.
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..'), cli = path.join(root, 'bin/vocorum.js')
const WINDOWS = process.platform === 'win32', PORT = 47331, url = `http://localhost:${PORT}`
const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined)
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vbk-')))
const home = path.join(work, 'home'), first = path.join(home, '.vocorum'), second = path.join(work, 'new computer/.vocorum')
const folder = arg('--to') ?? path.join(work, 'My drive')
for (const dir of [path.join(home, 'AppData/Local'), path.dirname(second), ...(arg('--to') ? [] : [folder])]) fs.mkdirSync(dir, { recursive: true })
const kept = ['PATH', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'SSH_AUTH_SOCK', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'SystemDrive', 'ProgramFiles', 'ProgramData', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'USERNAME']
const env = {
  ...Object.fromEntries(kept.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))),
  HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData/Roaming'), LOCALAPPDATA: path.join(home, 'AppData/Local'), TMPDIR: os.tmpdir(), TEMP: os.tmpdir(), TMP: os.tmpdir(),
}
// A folder is chosen by a person at a terminal, and a script has none.
const TERMINAL = `--import=data:text/javascript,process.stdin.isTTY=process.stdout.isTTY=true`
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (what, look, ms) => {
  let last = null
  for (const end = Date.now() + ms; ;) {
    const found = await look().catch((e) => { last = e; return null })
    if (found) return found
    if (Date.now() > end) throw new Error(`${what}: not within ${ms / 1000} s${last ? ` (${last.message})` : ''}`)
    await wait(300)
  }
}
const vocorum = (dir, args, { typed = '', ...more } = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, [cli, ...args], { cwd: home, env: { ...env, VOCORUM_DIR: dir, ...more }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  let said = ''
  for (const out of [child.stdout, child.stderr]) out.on('data', (d) => (said += d))
  child.stdin.on('error', () => {}).end(typed)
  child.on('close', (code) => resolve({ code, said }))
})
const did = async (...call) => {
  const { code, said } = await vocorum(...call)
  if (code !== 0) throw new Error(`Exit ${code}\n${said.slice(-900)}`)
  return said
}

let hub = null, cookie = ''
const answers = () => fetch(url).then(() => true, () => false)
const runs = (pid) => { try { return process.kill(pid, 0) } catch { return false } }
const ended = (pid) => until('The hub ends', async () => !runs(pid) && !(await answers()), 30_000)
const start = async (dir) => {
  const log = fs.openSync(path.join(work, 'hub.log'), 'a')
  hub = spawn(process.execPath, [cli, 'start'], { cwd: home, env: { ...env, VOCORUM_DIR: dir }, stdio: ['ignore', log, log], detached: !WINDOWS, windowsHide: true })
  await until('The hub starts', answers, 60_000)
  cookie = ''
  await until('Signed in', () => call('/client/auth/local', {}), 30_000)
}
const stop = async () => {
  if (!hub) return
  const { pid } = hub
  hub = null
  try { WINDOWS ? spawnSync('taskkill', ['/pid', String(pid), '/t', '/f']) : process.kill(pid, 'SIGTERM') } catch {}
  await ended(pid)
}
const call = async (at, json, method = json ? 'POST' : 'GET') => {
  const res = await fetch(url + at, { method, headers: { origin: url, cookie, ...(json && { 'content-type': 'application/json' }) }, body: json && JSON.stringify(json) })
  cookie ||= (res.headers.get('set-cookie') ?? '').split(';')[0]
  if (!res.ok) throw new Error(`${at}: ${res.status} ${(await res.text()).slice(0, 200)}`)
  return res
}
const json = async (...of) => (await call(...of)).json()
let general
const messages = async () => { const got = await json(`/client/channels/${general}/messages?limit=80`); return Array.isArray(got) ? got : got.messages }
const send = async (content, attached) => {
  const body = attached && await (await fetch(`${url}/client/uploads`, { method: 'POST', headers: { origin: url, cookie, 'content-type': 'application/octet-stream', 'x-filename': encodeURIComponent(attached.name) }, body: attached.bytes })).json()
  await call(`/client/channels/${general}/messages`, { content, ...(body && { attachmentIds: [body.id] }) })
}
const file = { name: 'a picture of nothing.bin', bytes: crypto.randomBytes(3_000_000) }
const backUp = async () => {
  const from = Date.now()
  await call('/client/backup', {})
  const view = await until('The backup ends', async () => { const now = await json('/client/backup'); return !now.running && (now.here?.at ?? 0) >= from && now }, 180_000)
  for (const went of [view.here, view.there]) if (went?.why) throw new Error(went.why)
  return view
}
const holds = async (words, not) => {
  const there = await messages()
  for (const content of words) if (!there.some((m) => m.content === content)) throw new Error(`"${content}" is not there`)
  if (not && there.some((m) => m.content === not)) throw new Error(`"${not}" came after that night and is there`)
  const at = there.flatMap((m) => m.attachments ?? []).find((a) => a.size === file.bytes.length)
  if (!at) throw new Error('The message has no file')
  const got = Buffer.from(await (await call(new URL(at.url, url).pathname + new URL(at.url, url).search)).arrayBuffer())
  if (!got.equals(file.bytes)) throw new Error('The file is not the one that was sent')
}

let failed = false
const line = async (what, run) => {
  if (failed) return
  const from = Date.now(), error = await run().then(() => null, (e) => e)
  failed = !!error
  console.log(`${error ? 'NO ' : 'yes'}  ${what} (${((Date.now() - from) / 1000).toFixed(1)} s)${error ? `\n       ${error.message.split('\n').slice(0, 14).join('\n       ')}` : ''}`)
}

if (await answers()) { console.error(`Something answers on port ${PORT} already`); process.exit(1) }
console.log(`${os.type()} ${os.release()} ${process.arch}, Node ${process.version}`)
let key = ''
await line('A hub with messages and a file', async () => {
  await did(first, ['setup', '--open', '--no-service', '--no-browser', '--no-agent', '--port', String(PORT)])
  // Setup may have started one of its own.
  const own = await answers() && Number(/\d+/.exec(fs.readFileSync(path.join(first, 'hub.pid'), 'utf8'))[0])
  if (own) { process.kill(own, 'SIGTERM'); await ended(own) }
  await start(first)
  general = (await json('/client/state')).channels.find((c) => c.type === 0).id
  await send('Monday')
  await send('With a file', file)
  await holds(['Monday', 'With a file'])
})
await line('From the start one is made on this computer, without a word to say', async () => {
  const view = await backUp()
  if (view.choice !== 'here' || !view.here.bytes) throw new Error(JSON.stringify(view))
})
await line(arg('--to') ? 'Another computer is chosen, and says its key once' : 'A folder is chosen, and says its key once', async () => {
  const said = await did(first, ['backup', '--nightly', folder], { NODE_OPTIONS: TERMINAL })
  key = /Its key: (\S+)/.exec(said)?.[1] ?? ''
  if (!key) throw new Error(said.replace(/key: .*/g, 'key: …'))
  if ((await did(first, ['backup', '--nightly'])).includes(key)) throw new Error('It says it a second time')
})
await line('One is made there too', async () => {
  const view = await backUp()
  if (!view.there?.at || !view.there.bytes) throw new Error(JSON.stringify(view))
})
await line('The next holds what came since', async () => { await send('Tuesday'); await backUp(); await send('After the last one'); await stop() })
await line('A wrong key opens nothing, and leaves nothing', async () => {
  const { code, said } = await vocorum(second, ['restore', folder], { typed: '0000-0000-0000-0000-0000-0000\n' })
  if (code === 0 || !said.includes('That key does not open this backup.')) throw new Error(`Exit ${code}\n${said.slice(-600)}`)
  const left = fs.readdirSync(path.dirname(second))
  if (left.length) throw new Error(`Left: ${left}`)
})
await line('On a new computer all of it comes back with the key, typed in small letters', async () => {
  await did(second, ['restore', folder], { typed: `${key.toLowerCase()}\n` })
  await start(second)
  await holds(['Monday', 'With a file', 'Tuesday'], 'After the last one')
  await stop()
})
await line('On this computer the same, from the one that is kept here, and what was there is moved aside', async () => {
  await did(first, ['restore', path.join(first, 'backups/nightly'), '--replace'])
  if (!fs.readdirSync(home).some((name) => name.startsWith('.vocorum') && name !== '.vocorum')) throw new Error(`Only ${fs.readdirSync(home)}`)
  await start(first)
  await holds(['Monday', 'With a file', 'Tuesday'], 'After the last one')
  await stop()
})
await stop().catch(() => {})
if (process.argv.includes('--keep')) console.log(`Left in ${work}`)
else try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }) } catch (e) { console.log(`Not all removed: ${e.message}`) }
process.exit(failed ? 1 : 0)
