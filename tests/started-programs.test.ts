// What agents left running, read from a made-up /proc: one entry for each command, by its program's own name, never a
// word of its command line or environment; nothing that is a service already, or that has run less than ten minutes.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { agentPrograms, programName, runsUs, stopProgram } from '../src/started-programs.ts'

let root: string
const UP = 1_000_000, HOUR = 3600
const A = `ses_${'a'.repeat(12)}`, B = `ses_${'b'.repeat(12)}`
type Made = { parent?: number; comm: string; args?: string[]; session?: string; group?: string; age: number; mb?: number; inode?: number }
function made(pid: number, { parent = 1, comm, args = [comm], session, group = 'opencode.service', age, mb = 10, inode }: Made) {
  const dir = path.join(root, String(pid))
  fs.mkdirSync(path.join(dir, 'fd'), { recursive: true })
  const fields = Array.from({ length: 50 }, () => '0')
  Object.assign(fields, { 0: 'S', 1: String(parent), 19: String((UP - age) * 100) })
  fs.writeFileSync(path.join(dir, 'stat'), `${pid} (${comm}) ${fields.join(' ')}`)
  fs.writeFileSync(path.join(dir, 'environ'), ['SECRET_TOKEN=hunter2', ...(session ? [`OPENCODE_SESSION_ID=${session}`] : []), 'LAST=1', ''].join('\0'))
  fs.writeFileSync(path.join(dir, 'cmdline'), [...args, ''].join('\0'))
  fs.writeFileSync(path.join(dir, 'cgroup'), `0::/user.slice/app.slice/${group}\n`)
  fs.writeFileSync(path.join(dir, 'statm'), `99999 ${(mb * 1024) / 4 + 100} 100 0 0 0 0`)
  if (inode) fs.symlinkSync(`socket:[${inode}]`, path.join(dir, 'fd/20'))
}
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'started-programs-'))
  fs.mkdirSync(path.join(root, 'net'))
  fs.writeFileSync(path.join(root, 'uptime'), `${UP}.00 1.00\n`)
  fs.writeFileSync(path.join(root, 'net/tcp'), 'sl local rem st\n 0: 0100007F:1057 00000000:0000 0A 0:0 0:0 0 1000 0 777 1\n 1: 0100007F:1058 0100007F:1 01 0:0 0:0 0 1000 0 778 1\n')
  made(10, { comm: 'opencode', age: 90 * HOUR })
  // A preview server: the shell, npm and the server are one command in its own scope.
  made(20, { parent: 1, comm: 'bash', args: ['/bin/bash', '-c', 'TOKEN=abc npm exec vite preview'], session: A, group: 'run-u1.scope', age: 50 * HOUR, mb: 2 })
  made(21, { parent: 20, comm: 'npm exec vite p', args: ['npm exec vite preview --port 4183'], session: A, group: 'run-u1.scope', age: 50 * HOUR, mb: 3 })
  made(22, { parent: 21, comm: 'MainThread', args: ['node', '/x/node_modules/.bin/vite', 'preview'], session: A, group: 'run-u1.scope', age: 50 * HOUR, mb: 5, inode: 777 })
  // Under OpenCode itself, without a scope: still one command, by its first program.
  made(30, { parent: 10, comm: 'bash', args: ['bash', '-c', 'python3 watch.py sk-ant-secret'], session: B, age: 2 * HOUR })
  made(31, { parent: 30, comm: 'python3', args: ['/usr/bin/python3.12', '-u', '/srv/jobs/price-watch.py', 'sk-ant-secret'], session: B, age: 2 * HOUR, inode: 778 })
  // A shell that only waits says no more than that.
  made(40, { comm: 'bash', args: ['bash', '-c', 'while ! curl https://user:pass@host; do sleep 5; done'], session: B, group: 'run-u2.scope', age: HOUR })
  made(41, { parent: 40, comm: 'sleep', args: ['sleep', '5'], session: B, group: 'run-u2.scope', age: 3 })
  // Not listed: a command of now, a service an agent set up, a program of nobody's session.
  made(50, { comm: 'vitest', session: A, group: 'run-u3.scope', age: 300 })
  made(60, { comm: 'node', args: ['node', 'server.js'], session: A, group: 'shop-api.service', age: 9 * HOUR })
  made(70, { comm: 'firefox', group: 'session-2.scope', age: 9 * HOUR })
})
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

test('one entry for each command left running, oldest first, with its age, memory and port', async () => {
  const found = await agentPrograms(new Set(['opencode.service', 'shop-api.service']), { root })
  expect(found).toEqual([
    { id: 'run-u1.scope', name: 'vite', session: A, age: 50 * HOUR, memory: 10 * 1024 * 1024, port: 4183, stops: true },
    { id: `30-${(UP - 2 * HOUR) * 100}`, name: 'price-watch.py', session: B, age: 2 * HOUR, memory: 20 * 1024 * 1024, port: null, stops: true },
    { id: 'run-u2.scope', name: 'Shell command', session: B, age: HOUR, memory: 20 * 1024 * 1024, port: null, stops: true },
  ])
  // Neither a command line nor the environment leaves this file.
  expect(JSON.stringify(found)).not.toMatch(/hunter2|sk-ant|user:pass|TOKEN|preview/)
})

test('no /proc, as on a Mac: nothing', async () => {
  expect(await agentPrograms(new Set(), { root: path.join(root, 'none') })).toEqual([])
})

test("a program's own name, or none", () => {
  const name = (...args: string[]) => programName(args, args[0]!)
  expect(name('npm exec vite preview')).toBe('vite')
  expect(name('npx', '--yes', 'http-server', '-p', '80')).toBe('http-server')
  expect(name('npm', 'run', 'dev')).toBe('dev')
  expect(name('python3', '-m', 'http.server')).toBe('http.server')
  expect(name('/usr/bin/python3.12', 'a/b/train.py', '--key', 'x')).toBe('train.py')
  expect(name('node', '--enable-source-maps', '/x/node_modules/playwriter/dist/start.js')).toBe('playwriter')
  expect(name('/usr/bin/ffmpeg', '-i', 'https://user:pass@host/x')).toBe('ffmpeg')
  expect(name('bash', '/tmp/wait_for.sh')).toBe('wait_for.sh')
  for (const said of [['bash', '-c', 'curl secret'], ['bash', '-lc', 'x'], ['node', '-e', 'secret()'], ['python3', '-', 'x'], ['sleep', '5'], ['node', '/x/a b;$(secret).js']]) expect(name(...said)).toBe(null)
})

test('a key given to a program is never taken for its name', () => {
  const key = 'sk1234567890abcdef'
  for (const line of [
    ['bash', '-s', '--', key], ['bash', '-s', key], ['npx', '--token', key, 'tool'], [`npm exec --otp ${key} tool`], ['npx', `https://u:${key}@host/${key}`], ['yarn', '--password', key, 'start'],
    ['perl', '-ne', `s/x/${key}/`], ['ruby', '-pe', key], ['node', '-pe', `process.env.${key}`], ['python3', '-cimport os', key], ['python3', '-Ic', 'print(1)', key], ['python3', '-X', key, 'x.py'],
    ['node', '--title', key, 'server.js'], ['uv', 'run', '--index', key, 'server.py'], ['deno', 'run', '--token', key, 'x.ts'], ['bun', key],
  ]) expect(programName(line, line[0]!) ?? '').not.toContain(key)
  const name = (...args: string[]) => programName(args, args[0]!)
  expect(name('node', '--import', 'tsx', 'src/cli.ts')).toBe('cli.ts')
  expect(name('uv', 'run', 'x.py')).toBe('x.py')
  expect(name('deno', 'run', '-A', 'x.ts')).toBe('x.ts')
  expect(name('bash', '-o', 'pipefail', 'x.sh')).toBe('x.sh')
  expect(name('bash', '-e', '/srv/bin/nightly')).toBe('nightly')
  expect(name('bunx', '--bun', 'vite')).toBe('vite')
})

const UNITS = new Set(['opencode.service', 'shop-api.service'])
/** Ends a made-up program when it is asked to, unless it is one that does not listen to that. */
function killer(deaf: number[] = [], onTerm?: (pid: number) => void) {
  const sent: string[] = []
  const kill = (pid: number, signal: NodeJS.Signals) => {
    sent.push(`${signal} ${pid}`)
    if (signal === 'SIGTERM') onTerm?.(pid)
    if (signal === 'SIGKILL' || !deaf.includes(pid)) fs.rmSync(path.join(root, String(pid)), { recursive: true, force: true })
  }
  return { sent, kill }
}

test('stopping one ends its own processes and no others; what does not listen is ended after a while, with what it started meanwhile', async () => {
  const command = () => {
    made(120, { comm: 'bash', args: ['bash', 'watch.sh'], session: A, group: 'run-u20.scope', age: HOUR })
    made(121, { parent: 120, comm: 'node', args: ['node', '/srv/watch.js'], session: A, group: 'run-u20.scope', age: HOUR })
  }
  command()
  let k = killer()
  const options = () => ({ root, waitMs: 300, kill: k.kill })
  expect(await stopProgram('run-u20.scope', UNITS, options())).toBe('stopped')
  expect(k.sent).toEqual(['SIGTERM 120', 'SIGTERM 121'])
  expect(await stopProgram('run-u20.scope', UNITS, options())).toBe('gone')
  // One that stays, and starts another as it is asked to end.
  command()
  k = killer([121], (pid) => { if (pid === 121) made(122, { parent: 121, comm: 'node', args: ['node', '/srv/again.js'], session: A, group: 'run-u20.scope', age: 1 }) })
  expect(await stopProgram('run-u20.scope', UNITS, options())).toBe('stopped')
  expect(k.sent).toEqual(['SIGTERM 120', 'SIGTERM 121', 'SIGKILL 121', 'SIGKILL 122'])
  // A number that is another program's by now is left alone.
  command()
  k = killer([], (pid) => { if (pid === 120) made(121, { comm: 'firefox', session: B, group: 'app.scope', age: 5 }) })
  expect(await stopProgram('run-u20.scope', UNITS, options())).toBe('stopped')
  expect(k.sent).toEqual(['SIGTERM 120'])
  fs.rmSync(path.join(root, '121'), { recursive: true })
  // Every other entry is still there, and one that is no command of an agent's is not found.
  expect((await agentPrograms(UNITS, { root })).map((p) => p.id)).toHaveLength(3)
  for (const id of ['shop-api.service', 'session-2.scope', '10-0', '1', '']) expect(await stopProgram(id, UNITS, options()), id).toBe('gone')
})

test('the hub, a Kimaki bot and OpenCode are not stopped, nor what they run in', async () => {
  const k = killer(), none: number[] = []
  const inScope = async (more: Made, self?: number) => {
    made(130, { comm: 'bash', args: ['bash', 'run.sh'], session: A, group: 'run-u30.scope', age: HOUR })
    made(131, { parent: 130, group: 'run-u30.scope', ...more })
    const listed = (await agentPrograms(UNITS, { root, self })).find((p) => p.id === 'run-u30.scope')
    const said = [listed?.stops, await stopProgram('run-u30.scope', UNITS, { root, self, waitMs: 0, kill: (pid) => void none.push(pid) })]
    fs.rmSync(path.join(root, '131'), { recursive: true })
    return said
  }
  // OpenCode also where it does not carry the session on.
  for (const more of [
    { comm: 'opencode', args: ['/srv/x/.opencode/bin/opencode', 'serve'], age: HOUR }, { comm: 'opencode', session: A, age: HOUR }, { comm: 'opencode-pty', age: HOUR },
    { comm: 'MainThread', args: ['node', '/srv/x/kimaki-v1/kimaki/dist/cli.js', '--data-dir', '/x'], session: A, age: HOUR }, { comm: 'MainThread', args: ['node', '/usr/lib/node_modules/.bin/kimaki'], session: A, age: HOUR },
    { comm: 'MainThread', args: ['node', '--optimize-for-size', '/srv/dist/hub.mjs'], session: A, age: HOUR }, { comm: 'node', args: ['node', './bin/vocorum.js', 'start'], session: A, age: 5 },
  ]) expect(await inScope(more), JSON.stringify(more)).toEqual([false, 'refused'])
  expect(await inScope({ comm: 'node', args: ['node', 'anything.js'], session: A, age: HOUR }, 131)).toEqual([false, 'refused'])
  expect([none, k.sent]).toEqual([[], []])
  // Not by a folder's name, or a word further on.
  expect(runsUs(['node', '/src/vocorum/node_modules/vite/bin/vite.js', '--root', '/src/vocorum'], 'node')).toBe(false)
  expect(runsUs(['rg', 'x', '/src/kimaki'], 'rg')).toBe(false)
  // A tool of Kimaki's that an agent used is not the bot.
  for (const args of [['node', '/x/kimaki/dist/cli.js', 'tunnel', '-p', '3002'], ['kimaki', 'job', 'run', '--', 'sleep', '9']]) expect(runsUs(args, 'MainThread')).toBe(false)
  for (const args of [['node', '/x/kimaki/dist/cli.js'], ['kimaki', '--data-dir', '/x'], ['opencode', 'serve'], ['node', '--optimize-for-size', '/x/dist/hub.mjs', 'start']]) expect(runsUs(args, 'MainThread')).toBe(true)
  fs.rmSync(path.join(root, '130'), { recursive: true })
})
