// Which names do our programs ask for by themselves? Starts each one for real, with no way out, and fails if one asks for
// a name that is not in contacts.json, or goes to an address without asking. For every night, and when a version in
// src/agent-programs, src/talk-programs or pnpm-lock.yaml changes: a library can begin to report its use in any of them.
//
//   node scripts/try-contacts.mjs [hub] [agent] [talk]     without a word: all three
//   APP=<Vocorum.AppImage> node scripts/try-contacts.mjs app
//   PROGRAMS=<folder with agent/ and talk/>                 their packages, already there (npm ci of the two locks)
//
//   hub     the hub, and what its app asks it at the start. Its first look for an update comes after a minute
//   agent   Kimaki and OpenCode, connected as the app does it, with one question to a model that is a few lines below
//   app     the desktop app for Linux, new and then paired with a hub, on the display that is there (DISPLAY)
//   talk    what Talk hears and speaks with, on a model of one step: the real ones are 1 GB
//
// How: a network of its own (user namespaces, Linux only) in which every address is this computer. Its DNS server writes
// each question down with the program that asked, and answers with a made-up address; ports 80 and 443 of every address
// write down who comes, and hang up. What is said on a connection is never looked at.
// Not seen: other ports without a question before, what comes later than it waits, and what only a real answer leads to.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import dgram from 'node:dgram'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const PARTS = ['hub', 'agent', 'talk', 'app']
const allowed = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'contacts.json'), 'utf8')).names
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

if (process.argv[2] === '--inside') await inside(process.argv[3], process.argv.slice(4))
else outside(process.argv.slice(2))

function outside(asked) {
  if (asked.some((p) => !PARTS.includes(p))) throw new Error(`usage: node scripts/try-contacts.mjs [${PARTS.join('] [')}]`)
  const parts = asked.length ? asked : PARTS.filter((p) => p !== 'app')
  if (parts.includes('app') && !fs.existsSync(process.env.APP ?? '')) throw new Error('APP=<Vocorum.AppImage>: which app')
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-contacts-'))
  try {
    const programs = process.env.PROGRAMS ? path.resolve(process.env.PROGRAMS) : path.join(work, 'programs')
    for (const part of parts.filter((p) => p === 'agent' || p === 'talk')) {
      if (fs.existsSync(path.join(programs, part, 'node_modules'))) continue
      console.log(`Getting what ${part} runs on...`)
      fs.cpSync(path.join(root, `src/${part}-programs`), path.join(programs, part), { recursive: true })
      execFileSync('npm', ['ci', '--ignore-scripts', '--no-fund', '--no-audit'], { cwd: path.join(programs, part), stdio: ['ignore', 'ignore', 'inherit'] })
    }
    // The hub builds itself when the code is newer than its build, which it cannot do in there.
    for (const step of [[path.join(root, 'node_modules/vite/bin/vite.js'), 'build', '--config', 'web/vite.config.ts'], ['scripts/build.mjs']]) execFileSync(process.execPath, step, { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] })
    for (const dir of ['home', 'bin']) fs.mkdirSync(path.join(work, dir))
    fs.symlinkSync(process.execPath, path.join(work, 'bin/node'))
    fs.writeFileSync(path.join(work, 'hosts'), `127.0.0.1 localhost\n127.0.1.1 ${os.hostname()}\n`)
    fs.writeFileSync(path.join(work, 'resolv.conf'), 'nameserver 127.0.0.1\n')
    // The display's key lies in the real home or in /run, which are not there inside.
    const key = process.env.XAUTHORITY || path.join(os.homedir(), '.Xauthority'), XAUTHORITY = path.join(work, 'xauthority')
    if (parts.includes('app')) {
      if (fs.existsSync(key)) fs.copyFileSync(key, XAUTHORITY)
      // As downloaded it may not be run yet.
      const app = path.join(work, 'app.AppImage')
      fs.copyFileSync(path.resolve(process.env.APP), app)
      fs.chmodSync(app, 0o700)
      execFileSync(app, ['--appimage-extract'], { cwd: work, stdio: 'ignore' })
      fs.rmSync(app)
    }
    // Two halves of all addresses, as a whole one may stand there already; ports under 1024 are free to its own root.
    // And a network card of straw: a program that finds none, as the app's page, takes itself to be offline and asks for nothing.
    const own = `set -e
      mount -t tmpfs t /run
      ip link set lo up
      ip link add net0 type dummy
      ip addr add 203.0.113.2/24 dev net0
      ip link set net0 up
      ip route add default via 203.0.113.1 dev net0
      ip route add local 0.0.0.0/1 dev lo
      ip route add local 128.0.0.0/1 dev lo
      for f in hosts resolv.conf; do at=/etc/$f; [ ! -L $at ] || at=$(readlink -m $at); mkdir -p "$(dirname "$at")"; [ -e "$at" ] || : > "$at"; mount --bind "$WORK/$f" "$at"; done
      exec "$0" "$@"`
    // The hub looks for a new version where its folder was cloned from: for everybody else that is GitHub.
    let from = ''
    try { from = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch {}
    const github = from && { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.https://github.com/Xipzer/vocorum.insteadOf', GIT_CONFIG_VALUE_0: from }
    const done = spawnSync('unshare', ['-Urnmpf', '--mount-proc', '--kill-child', 'sh', '-c', own, process.execPath, import.meta.filename, '--inside', work, ...parts], {
      stdio: 'inherit',
      env: { DISPLAY: process.env.DISPLAY || ':0', ...(fs.existsSync(XAUTHORITY) && { XAUTHORITY }), WORK: work, PROGRAMS: programs, ...(process.env.WAIT && { WAIT: process.env.WAIT }), HOME: path.join(work, 'home'), USER: 'trial', LANG: 'C.UTF-8', ...github, PATH: `${path.join(work, 'bin')}:/usr/sbin:/usr/bin:/sbin:/bin` },
    })
    process.exitCode = done.status ?? 1
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 10 })
  }
}

async function inside(work, parts) {
  const { HOME: home, PROGRAMS: programs } = process.env
  const hub = path.join(home, '.vocorum'), port = 47311, url = `http://localhost:${port}`
  const seen = new Map(), addresses = new Map()

  /** The program behind a port of this network. It waits for our answer meanwhile, so it is there still. */
  const program = (kind, from) => {
    const hex = from.toString(16).toUpperCase().padStart(4, '0')
    const inode = [kind, `${kind}6`].flatMap((f) => fs.readFileSync(`/proc/net/${f}`, 'utf8').split('\n').slice(1)).map((l) => l.trim().split(/\s+/)).find((c) => c[1]?.endsWith(`:${hex}`) && c[9] !== '0')?.[9]
    for (const pid of fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p))) {
      try {
        if (!fs.readdirSync(`/proc/${pid}/fd`).some((fd) => { try { return fs.readlinkSync(`/proc/${pid}/fd/${fd}`) === `socket:[${inode}]` } catch { return false } })) continue
        const line = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ')
        const known = [[/opencode\S* serve/, 'opencode'], [/kimaki\/dist\/cli\.js/, 'kimaki'], [/(^|\/)git(-remote-https?)? /, 'git'], [/voice\.mjs/, 'talk (voice)'], [/talk-hears\.mjs/, 'talk (hearing)'], [/vocorum-app/, 'app'], [/WebKit(Network|Web|GPU)Process/, 'app (page)'], [/(hub\.mjs|cli\.ts|vocorum\.js) start/, 'hub']]
        return known.find(([like]) => like.test(line))?.[1] ?? line.slice(0, 120)
      } catch {}
    }
    return 'a program that has ended'
  }
  const note = (who, name) => {
    const key = `${who}\n${name}`
    if (!seen.has(key)) console.log(`  ${who} -> ${name}`)
    seen.set(key, (seen.get(key) ?? 0) + 1)
  }

  const dns = dgram.createSocket('udp4').on('message', (q, from) => {
    const labels = []
    let i = 12
    for (; q[i]; i += q[i] + 1) labels.push(q.toString('latin1', i + 1, i + 1 + q[i]))
    const name = labels.join('.').toLowerCase(), type = q.readUInt16BE(i + 1)
    note(program('udp', from.port), type === 12 ? `${name} (who has this address)` : name)
    const head = Buffer.from([q[0], q[1], 0x81, 0x80, 0, 1, 0, type === 1 ? 1 : 0, 0, 0, 0, 0])
    if (type === 1 && ![...addresses.values()].includes(name)) addresses.set(`198.18.${addresses.size >> 8}.${(addresses.size & 255) + 1}`, name)
    const at = [...addresses].find(([, n]) => n === name)?.[0]
    dns.send(Buffer.concat([head, q.subarray(12, i + 5), ...(type === 1 ? [Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, ...at.split('.').map(Number)])] : [])]), from.port, from.address)
  }).bind(53, '127.0.0.1')
  for (const p of [80, 443]) net.createServer((s) => {
    s.on('error', () => {})
    if (!s.localAddress.startsWith('127.') && !addresses.has(s.localAddress)) note(program('tcp', s.remotePort), `${s.localAddress}:${p} (no name asked for)`)
    s.destroy()
  }).listen(p, '0.0.0.0')

  const until = async (what, look, ms) => {
    for (const end = Date.now() + ms; ;) {
      const found = await look().catch(() => null)
      if (found) return found
      if (Date.now() > end) throw new Error(`${what}: not within ${ms / 1000} s`)
      await wait(500)
    }
  }
  const run = (command, args, options = {}) => new Promise((resolve) => {
    const child = spawn(command, args, { cwd: home, stdio: ['ignore', 'pipe', 'pipe'], ...options })
    let said = ''
    for (const out of [child.stdout, child.stderr]) out.on('data', (d) => (said += d))
    child.on('close', (code) => resolve({ code, said }))
  })
  const vocorum = (...args) => run(process.execPath, [path.join(root, 'bin/vocorum.js'), ...args])
  let cookie = ''
  const ask = async (at, json) => {
    const res = await fetch(url + at, { method: json ? 'POST' : 'GET', headers: { origin: url, cookie, ...(json && { 'content-type': 'application/json' }) }, body: json && JSON.stringify(json) })
    if (!res.ok) throw new Error(`${at}: ${res.status} ${(await res.text()).slice(0, 200)}`)
    cookie ||= (res.headers.get('set-cookie') ?? '').split(';')[0]
    return res.json()
  }

  const tries = {
    async hub() {
      const setup = await vocorum('setup', '--open', '--no-service', '--no-browser', '--no-agent', '--port', String(port))
      if (!(await fetch(url).then(() => true, () => false))) spawn(process.execPath, [path.join(root, 'bin/vocorum.js'), 'start'], { cwd: home, detached: true, stdio: 'ignore' }).unref()
      await until('The hub starts', () => fetch(url), 60_000).catch((e) => { throw new Error(`${e.message}\n${setup.said}`) })
      await until('Signed in', () => ask('/client/auth/local', {}), 30_000)
      // A device at an address that stands in no hosts file, as a phone's does: nobody else learns it.
      const device = net.connect({ port, host: '127.0.0.1', localAddress: '127.0.0.5' }).on('error', () => {})
      for (const at of ['/client/state', '/client/setup/reach', '/client/devices', '/client/services', '/client/computers', '/client/hub/update', '/client/talk/setup']) await ask(at)
      device.destroy()
      await wait(parts.includes('agent') ? 0 : 75_000)
    },
    async agent() {
      if (!parts.includes('hub')) await tries.hub()
      // It answers "Question 1" with "Answer 1".
      http.createServer(async (req, res) => {
        let body = ''
        for await (const part of req) body += part
        const piece = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'a', object: 'chat.completion.chunk', created: 1, model: 'one', choices: [{ index: 0, delta, finish_reason }] })}\n\n`
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.end(`${piece({ role: 'assistant', content: /Question 1/.test(body) ? 'Answer 1' : 'Hello' })}${piece({}, 'stop')}data: [DONE]\n\n`)
      }).listen(8099, '127.0.0.1')
      fs.mkdirSync(path.join(home, '.config/opencode'), { recursive: true })
      fs.writeFileSync(path.join(home, '.config/opencode/opencode.json'), JSON.stringify({
        model: 'standin/one',
        providers: { standin: { name: 'Stand-in', package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: 'http://127.0.0.1:8099/v1', apiKey: 'none' }, models: { one: { name: 'One', limit: { context: 100000, output: 1000 } } } } },
      }))
      execFileSync('cp', ['-a', path.join(programs, 'agent'), path.join(hub, 'kimaki')])
      const connected = await vocorum('kimaki', 'connect', 'trial')
      if (connected.code !== 0) throw new Error(`Not connected: ${connected.said}`)
      const general = (await ask('/client/state')).channels.find((c) => c.type === 0 && c.name === 'general').id
      await until('A question can be sent', () => ask(`/client/channels/${general}/messages`, { content: 'Question 1' }), 30_000)
      await until('The answer', async () => {
        const thread = (await ask('/client/state')).threads.find((t) => t.parent_id === general)
        const got = thread && (await ask(`/client/channels/${thread.id}/messages?limit=50`))
        return got && (Array.isArray(got) ? got : got.messages).some((m) => m.content.includes('Answer 1'))
      }, 120_000)
      await wait(75_000)
    },
    async talk() {
      const dir = path.join(programs, 'talk'), at = (name) => path.join(work, name)
      // A model of one step, y = x, as its format writes it.
      const part = (n, ...of) => { const all = Buffer.concat(of.map((x) => Buffer.from(x))); return Buffer.concat([Buffer.from([(n << 3) | 2, all.length]), all]) }
      const value = (name) => Buffer.concat([part(1, name), part(2, part(1, [8, 1], part(2, part(1, [8, 1]))))])
      fs.writeFileSync(at('one.onnx'), Buffer.concat([Buffer.from([8, 8]), part(7, part(1, part(1, 'x'), part(2, 'y'), part(4, 'Identity')), part(2, 'g'), part(11, value('x')), part(12, value('y'))), part(8, [16, 13])]))
      fs.writeFileSync(at('sounds.json'), '{"model":{"vocab":{}}}')
      fs.mkdirSync(at('voices'))
      fs.writeFileSync(at('voices/kokoro-af-heart.bin'), Buffer.alloc(522_240))
      const libs = path.join(root, 'src/talk/libs.ts')
      // Loaded as talk-run.ts and hearing.ts do it: by the program first, then in one of its own.
      fs.writeFileSync(at('talk-hears.mjs'), `
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const { loadFrom, openModel, onnx, NO_TELEMETRY } = await import(${JSON.stringify(libs)})
loadFrom(${JSON.stringify(dir)})
if (!process.send) fork(fileURLToPath(import.meta.url), [], { env: { PATH: process.env.PATH, HOME: process.env.HOME, ...NO_TELEMETRY } })
else console.log('heard', (await (await openModel(${JSON.stringify(at('one.onnx'))}, 1)).run({ x: new (onnx().Tensor)('float32', Float32Array.of(7), [1]) })).y.data[0])
setTimeout(() => process.exit(), 40_000)
`)
      const asWritten = await run(process.execPath, ['--import', 'tsx', '-e', `import(${JSON.stringify(libs)}).then((l) => console.log(JSON.stringify(l.NO_TELEMETRY ?? {})))`], { cwd: root })
      fs.copyFileSync(path.join(root, 'src/talk-programs/voice.mjs'), path.join(dir, 'voice.mjs'))
      const voice = spawn(process.execPath, [path.join(dir, 'voice.mjs'), at('one.onnx'), at('sounds.json'), at('voices')], { cwd: dir, stdio: ['pipe', 'pipe', 'inherit'], env: { PATH: process.env.PATH, HOME: home, TALK_KEY: 'made-up', ...JSON.parse(asWritten.said) } })
      const speaks = new Promise((resolve, reject) => voice.once('exit', () => reject(new Error('The voice ended by itself'))).stdout.once('data', resolve))
      const [heard] = await Promise.all([run(process.execPath, ['--import', 'tsx', at('talk-hears.mjs')], { cwd: root }), speaks])
      if (!heard.said.includes('heard 7')) throw new Error(`The hearing did not run: ${heard.said}`)
      voice.removeAllListeners('exit').kill()
    },
  }

  tries.app = async () => {
    // A hub of its own, with the address an app needs, that says a link for each word it is given.
    fs.writeFileSync(path.join(work, 'hub.mjs'), `
const { throwawayHub } = await import(${JSON.stringify(path.join(root, 'tests/apps-e2e/hub.ts'))})
const { hub, pairLink } = await throwawayHub()
// A card with a picture of Discord's in the channel it opens on: one of the few things the page may load from elsewhere.
const { clientId, secret } = await hub.store.addBot('trial'), headers = { authorization: 'Bot ' + clientId + ':' + secret, 'content-type': 'application/json' }
await hub.reload()
const api = hub.localUrl + '/api/v10', channels = await (await fetch(api + '/guilds/' + hub.options.config.guildId + '/channels', { headers })).json()
const { id } = channels.find((c) => c.name === 'general')
const sent = await fetch(api + '/channels/' + id + '/messages', { method: 'POST', headers, body: JSON.stringify({ embeds: [{ title: 'Old', image: { url: 'https://cdn.discordapp.com/attachments/1/2/old.png' } }] }) })
if (!sent.ok) throw new Error(await sent.text())
console.log('LINK ' + (await pairLink('trial')))
`)
    const its = spawn(process.execPath, ['--import', 'tsx', path.join(work, 'hub.mjs')], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] })
    let said = ''
    its.stdout.on('data', (d) => (said += d))
    const link = await until('The hub of the app starts', async () => /LINK (\S+)/.exec(said)?.[1], 60_000)
    const { DISPLAY, XAUTHORITY, PATH } = process.env
    const start = (...args) => spawn('dbus-run-session', ['--', path.join(work, 'squashfs-root/AppRun'), ...args], { cwd: home, detached: true, stdio: ['ignore', 'ignore', fs.openSync(path.join(work, 'app.log'), 'a')], env: { DISPLAY, ...(XAUTHORITY && { XAUTHORITY }), PATH, HOME: home, GDK_BACKEND: 'x11', XDG_RUNTIME_DIR: work, VOCORUM_DATA_DIR: path.join(work, 'app'), VOCORUM_NO_APPROVAL_KEY: '1' } })
    const log = () => fs.readFileSync(path.join(work, 'app.log'), 'utf8')
    // New, on its first screen; then with its hub.
    const first = start()
    await wait(30_000)
    if (first.exitCode !== null) throw new Error(`The app ended: ${log().slice(-600)}`)
    // Written by the page itself, so it was there and ran.
    const wrote = path.join(work, 'app/webview/localstorage')
    if (!fs.existsSync(wrote) || !fs.readdirSync(wrote).length) throw new Error(`The app shows no page: ${log().slice(-600)}`)
    process.kill(-first.pid, 'SIGKILL')
    const second = start('--pair', link)
    await until('The app is paired', async () => log().includes('[vocorum] paired'), 60_000).catch((e) => { throw new Error(`${e.message}\n${log().slice(-600)}`) })
    await wait(Number(process.env.WAIT ?? 75) * 1000)
    if (second.exitCode !== null) throw new Error(`The app ended: ${log().slice(-600)}`)
    process.kill(-second.pid, 'SIGKILL')
    its.kill()
    if (!seen.has('app (page)\ncdn.discordapp.com')) throw new Error('the app did not ask for the picture it was shown, so nobody knows what else it did not get to')
  }

  try {
    for (const part of parts) {
      console.log(`${part}:`)
      await tries[part]()
    }
  } catch (error) {
    console.error(`\nFAILED before it could tell: ${error.message}`)
    process.exit(2)
  }
  const wrong = [...seen].map(([key, times]) => [...key.split('\n'), times]).filter(([who, name]) => !allowed.some((a) => a.program === who && a.name === name))
  if (!wrong.length) console.log(`\nNothing else was asked for: ${seen.size} of the ${allowed.length} in contacts.json.`)
  else console.error(`\nASKED FOR, and not in scripts/contacts.json:\n${wrong.map(([who, name, times]) => `  ${who}: ${name} (${times}x)`).join('\n')}\nSwitch it off where it begins, or write it down there with its reason.`)
  process.exit(wrong.length ? 1 : 0)
}
