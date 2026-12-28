// The way to new versions of Kimaki and OpenCode, and the way back, tried with the real programs:
// run it each time src/agent-programs changes. It notes what it tried in agent-programs/tried.json,
// and tests/agent-programs.test.ts fails while that is another lock.
//
//   node scripts/try-agent-programs.mjs --from kimaki@1.12.0,opencode@2.4.6     versions from npm
//   node scripts/try-agent-programs.mjs --from v0.2.95                          those of a release
//   ... --plain     the old ones are somebody's own from npm, which the hub was told to use (noted in no file)
//
// On a hub of its own, in processes and a network of its own (nothing leaves this computer, no
// systemd, no other Kimaki or OpenCode in sight), with a model that is a few lines below, so a
// question costs nothing and has one right answer:
//   1. the agent of the old versions answers a question
//   2. new versions that start, change their databases and end: once Kimaki, once OpenCode. The
//      agent must be back on the old versions, with its databases, and answer in the same thread
//   3. the new versions as they are: they must stay, and answer in that thread too
// Linux only (user namespaces). About 3 GB in the system's temporary folder (or TMPDIR), 10 minutes.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const root = path.resolve(import.meta.dirname, '..')
const PROGRAMS = path.join(root, 'src/agent-programs')
const LOCKS = ['package.json', 'package-lock.json']
const versions = (dir) => {
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  return { kimaki: json.dependencies.kimaki, opencode: json.optionalDependencies['@opencode/cli-linux-x64-baseline'] }
}

if (process.argv[2] === '--inside') await inside(process.argv[3], process.argv[4] === '--plain')
else outside()

function outside() {
  const from = process.argv[process.argv.indexOf('--from') + 1], plain = process.argv.includes('--plain')
  if (!process.argv.includes('--from') || !from) throw new Error('usage: node scripts/try-agent-programs.mjs --from <release or commit> | kimaki@<version>,opencode@<version>')
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-agent-programs-'))
  const npm = (dir, ...args) => execFileSync('npm', [...args, '--ignore-scripts', '--no-fund', '--no-audit'], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] })
  try {
    for (const dir of ['old', 'new', 'home']) fs.mkdirSync(path.join(work, dir))
    for (const file of LOCKS) fs.copyFileSync(path.join(PROGRAMS, file), path.join(work, 'new', file))
    const named = /^kimaki@([^,]+),opencode@(.+)$/.exec(from)
    if (named) {
      const json = JSON.parse(fs.readFileSync(path.join(PROGRAMS, 'package.json'), 'utf8'))
      json.dependencies.kimaki = named[1]
      for (const name of Object.keys(json.optionalDependencies)) json.optionalDependencies[name] = named[2]
      fs.writeFileSync(path.join(work, 'old/package.json'), JSON.stringify(json))
      npm(path.join(work, 'old'), 'install', '--package-lock-only')
    } else for (const file of LOCKS) fs.writeFileSync(path.join(work, 'old', file), execFileSync('git', ['show', `${from}:src/agent-programs/${file}`], { cwd: root }))
    const [old, now] = [versions(path.join(work, 'old')), versions(path.join(work, 'new'))]
    console.log(`From Kimaki ${old.kimaki} and OpenCode ${old.opencode} to ${now.kimaki} and ${now.opencode}. Getting both...`)
    for (const dir of ['old', 'new']) npm(path.join(work, dir), 'ci')
    // The hub builds itself when the code is newer than its build, which it cannot do in there.
    for (const step of [[path.join(root, 'node_modules/vite/bin/vite.js'), 'build', '--config', 'web/vite.config.ts'], ['scripts/build.mjs']]) execFileSync(process.execPath, step, { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] })
    // Only node: a Kimaki or OpenCode of this computer is not to be found.
    fs.mkdirSync(path.join(work, 'bin'))
    fs.symlinkSync(process.execPath, path.join(work, 'bin/node'))
    const done = spawnSync('unshare', ['-Urnmpf', '--mount-proc', '--kill-child', 'sh', '-c', 'mount -t tmpfs t /run && ip link set lo up && exec "$0" "$@"', process.execPath, import.meta.filename, '--inside', work, ...(plain ? ['--plain'] : [])], {
      stdio: 'inherit',
      env: { HOME: path.join(work, 'home'), USER: 'trial', LANG: 'C.UTF-8', PATH: `${path.join(work, 'bin')}:/usr/sbin:/usr/bin:/sbin:/bin` },
    })
    if (done.status !== 0) {
      process.exitCode = 1
      return
    }
    if (plain) return
    const lock = crypto.createHash('sha256').update(fs.readFileSync(path.join(PROGRAMS, 'package-lock.json'))).digest('hex')
    fs.writeFileSync(path.join(PROGRAMS, 'tried.json'), `${JSON.stringify({ lock, from: old, to: now, on: new Date().toISOString().slice(0, 10) }, null, 2)}\n`)
    console.log('Noted in src/agent-programs/tried.json. Commit it with the versions.')
  } finally {
    if (process.exitCode && process.argv.includes('--keep')) console.log(`Left in ${work}`)
    else fs.rmSync(work, { recursive: true, force: true, maxRetries: 10 })
  }
}

async function inside(work, plain) {
  const home = process.env.HOME, hub = path.join(home, '.vocorum'), own = path.join(hub, 'kimaki')
  const port = 47311, url = `http://localhost:${port}`
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const until = async (what, look, ms) => {
    for (const end = Date.now() + ms; ;) {
      const found = await look().catch(() => null)
      if (found) return found
      if (Date.now() > end) throw new Error(`${what}: not within ${ms / 1000} s`)
      await wait(500)
    }
  }
  const vocorum = (...args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(root, 'bin/vocorum.js'), ...args], { cwd: home, stdio: ['ignore', 'pipe', 'pipe'] })
    let said = ''
    for (const out of [child.stdout, child.stderr]) out.on('data', (d) => (said += d))
    child.on('close', (code) => resolve({ code, said }))
  })

  // The model: it answers "Question 3" with "Answer 3".
  http.createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    const asked = (JSON.parse(body || '{}').messages ?? []).filter((m) => m.role === 'user').map((m) => /Question (\d+)/.exec(JSON.stringify(m.content))?.[1])
    const n = asked.filter(Boolean).at(-1)
    const piece = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'a', object: 'chat.completion.chunk', created: 1, model: 'one', choices: [{ index: 0, delta, finish_reason }] })}\n\n`
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(`${piece({ role: 'assistant', content: `Answer ${n}` })}${piece({}, 'stop')}data: [DONE]\n\n`)
  }).listen(8099, '127.0.0.1')
  fs.mkdirSync(path.join(home, '.config/opencode'), { recursive: true })
  fs.writeFileSync(path.join(home, '.config/opencode/opencode.json'), JSON.stringify({
    model: 'standin/one',
    providers: { standin: { name: 'Stand-in', package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: 'http://127.0.0.1:8099/v1', apiKey: 'none' }, models: { one: { name: 'One', limit: { context: 100000, output: 1000 } } } } },
  }))

  const put = (from, to) => {
    fs.rmSync(to, { recursive: true, force: true })
    fs.mkdirSync(path.dirname(to), { recursive: true })
    execFileSync('cp', ['-al', from, to])
  }
  // A program of the new versions in a wrapper; the copy shares its files with the others, so they are replaced, not written to.
  const wrap = (file, text) => {
    fs.renameSync(file, `${file}.real`)
    fs.writeFileSync(file, text, { mode: 0o755 })
  }
  const DATA = [path.join(hub, 'kimaki-data/kimaki.db'), ...(plain ? [] : [path.join(home, '.local/share/opencode/opencode.db')])]
  const shape = () => DATA.map((file) => {
    const db = new DatabaseSync(file, { readOnly: true })
    try { return db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all() } finally { db.close() }
  })
  const SPOIL = `for (const file of ${JSON.stringify(DATA)}) {
    const db = new (require('node:sqlite').DatabaseSync)(file)
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA legacy_alter_table = ON; PRAGMA foreign_keys = OFF')
    const all = (type) => db.prepare("SELECT name FROM sqlite_master WHERE type = ? AND sql IS NOT NULL AND sql NOT LIKE 'CREATE VIRTUAL%' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%fts%'").all(type)
    for (const type of ['trigger', 'view', 'index']) for (const { name } of all(type)) db.exec('DROP ' + type + ' "' + name + '"')
    for (const { name } of all('table')) db.exec('ALTER TABLE "' + name + '" RENAME TO "' + name + '_changed"')
    db.close()
  }`
  // Runs as it is for a while, long enough to bring its databases to its own shape; then they are
  // changed so that no other version can read them, and it is over, also when it is started again.
  const once = (real, args) => `
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const over = ${JSON.stringify(path.join(home, 'over'))}
if (fs.existsSync(over)) process.exit(1)
const child = spawn(${real}, ${args}, { stdio: 'inherit' })
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => child.kill(s))
child.on('exit', (code) => process.exit(code ?? 1))
setTimeout(() => {
  child.removeAllListeners('exit')
  child.on('exit', () => { fs.writeFileSync(over, ''); ${SPOIL}; process.exit(1) })
  child.kill('SIGKILL')
}, 12000)
`
  const breaks = {
    'Kimaki starts, changes the databases and ends': (dir) => {
      const cli = path.join(dir, 'node_modules/kimaki/dist/cli.js')
      const real = path.join(path.dirname(cli), 'real.js')
      fs.renameSync(cli, real)
      fs.writeFileSync(path.join(path.dirname(cli), 'once.cjs'), once('process.execPath', `[${JSON.stringify(real.replace(dir, own))}, ...process.argv.slice(2)]`))
      // Its other commands (project list, ...) work.
      fs.writeFileSync(cli, `import { createRequire } from 'node:module'\nif (/^[a-z]/.test(process.argv[2] ?? '-')) await import('./real.js')\nelse createRequire(import.meta.url)('./once.cjs')\n`)
    },
    'OpenCode starts, changes the databases and ends': (dir) => {
      const bin = path.join(dir, 'node_modules/@opencode/cli-linux-x64-baseline/bin/opencode')
      // Any of its other commands starts an OpenCode by itself where there is none, and not through this file: once it is over, only stopping it is left.
      wrap(bin, `#!/bin/sh\n[ -f "${path.join(home, 'over')}" ] && [ "$1" != service ] && exit 1\ncase "$1" in serve) exec node "${path.join(path.dirname(bin), 'once.cjs').replace(dir, own)}" "$@" ;; *) exec "${bin.replace(dir, own)}.real" "$@" ;; esac\n`)
      fs.writeFileSync(path.join(path.dirname(bin), 'once.cjs'), once(JSON.stringify(`${bin.replace(dir, own)}.real`), 'process.argv.slice(2)'))
    },
  }

  let cookie = ''
  const ask = async (at, json) => {
    const res = await fetch(url + at, { method: json ? 'POST' : 'GET', headers: { origin: url, cookie, ...(json && { 'content-type': 'application/json' }) }, body: json && JSON.stringify(json) })
    if (!res.ok) throw new Error(`${at}: ${res.status} ${(await res.text()).slice(0, 200)}`)
    cookie ||= (res.headers.get('set-cookie') ?? '').split(';')[0]
    return res.json()
  }
  let count = 0, thread = null, general
  const said = async (id) => {
    const got = await ask(`/client/channels/${id}/messages?limit=50`)
    return (Array.isArray(got) ? got : got.messages).map((m) => m.content)
  }
  /** One question: in #general, or in the thread that has had one. */
  const question = async (when) => {
    const n = ++count
    await until('A question can be sent', () => ask(`/client/channels/${thread ?? general}/messages`, { content: `Question ${n}` }), 30_000)
    await until(`${when}: the answer to question ${n}`, async () => {
      thread ??= (await ask('/client/state')).threads.find((t) => t.parent_id === general)?.id ?? null
      return thread && (await said(thread)).some((text) => text.includes(`Answer ${n}`))
    }, 120_000)
    console.log(`  ${when}: it answers.`)
  }
  /** The new versions put in as the owner does it, with Update now. Says how it went. */
  const update = async (spoil) => {
    const [ready, note, log] = [path.join(hub, 'kimaki.ready'), path.join(hub, 'agent-update.json'), path.join(hub, 'update-agent.log')]
    put(path.join(work, 'new'), ready)
    // A plain Kimaki goes to these, and stays beside them where they fail.
    if (plain) fs.rmSync(own, { recursive: true, force: true })
    spoil?.(ready)
    const saved = () => (fs.existsSync(note) ? JSON.parse(fs.readFileSync(note, 'utf8')) : null)
    // The hub itself looks each minute, and tries to download without a network.
    await until('The hub is not busy with an update', async () => !saved()?.by, 200_000)
    fs.rmSync(log, { force: true })
    fs.rmSync(path.join(hub, 'kimaki.next'), { recursive: true, force: true })
    fs.renameSync(ready, path.join(hub, 'kimaki.next'))
    await until('Update now', () => ask('/client/hub/update/agent', {}), 60_000)
    await until('The update ends', async () => !fs.existsSync(path.join(hub, 'kimaki.next')) && !fs.existsSync(path.join(hub, 'kimaki.old')) && !saved()?.by, 420_000)
    return { failed: saved()?.failed === 'switch', log: fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => `    ${line}`).join('\n') }
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const wrong = (text) => { throw new Error(text) }
  const his = path.join(home, 'npm')
  const installed = () => versions(plain && !fs.readFileSync(path.join(hub, 'trial.env'), 'utf8').includes(`${own}/node_modules/kimaki/`) ? his : own)

  try {
    put(path.join(work, 'old'), plain ? his : own)
    if (plain) fs.symlinkSync(path.join(his, 'node_modules/@opencode/cli-linux-x64-baseline/bin/opencode'), path.join(work, 'bin/opencode'))
    const old = versions(plain ? his : own), now = versions(path.join(work, 'new'))
    const setup = await vocorum('setup', '--open', '--no-service', '--no-browser', '--port', String(port))
    if (!(await fetch(url).then(() => true, () => false))) spawn(process.execPath, [path.join(root, 'bin/vocorum.js'), 'start'], { cwd: home, detached: true, stdio: 'ignore' }).unref()
    await until('The hub starts', () => fetch(url), 60_000).catch((e) => wrong(`${e.message}\n${setup.said}`))
    await until('Signed in', () => ask('/client/auth/local', {}), 30_000)
    const connected = await vocorum('kimaki', ...(plain ? ['setup', 'trial', '--kimaki', path.join(his, 'node_modules/kimaki/dist/cli.js')] : ['connect', 'trial']))
    if (connected.code !== 0) wrong(`Not connected: ${connected.said}`)
    const state = await ask('/client/state')
    general = state.channels.find((c) => c.type === 0 && c.name === 'general').id
    await question(`Kimaki ${old.kimaki} and OpenCode ${old.opencode}`)
    await question('  a second one, in the same thread')

    for (const [what, spoil] of Object.entries(breaks)) {
      // His OpenCode is no part of it.
      if (plain && what.startsWith('OpenCode')) continue
      const before = shape()
      fs.rmSync(path.join(home, 'over'), { force: true })
      const { failed, log } = await update(spoil)
      console.log(`New versions, and ${what}:\n${log}`)
      if (!failed) wrong('They were taken all the same')
      if (!fs.existsSync(path.join(home, 'over'))) wrong('The databases were never changed, so this tried nothing')
      if (!same(installed(), old)) wrong(`Now installed: ${JSON.stringify(installed())}`)
      await question('  back on the old versions, in the same thread')
      if (!same(shape(), before)) wrong('The databases are not as they were')
    }

    const before = shape()
    const { failed, log } = await update()
    console.log(`The new versions as they are:\n${log}`)
    if (failed || installed().kimaki !== now.kimaki) wrong('They were not taken')
    await question(`Kimaki ${now.kimaki} and OpenCode ${now.opencode}, in the same thread`)
    const changed = shape().map((s, i) => (same(s, before[i]) ? 'no' : 'yes'))
    console.log(`  These versions change the database of Kimaki: ${changed[0]}; of OpenCode: ${changed[1] ?? 'not looked at'}.`)
    process.exit(0)
  } catch (error) {
    console.error(`\nFAILED: ${error.message}`)
    if (thread) console.error(`The thread: ${JSON.stringify(await said(thread).catch((e) => e.message))}`)
    for (const log of ['hub.log', 'kimaki.log', 'update-agent.log', 'kimaki-data/kimaki.log']) {
      const file = path.join(hub, log)
      if (fs.existsSync(file)) console.error(`\n${log}:\n${fs.readFileSync(file, 'utf8').trim().split('\n').slice(-25).join('\n')}`)
    }
    process.exit(1)
  }
}
