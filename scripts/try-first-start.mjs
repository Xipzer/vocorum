// A first start of the agent as a stranger's computer has it, on Linux, macOS and Windows: Kimaki and OpenCode of
// src/agent-programs in the hub's own folder, a hub of its own, a home folder of its own, no service, and a model that
// is a few lines below. Nothing of this computer's own Kimaki, OpenCode or settings is read or changed.
//
//   node scripts/try-first-start.mjs [--serve <a Kimaki package>] [--keep] [--sign-in]
//
// With --serve the package is handed out at the address src/agent-programs names (http://127.0.0.1:8099/<its name>).
// With --sign-in nobody has a plan at first: OpenCode's free models (here a stand-in at its limit) fail the question, then
// a plan is signed in (a stand-in under a real plan's name).
// Each line below is something the public page promises. Exit 0: all of it works here.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const WINDOWS = process.platform === 'win32'
const [HUB, MODEL, FILES, OPENCODE] = [47321, 8098, 8099, 49391]
const url = `http://localhost:${HUB}`
const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined)
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vfs-')))
const home = path.join(work, 'home'), hub = path.join(home, '.vocorum')
fs.mkdirSync(path.join(home, 'AppData/Local'), { recursive: true })
const system = WINDOWS ? ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'SystemDrive', 'ProgramFiles', 'ProgramData', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'USERNAME'] : ['USER', 'LOGNAME', 'SHELL', 'LANG']
const env = {
  ...Object.fromEntries(system.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))),
  HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData/Roaming'), LOCALAPPDATA: path.join(home, 'AppData/Local'), TMPDIR: os.tmpdir(), TEMP: os.tmpdir(), TMP: os.tmpdir(),
  PATH: [path.dirname(process.execPath), ...(WINDOWS ? [`${process.env.SystemRoot}\\System32`, process.env.SystemRoot, `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0`, ...(process.env.PATH ?? process.env.Path ?? '').split(';').filter((dir) => /\\git\\/i.test(`${dir}\\`))] : ['/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(path.delimiter),
}
const children = []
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
const vocorum = (...args) => new Promise((resolve) => {
  const child = spawn(process.execPath, [path.join(root, 'bin/vocorum.js'), ...args], { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let said = ''
  for (const out of [child.stdout, child.stderr]) out.on('data', (d) => (said += d))
  child.on('close', (code) => resolve({ code, said }))
})

// The model. It thinks a sentence slowly, does what the question says, and answers with the question's number.
const RUN = {
  shell: 'node -e "console.log(6*7)"',
  job: `kimaki job run --id try --label "A job" --match "step (\\d+)" --max 3 -- node -e "let n=0;const t=setInterval(()=>{console.log('step '+ ++n);if(n==3)clearInterval(t)},700)"`,
}
const seen = []
http.createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  if (req.url.startsWith('/free')) return res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '86400' }).end(JSON.stringify({ type: 'error', error: { type: 'FreeUsageLimitError', message: 'Free usage limit reached' } }))
  const { messages = [], tools = [] } = JSON.parse(body || '{}')
  const at = messages.findLastIndex((m) => m.role === 'user' && /Question \d+/.test(JSON.stringify(m.content)))
  // One message may hold two: the one that was interrupted and the one that did it. The thread's name is a question too.
  const asked = [...JSON.stringify(messages[at]?.content ?? '').replace(/thread-name=\\"[^"]*"/g, '').matchAll(/Question (\d+)(?: do: (\w+))?/g)].at(-1)
  const [, n, does] = asked ?? []
  const result = messages.slice(at + 1).find((m) => m.role === 'tool')
  const names = tools.map((tool) => tool.function?.name)
  seen.push({ n, does, result: result && JSON.stringify(result.content).slice(0, 600) })
  const piece = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: 'a', object: 'chat.completion.chunk', created: 1, model: 'one', choices: [{ index: 0, delta, finish_reason }] })}\n\n`)
  const call = (name, input) => { piece({ tool_calls: [{ index: 0, id: `call_${n}`, type: 'function', function: { name, arguments: JSON.stringify(input) } }] }); piece({}, 'tool_calls') }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  if (does === 'slow') {
    for (const word of 'I think about this for a while before I say anything at all'.split(' ')) { piece({ role: 'assistant', reasoning_content: `${word} ` }); await wait(500) }
  }
  if (!result && RUN[does]) call(names.includes('shell') ? 'shell' : 'bash', { command: RUN[does], description: 'Try it', hasSideEffect: true })
  else if (!result && does === 'page') call('kimaki_workspace', { op: 'put', id: 'try-page', file: 'try.html', title: 'A page' })
  else { piece({ role: 'assistant', content: `Answer ${n}` }); piece({}, 'stop') }
  res.end('data: [DONE]\n\n')
}).listen(MODEL, '127.0.0.1')
const served = arg('--serve')
if (served) http.createServer((req, res) => { req.url === `/${path.basename(served)}` ? fs.createReadStream(served).pipe(res) : res.writeHead(404).end() }).listen(FILES, '127.0.0.1')
fs.mkdirSync(path.join(home, '.config/opencode'), { recursive: true })
const SIGN_IN = process.argv.includes('--sign-in')
fs.writeFileSync(path.join(home, '.config/opencode/opencode.json'), JSON.stringify(SIGN_IN ? {
} : {
  model: 'standin/one',
  providers: { standin: { name: 'Stand-in', package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: `http://127.0.0.1:${MODEL}/v1`, apiKey: 'none' }, models: { one: { name: 'One', reasoning: true, limit: { context: 100000, output: 1000 } } } } },
}))

if (SIGN_IN) {
  // The list of all models, as OpenCode has it for a stranger, with two plans in it.
  const model = (id, family, cost) => ({ id, name: id, family, tool_call: true, reasoning: true, attachment: false, temperature: true, release_date: '2026-12-01', last_updated: '2026-12-01', modalities: { input: ['text'], output: ['text'] }, open_weights: false, limit: { context: 100000, output: 1000 }, cost: { input: cost, output: cost } })
  const plan = (id, api, ...models) => ({ id, name: id, env: [`${id.toUpperCase()}_API_KEY`], npm: '@ai-sdk/openai-compatible', api: `http://127.0.0.1:${MODEL}/${api}`, models: Object.fromEntries(models.map((one) => [one.id, one])) })
  env.OPENCODE_MODELS_PATH = path.join(home, 'models.json')
  fs.writeFileSync(env.OPENCODE_MODELS_PATH, JSON.stringify({ opencode: plan('opencode', 'free', model('small-free', 'small', 0)), deepseek: plan('deepseek', 'v1', model('large', 'large', 9), model('everyday-flash', 'deepseek-flash', 1), model('everyday', 'deepseek-pro', 2)) }))
}

let cookie = ''
const ask = async (at, json, method = json ? 'POST' : 'GET') => {
  const res = await fetch(url + at, { method, headers: { origin: url, cookie, ...(json && { 'content-type': 'application/json' }) }, body: json && JSON.stringify(json) })
  if (!res.ok) throw new Error(`${at}: ${res.status} ${(await res.text()).slice(0, 200)}`)
  cookie ||= (res.headers.get('set-cookie') ?? '').split(';')[0]
  return res.json().catch(() => ({}))
}
let count = 0, thread = null, general
const said = async (id) => {
  const got = await ask(`/client/channels/${id}/messages?limit=80`)
  return (Array.isArray(got) ? got : got.messages)
}
const question = async (does, more = {}) => {
  const n = ++count
  await until('A question can be sent', () => ask(`/client/channels/${thread ?? general}/messages`, { content: `Question ${n}${does ? ` do: ${does}` : ''}`, ...more }), 30_000)
  return n
}
const answered = (n, ms = 120_000) => until(`The answer to question ${n}`, async () => {
  thread ??= (await ask('/client/state')).threads.find((t) => t.parent_id === general)?.id ?? null
  return thread && (await said(thread)).some((m) => m.content.includes(`Answer ${n}`))
}, ms)

const lines = []
const line = async (what, work) => {
  const from = Date.now()
  const error = await work().then(() => null, (e) => e)
  lines.push(!error)
  console.log(`${error ? 'NO ' : 'yes'}  ${what} (${((Date.now() - from) / 1000).toFixed(1)} s)${error ? `\n       ${error.message.split('\n').slice(0, 6).join('\n       ')}` : ''}`)
  return !error
}
const end = async () => {
  // What `setup` started by itself: the hub notes its own process.
  try { process.kill(Number(/\d+/.exec(fs.readFileSync(path.join(hub, 'hub.pid'), 'utf8'))[0]), 'SIGTERM') } catch {}
  for (const child of children) try { WINDOWS ? spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']) : process.kill(-child.pid, 'SIGTERM') } catch {}
  await wait(1500)
  // OpenCode is a service of its own that Kimaki started; it is the one whose program lies in our folder.
  if (WINDOWS) spawnSync('powershell', ['-NoProfile', '-Command', `Get-Process | Where-Object { $_.Path -like '${work.replaceAll("'", "''")}*' } | Stop-Process -Force`])
  else spawnSync('pkill', ['-f', work.replaceAll('.', '\\.')])
  await wait(500)
  if (process.argv.includes('--keep')) console.log(`Left in ${work}`)
  else try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }) } catch (e) { console.log(`Not all removed: ${e.message}`) }
}
const start = (name, command, args, more = {}) => {
  const log = fs.openSync(path.join(work, `${name}.log`), 'a')
  const child = spawn(command, args, { cwd: home, env: { ...env, ...more }, stdio: ['ignore', log, log], detached: !WINDOWS, windowsHide: true })
  children.push(child)
  return child
}

if (await fetch(url).then(() => true, () => false)) { console.error(`Something answers on port ${HUB} already`); process.exit(1) }
console.log(`${os.type()} ${os.release()} ${process.arch}, Node ${process.version}`)
await line('The hub is set up and answers', async () => {
  const setup = await vocorum('setup', '--open', '--no-service', '--no-browser', '--port', String(HUB))
  if (!(await fetch(url).then(() => true, () => false))) start('hub', process.execPath, [path.join(root, 'bin/vocorum.js'), 'start'])
  await until(`The hub starts\n${setup.said.slice(-600)}`, () => fetch(url), 60_000)
  await until('Signed in', () => ask('/client/auth/local', {}), 30_000)
})
await line('Kimaki and OpenCode come into the hub\'s folder and run', async () => {
  const get = await new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url).href, '--input-type=module', '-e', `import { hubPaths } from ${JSON.stringify(new URL('../src/config.ts', import.meta.url).href)}; import { installPrograms } from ${JSON.stringify(new URL('../src/kimaki-setup.ts', import.meta.url).href)}; await installPrograms(hubPaths())`], { cwd: home, env, windowsHide: true })
    let out = ''
    for (const o of [child.stdout, child.stderr]) o.on('data', (d) => (out += d))
    child.on('close', (code) => resolve({ code, out }))
  })
  if (get.code !== 0) throw new Error(get.out.split('\n').filter((l) => /rror/.test(l)).slice(0, 4).join('\n') || get.out.slice(-400))
  // OpenCode's service has one port on a computer, and this one's own OpenCode may be on it.
  const parts = path.join(hub, 'kimaki/node_modules/@opencode')
  const opencode = fs.readdirSync(parts).map((name) => path.join(parts, name, 'bin', WINDOWS ? 'opencode.exe' : 'opencode')).find((file) => fs.existsSync(file))
  const set = spawnSync(opencode, ['service', 'set', 'port', String(OPENCODE)], { env, cwd: home, encoding: 'utf8', windowsHide: true })
  if (set.status !== 0) throw new Error(`opencode service set port: ${set.error?.message ?? set.stderr}`)
})
await line('The agent is connected and answers in Home #general', async () => {
  const setup = await vocorum('kimaki', 'setup', 'trial', '--no-service', '--json')
  if (setup.code !== 0) throw new Error(setup.said.slice(-500))
  const own = Object.fromEntries(fs.readFileSync(path.join(hub, 'trial.env'), 'utf8').split('\n').flatMap((l) => { const m = /^([A-Z_]+)=(.*)$/.exec(l); return m ? [[m[1], m[2].replace(/^"(.*)"$/, '$1')]] : [] }))
  start('kimaki', process.execPath, [path.join(hub, 'kimaki/node_modules/kimaki/dist/cli.js'), '--data-dir', path.join(hub, 'kimaki-data'), '--coordinator', 'false'], own)
  const first = await vocorum('kimaki', 'general', 'trial')
  if (first.code !== 0) throw new Error(first.said.slice(-500))
  const state = await ask('/client/state')
  general = state.channels.find((c) => c.type === 0 && c.name === 'general').id
  if (!SIGN_IN) return answered(await question())
  const n = await question()
  await until('The free model gives up', async () => { thread ??= (await ask('/client/state')).threads.find((t) => t.parent_id === general)?.id ?? null; return thread && /imit/.test(JSON.stringify(await said(thread)).replace('tight limits', '')) }, 60_000)
  if (!(await said(general)).some((m) => m.content.includes('/login')) && !(await said(thread)).some((m) => m.content.includes('/login'))) throw new Error('Nothing says how to sign in')
  const signed = spawnSync(process.execPath, [path.join(hub, 'kimaki/node_modules/kimaki/dist/cli.js'), 'login', 'deepseek', '--key', 'made-up', '--data-dir', path.join(hub, 'kimaki-data')], { env: { ...env, ...own }, cwd: home, encoding: 'utf8', windowsHide: true })
  if (signed.status !== 0) throw new Error(`login: ${signed.stdout}${signed.stderr}`)
  await answered(n, 40_000)
})
if (thread) {
  await line('A second message in the same thread', async () => answered(await question()))
  await line('It runs a command', async () => {
    const n = await question('shell')
    await answered(n)
    const got = seen.find((s) => s.n === String(n) && s.result)
    if (!got?.result.includes('42')) throw new Error(`The command said: ${got?.result}`)
  })
  const live = async () => JSON.stringify(await ask(`/client/threads/${thread}/live`))
  await line('Thoughts show while it thinks', async () => {
    const n = await question('slow')
    await until('The thought', async () => (await live()).includes('about this'), 12_000)
    await answered(n)
  })
  await line('Queue: the second waits for the first', async () => {
    const [a, b] = [await question('slow'), await question('', { delivery: 'queue' })]
    await answered(b)
    if (seen.findIndex((s) => s.n === String(b)) < seen.findLastIndex((s) => s.n === String(a))) throw new Error('The second went first')
  })
  await line('Interrupt: the second stops the first', async () => {
    const a = await question('slow')
    await until('It works', async () => seen.some((s) => s.n === String(a)), 20_000)
    await answered(await question())
    if ((await said(thread)).some((m) => m.content.includes(`Answer ${a}`))) throw new Error('The first went on')
  })
  await line('Fork: the answer comes in a thread of its own', async () => {
    const n = await question('', { delivery: 'fork' })
    await until(`The answer to question ${n} elsewhere`, async () => {
      for (const other of (await ask('/client/state')).threads) if (other.id !== thread && (await said(other.id)).some((m) => m.content.includes(`Answer ${n}`))) return true
    }, 60_000)
  })
  await line('A job card fills and ends', async () => {
    const n = await question('job')
    await answered(n)
    const got = seen.find((s) => s.n === String(n) && s.result)?.result ?? ''
    if (!got.includes('step 3')) throw new Error(`The command said: ${got}`)
    await until('The card', async () => JSON.stringify(await said(thread)).includes('A job'), 10_000)
  })
  await line('A page in the Workspace', async () => {
    const folder = fs.readdirSync(path.join(hub, 'kimaki-data/projects'))[0]
    fs.writeFileSync(path.join(hub, 'kimaki-data/projects', folder, 'try.html'), '<h1>A page</h1>')
    const n = await question('page')
    await answered(n)
    const got = seen.find((s) => s.n === String(n) && s.result)?.result ?? ''
    if (!/try-page/.test(got)) throw new Error(`The tool said: ${got}`)
    await until('The page', async () => JSON.stringify(await ask(`/client/threads/${thread}/workspace`)).includes('try-page'), 10_000)
  })
  await line('The computer\'s load is known', () => until('Its numbers', async () => { const [mine] = (await ask('/client/machines/live')).machines; return mine && Object.values(mine).filter((value) => typeof value === 'number' || (value && typeof value === 'object')).length > 1 }, 30_000))
}
const ok = lines.every(Boolean) && lines.length > 5
if (!ok) for (const [name, file] of [['hub', path.join(work, 'hub.log')], ['kimaki', path.join(work, 'kimaki.log')]]) if (fs.existsSync(file)) console.log(`\n${name}:\n${fs.readFileSync(file, 'utf8').trim().split('\n').slice(-18).join('\n').slice(-2500)}`)
await end()
process.exit(ok ? 0 : 1)
