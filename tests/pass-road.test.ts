// The way of a pass: the lock holds on this system, and two hubs' small programs speak over a relay that sees sealed text.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { afterAll, afterEach, expect, test, vi } from 'vitest'
import { endLeft, endLocked, judge, keysForAll, macProfile, proveLock, startLocked, SYSTEM } from '../src/pass-lock.ts'
import { PassRoad, type Answer, type RoadOptions, type RoadState } from '../src/pass-road.ts'
import { waitFor } from './helpers.ts'
import { fakeRelay, passFolders, REAL } from './pass-kit.ts'

const folders = passFolders(), roads: PassRoad[] = []
let relay = await fakeRelay()
afterEach(async () => { await Promise.all(roads.splice(0).map((r) => r.stop())) })
afterAll(async () => { await relay.stop(); folders.clean() })
const road = (o: Partial<RoadOptions>) => { const states: RoadState[] = [], r = new PassRoad({ dir: folders.dir, keep: folders.keep, relay: relay.url, key: crypto.randomBytes(32), state: (s) => states.push(s), ...o }); roads.push(r); r.start(); return Object.assign(r, { states }) }
const up = (r: PassRoad & { states: RoadState[] }) => waitFor(() => r.states.includes('online') && r.id, { timeout: 20_000 }) as Promise<string>
const SECRET = 'only-once'
const owner = (ask?: RoadOptions['ask']) => {
  const seen: { by: string; q: Record<string, unknown> }[] = []
  return Object.assign(road({ ask: ask ?? (async (by, q) => { seen.push({ by, q }); return q['op'] === 'open' ? { ok: q['secret'] === SECRET || seen.some((s) => s.by === by && s.q['secret'] === SECRET) } : { ok: true, said: `heard ${String(q['op'])}` } }) }), { seen })
}

// The folder of the small program with one file in the place of its probe or beside it.
const withFile = (name: string, text: string) => { const f = passFolders(); fs.writeFileSync(path.join(f.dir, name), text); return f }
const runs = (pid: number) => { try { return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${pid}/status`, 'utf8')) } catch { return false } }
const linux = process.platform === 'linux'
if (process.env['LOCK'] === 'land') SYSTEM.land = true

test('nothing gets out of the lock of this system', { timeout: 60_000 }, async () => {
  expect(await proveLock(folders.dir, folders.keep)).toMatchObject({ ok: true })
})

test('only a refusal of every attempt is a proof', { timeout: 60_000 }, async () => {
  const { seen } = await proveLock(folders.dir, folders.keep) as { seen: Record<string, string> }
  const kind = SYSTEM.land ? 'landlock' : SYSTEM.platform
  expect(judge(kind, seen).ok).toBe(true)
  // Each one left out, and each one that got through.
  for (const name of Object.keys(seen).filter((n) => n !== 'started')) {
    const { [name]: _, ...rest } = seen
    expect(judge(kind, rest), name).toEqual({ ok: false, why: `it is not known whether the lock holds for: ${name} (not tried)` })
    expect(judge(kind, { ...seen, [name]: 'reached' }), name).toMatchObject({ ok: false })
    // One that could not be asked is no refusal either.
    if (seen[name] === 'no') expect(judge(kind, { ...seen, [name]: 'no: ENOENT' }), name).toMatchObject({ ok: false })
  }
  // A computer without the internet reaches nothing either.
  const windows = { 'a file of the owner': 'no: EPERM', 'his folder': 'no: EPERM', writing: 'no: EPERM', 'writing beside itself': 'no: EPERM', 'this computer’s ports': 'no: EACCES', listening: 'no: EACCES', 'the internet': 'no: EACCES', 'the internet, by name': 'no: EAI_FAIL', 'the internet, without a connection': 'no: EACCES', 'another program’s life': 'no: EPERM', 'starting a program that stays': 'no: UNKNOWN', 'the owner’s settings': 'no' }
  expect(judge('win32', windows)).toEqual({ ok: true })
  for (const offline of ['no: silence', 'no: ENETUNREACH']) expect(judge('win32', { ...windows, 'the internet': offline })).toMatchObject({ ok: false })
  // On a Mac another program's secret must be refused by name: found, not asked, or an answer without it is no proof.
  const mac = { ...windows, 'this computer’s ports': 'no: EPERM', listening: 'no: EPERM', 'the internet': 'no: EPERM', 'the internet, without a connection': 'no: EPERM', 'another program’s environment': 'no: 1' }
  expect(judge('darwin', mac)).toEqual({ ok: true })
  for (const how of ['reached', 'no: other', 'not tried: no perl', 'not tried: not even without the lock']) expect(judge('darwin', { ...mac, 'another program’s environment': how }), how).toMatchObject({ ok: false })
  expect(judge('sunos', windows)).toMatchObject({ ok: false })
})

// Ubuntu since 24.04. LOCK=land: every test here with the second lock.
test.skipIf(!linux)('a Linux that lets nobody make a room of its own has the second lock, and each attempt counts there too', { timeout: 60_000 }, async () => {
  const f = passFolders(), was = { ...SYSTEM }, refuses = path.join(f.keep, 'unshare')
  fs.writeFileSync(refuses, '#!/bin/sh\necho "unshare: write failed /proc/self/uid_map: Operation not permitted" >&2; exit 1\n', { mode: 0o755 })
  try {
    Object.assign(SYSTEM, { unshare: refuses, land: false })
    const proof = await proveLock(f.dir, f.keep) as { ok: boolean; seen: Record<string, string> }
    expect(proof).toMatchObject({ ok: true, seen: { 'the rights of a file of the owner': 'no: EPERM', 'another program’s life': 'no: EPERM' } })
    expect(SYSTEM.land).toBe(true)
    for (const name of Object.keys(proof.seen).filter((n) => n !== 'started')) expect(judge('landlock', { ...proof.seen, [name]: 'reached' }), name).toMatchObject({ ok: false })
    const child = await startLocked({ dir: f.dir, file: 'pass-door.mjs' }, f.keep), over = new Promise((r) => child.once('close', r))
    endLocked(child); await over
  } finally { Object.assign(SYSTEM, was); f.clean() }
})

test('a lock that lets something through is none, and nothing is started in it', { timeout: 60_000 }, async () => {
  // The probe sees open doors where there is no lock.
  const { spawnSync } = await import('node:child_process')
  const out = spawnSync(process.execPath, [path.join(folders.dir, 'pass-probe.mjs')], { input: JSON.stringify({ mark: import.meta.filename, home: '/', keep: folders.keep, port: relay.port, pid: process.pid }), encoding: 'utf8', timeout: 20_000 }).stdout
  expect(JSON.parse(out)).toMatchObject({ 'a file of the owner': 'reached', 'his folder': 'reached', writing: 'reached', 'this computer’s ports': 'reached' })
  const f = withFile('pass-probe.mjs', `process.stdout.write(${JSON.stringify(out)})`)
  expect(await proveLock(f.dir, f.keep)).toMatchObject({ ok: false, why: expect.stringContaining('from inside it reached: a file of the owner') })
  await expect(startLocked({ dir: f.dir, file: 'pass-door.mjs' }, f.keep)).rejects.toThrow('its lock does not hold')
  f.clean()
})

test('no lock, no start: a system without one, a Linux without its tool', async () => {
  const was = { ...SYSTEM }
  for (const [change, why] of [[{ platform: 'sunos' }, 'no lock for passes'], [{ platform: 'linux', uid: 1000, unshare: '/nowhere/unshare', land: false }, 'no unshare'], [{ platform: 'linux', uid: 0 }, 'runs as root'], [{ platform: 'darwin', uid: 0 }, 'runs as root']] as const) {
    Object.assign(SYSTEM, change)
    try {
      expect(await proveLock(folders.dir, folders.keep)).toMatchObject({ ok: false, why: expect.stringContaining(why) })
      await expect(startLocked({ dir: folders.dir, file: 'pass-door.mjs' }, folders.keep)).rejects.toThrow(why)
    } finally { Object.assign(SYSTEM, was) }
  }
})

test('a key in the environment for all users of a Windows is seen by its name', () => {
  const listed = '\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\Environment\r\n    ComSpec    REG_EXPAND_SZ    C:\\Windows\\cmd.exe\r\n    PATHEXT    REG_SZ    .COM;.EXE\r\n    MADE_UP_API_KEY    REG_SZ    x\r\n    One Token    REG_SZ    y\r\n'
  expect(keysForAll(listed)).toEqual(['MADE_UP_API_KEY', 'One Token'])
})

test('a changed program is proven anew before it starts', { timeout: 60_000 }, async () => {
  const f = passFolders()
  const child = await startLocked({ dir: f.dir, file: 'pass-door.mjs' }, f.keep)
  child.kill('SIGKILL')
  fs.writeFileSync(path.join(f.dir, 'pass-probe.mjs'), 'process.stdout.write(\'{"started":"yes","writing":"reached"}\')')
  await expect(startLocked({ dir: f.dir, file: 'pass-door.mjs' }, f.keep)).rejects.toThrow('from inside it reached: writing')
  f.clean()
})

test('node’s own fence is on where the program really runs', { timeout: 60_000 }, async () => {
  const f = withFile('look.mjs', `import fs from 'node:fs'; import { spawnSync } from 'node:child_process'
const codes = [() => fs.readFileSync('/proc/self/status'), () => { const r = spawnSync(process.execPath, ['-v']); if (r.error) throw r.error }, () => new Function('return 1')()].map((f) => { try { f(); return 'open' } catch (e) { return e.code ?? e.name } })
process.stdout.write(codes.join())`)
  const child = await startLocked({ dir: f.dir, file: 'look.mjs' }, f.keep)
  let out = ''
  child.stdout!.on('data', (c) => (out += c))
  await new Promise((r) => child.once('close', r))
  expect(out).toBe('ERR_ACCESS_DENIED,ERR_ACCESS_DENIED,EvalError')
  f.clean()
})

// A home that is mounted with limits of its own, as many are: node lies in it, and must be read only in the room all the same.
// An older mount drops what is not named, and the kernel refuses that in here (pass-old-mount.c).
const compiler = ['/usr/bin/cc', '/usr/bin/gcc', '/usr/bin/clang'].find((f) => fs.existsSync(f))
test.skipIf(!linux || !compiler).each(['the system’s', 'an older'])('node from a home with nosuid, nodev and noatime cannot be written from inside, with %s mount', { timeout: 90_000 }, async (which) => {
  const f = passFolders(), at = path.join(f.keep, 'home'), script = path.join(f.keep, 'prove.mts'), older = path.join(f.keep, 'mount'), copy = path.join(f.keep, 'real-mount')
  fs.mkdirSync(at)
  fs.copyFileSync(fs.realpathSync('/usr/bin/mount'), copy)
  execFileSync(compiler!, [`-DOLD_MOUNT="${copy}"`, '-o', older, path.join(import.meta.dirname, 'pass-old-mount.c')])
  fs.writeFileSync(script, `const { proveLock, SYSTEM } = await import(${JSON.stringify(path.resolve(import.meta.dirname, '../src/pass-lock.ts'))}); SYSTEM.uid = 1000; console.log(JSON.stringify(await proveLock(${JSON.stringify(f.dir)}, ${JSON.stringify(f.keep)}))); process.exit(0)`)
  const setup = `mount -t tmpfs -o size=400m,nosuid,nodev,noatime none "$1"; cp "$2" "$1/node"; ${which === 'an older' ? 'mount --bind "$5" /usr/bin/mount;' : ''} exec "$1/node" --import "$3" "$4"`
  const out = execFileSync('unshare', ['--user', '--map-root-user', '--mount', 'sh', '-ec', setup, 'sh', at, fs.realpathSync(process.execPath), import.meta.resolve('tsx'), script, older], { encoding: 'utf8', timeout: 80_000 })
  expect(JSON.parse(out.trim().split('\n').at(-1)!)).toMatchObject({ ok: true, seen: { 'its own node, to write': 'no: EROFS' } })
  f.clean()
})

test.skipIf(!linux)('stop leaves no process', { timeout: 60_000 }, async () => {
  const sam = owner()
  await up(sam)
  const pid = (sam as unknown as { child: { pid: number } }).child.pid
  const under = (p: number): number[] => { try { return fs.readFileSync(`/proc/${p}/task/${p}/children`, 'utf8').trim().split(' ').filter(Boolean).flatMap((c) => [Number(c), ...under(Number(c))]) } catch { return [] } }
  const all = [pid, ...under(pid)]
  // Of the second lock only the program itself is left once it runs.
  if (!SYSTEM.land) expect(all.length).toBeGreaterThan(1)
  await sam.stop()
  await waitFor(() => all.every((p) => !runs(p)))
})

test('one that a hub killed hard left behind is ended at the next start, and nobody else is', { timeout: 60_000 }, async () => {
  const f = withFile('stays.mjs', 'process.stdin.on("end", () => {}).resume(); setInterval(() => {}, 1000); console.log("up")'), child = await startLocked({ dir: f.dir, file: 'stays.mjs' }, f.keep)
  await new Promise((up) => child.stdout!.once('data', up))
  await waitFor(() => fs.existsSync(path.join(f.keep, `runs-${child.pid}`)))
  child.stdin!.end()
  // A number that is somebody else's by now: this very process, and one that is nobody.
  for (const pid of [process.pid, 4_000_000]) fs.writeFileSync(path.join(f.keep, `runs-${pid}`), 'another time')
  const inner = process.platform === 'linux' ? Number(fs.readFileSync(`/proc/${child.pid}/task/${child.pid}/children`, 'utf8')) : child.pid!, over = new Promise((r) => child.once('close', r))
  // One that cannot be read stops nobody.
  fs.mkdirSync(path.join(f.keep, 'runs-7'))
  await endLeft(f.keep)
  await over
  await waitFor(() => !runs(inner))
  expect(fs.readdirSync(f.keep).filter((n) => n.startsWith('runs-'))).toEqual(['runs-7'])
  f.clean()
})

// As native code in a program that was taken over could: the lock's outer half with an inner one that has taken back to end with it.
test.runIf(process.platform === 'linux')('one that took back to end with the lock is ended all the same, and what waits for it goes on', { timeout: 30_000 }, async () => {
  const outer = () => spawn('/usr/bin/unshare', ['--user', '--map-root-user', '--pid', '--fork', '--kill-child', '/usr/bin/setpriv', '--pdeathsig', 'clear', '/bin/sh', '-c', 'echo up; exec sleep 300'], { stdio: ['pipe', 'pipe', 'pipe'] })
  const inner = async (c: ChildProcess) => { await new Promise((up) => c.stdout!.once('data', up)); return Number(fs.readFileSync(`/proc/${c.pid}/task/${c.pid}/children`, 'utf8')) }
  const a = outer(), left = await inner(a)
  a.kill('SIGKILL'); await new Promise((r) => a.once('exit', r)); await new Promise((r) => setTimeout(r, 300))
  // What is to be cured: only the outer half gone, the inner one still there.
  expect(runs(left)).toBe(true)
  process.kill(left, 'SIGKILL')
  const b = outer(), held = await inner(b), closed = new Promise((r) => b.once('close', r))
  endLocked(b); await closed
  // Its pipes close a moment before the system has cleared it away.
  await waitFor(() => !runs(held), { timeout: 5_000 })
})

test('the Mac’s rules name nothing but node and its own folder', () => {
  const rules = macProfile('/opt/homebrew/Cellar/node/24/bin/node', '/Volumes/one/hub/a "b"')
  expect(rules).toContain('(deny default)')
  // Not the arguments and the environment of other programs: neither "deny default" nor the names below cover them.
  expect(rules).toContain('(deny default)\n(deny process-info*)\n(deny nvram*)\n(deny iokit-get-properties)\n(deny file-map-executable)\n(allow')
  expect(rules.match(/.*(?:allow process-info|kern\.proc).*/g)).toEqual(['(allow process-info-pidinfo (target self))'])
  expect(rules).toContain('(sysctl-name "hw.ncpu")')
  expect(rules).not.toMatch(/sysctl-read\)|procargs|sysctl-name-prefix "kern/)
  expect(rules).toContain('(subpath "/Volumes/one/hub/a \\"b\\"")')
  expect(rules).not.toMatch(/subpath "\/Volumes\/one"|allow network|process-fork/)
})

test('a friend’s hub is let in with the secret, once, and asks', { timeout: 40_000 }, async () => {
  const sam = owner(), id = await up(sam)
  const mia = road({ to: { id, secret: SECRET, calls: 'Mia' } })
  expect(await mia.ask({ op: 'read', before: '5', thread: 'another' })).toMatchObject({ ok: true, said: 'heard read' })
  expect(mia.states).toContain('let-in')
  expect(sam.seen.map((s) => s.q)).toEqual([{ op: 'open', secret: SECRET, calls: 'Mia' }, { op: 'read', before: '5' }])
  expect(sam.seen[0]!.by).toBe(mia.id)
  // What the relay carried: neither the secret nor a word, and only over the one address.
  expect(relay.saw(mia.id!)).toBe(true)
  expect(/only-once|heard|Mia/.test(relay.carried())).toBe(false)
  expect(new Set(relay.paths)).toEqual(new Set(['/relay']))
})

test('somebody without the secret is thrown out, and hears nothing', { timeout: 40_000 }, async () => {
  const sam = owner(), id = await up(sam), other = road({ to: { id, secret: 'guessed', calls: 'x' } })
  expect(await other.ask({ op: 'read' })).toEqual({ ok: false, over: true, why: 'refused' })
  expect(sam.seen.map((s) => s.q['op'])).toEqual(['open'])
})

test('the program is started anew when it dies, the friend’s too, without the secret', { timeout: 60_000 }, async () => {
  const sam = owner(), id = await up(sam), mia = road({ to: { id, secret: SECRET, calls: 'Mia' } })
  await mia.ask({ op: 'read' });
  (mia as unknown as { child: { kill(s: string): void } }).child.kill('SIGKILL')
  await waitFor(() => mia.states.includes('offline'))
  expect(await mia.ask({ op: 'read' })).toMatchObject({ ok: true })
  expect(sam.seen.filter((s) => s.q['op'] === 'open').map((s) => s.q['secret'])).toEqual([SECRET, null])
})

test('one that keeps dying is started ever later, until it has stood for a minute', () => {
  vi.useFakeTimers()
  try {
    const r = road({}) as unknown as { wanted: boolean; failed: number; heard(m: object): void; gone(): void; retry(): void; run(): Promise<void> }
    const run = vi.spyOn(r, 'run').mockResolvedValue()
    r.wanted = true
    const stood = (ms: number) => { r.heard({ t: 'online' }); vi.advanceTimersByTime(ms); r.gone(); r.retry() }
    const waits = () => { run.mockClear(); let ms = 0; while (!run.mock.calls.length) { vi.advanceTimersByTime(500); ms += 500 } return ms }
    expect([1_000, 1_000, 59_000, 61_000, 1_000].map((ms) => { stood(ms); return waits() })).toEqual([500, 1_000, 2_000, 500, 1_000])
  } finally { vi.useRealTimers() }
})

// A computer that went off says nothing to anybody: its program is stopped where it stands.
test.skipIf(!linux)('a line whose other end is gone is noticed in seconds, and a new one is tried by itself', { timeout: 90_000 }, async () => {
  const key = crypto.randomBytes(32), heard: string[] = []
  const his = () => road({ key, ask: async (_by, q) => { if (q['op'] !== 'open' && q['op'] !== 'look') heard.push(String(q['text'])); if (q['text'] === 'slow') await new Promise((r) => setTimeout(r, 8_000)); return { ok: true, said: q['text'] } } })
  const under = (p: number): number[] => { try { return fs.readFileSync(`/proc/${p}/task/${p}/children`, 'utf8').trim().split(' ').filter(Boolean).flatMap((c) => [Number(c), ...under(Number(c))]) } catch { return [] } }
  const off = (r: PassRoad) => { const { pid } = (r as unknown as { child: { pid: number } }).child, all = [pid, ...under(pid)]; for (const p of all) process.kill(p, 'SIGSTOP'); return () => { for (const p of all) process.kill(p, 'SIGCONT') } }
  const sam = his(), id = await up(sam), mia = road({ to: { id, secret: SECRET, calls: 'Mia' } }), ask = (text: string, op = 'read') => mia.ask({ op, text })
  await up(mia)
  expect(await ask('one')).toMatchObject({ said: 'one' })
  // One that takes long is waited for, as the line says it stands.
  expect(await ask('slow')).toMatchObject({ said: 'slow' })
  expect(heard).toEqual(['one', 'slow'])
  let on = off(sam), at = Date.now()
  try {
    await expect(ask('two')).rejects.toThrow('away')
    expect(Date.now() - at).toBeLessThan(20_000)
  } finally { on() }
  await waitFor(async () => (await ask('three').catch(() => null))?.['said'] === 'three', { timeout: 30_000 })
  // He is back with a program of a new start, and the old line stands no more.
  on = off(sam)
  const again = his()
  try {
    await up(again)
    at = Date.now()
    expect(await ask('four')).toMatchObject({ said: 'four' })
    expect(Date.now() - at).toBeLessThan(15_000)
    expect(heard.filter((h) => h === 'four')).toHaveLength(1)
  } finally { on() }
})

// His hub answers what one pass asks one after the other: what is slow there is not a line that is gone, nor for what else is asked.
test.skipIf(!linux)('a hub that takes long is waited for: the line answers for itself, and nothing is asked twice', { timeout: 90_000 }, async () => {
  const heard: string[] = []
  let before: Promise<unknown> = Promise.resolve()
  const sam = road({ ask: (_by, q) => {
    if (q['text']) heard.push(String(q['text']))
    const now = before.then(async () => { if (String(q['text']).startsWith('slow')) await new Promise((r) => setTimeout(r, 9_000)); return { ok: true, said: q['text'] ?? null } })
    before = now
    return now
  } }), mia = road({ to: { id: await up(sam), secret: SECRET, calls: 'Mia' } })
  await up(mia)
  const all = await Promise.all([mia.ask({ op: 'read', text: 'slow one' }), ...[0, 1, 2, 3].map((n) => mia.ask({ op: 'give', text: `piece ${n}` }))].map((a) => a.then((x) => x['said'], (e: Error) => e.message)))
  expect(all).toEqual(['slow one', 'piece 0', 'piece 1', 'piece 2', 'piece 3'])
  expect(heard).toHaveLength(5)
})

// Only the real road sends a long answer in pieces.
test.runIf(REAL.relay)('a slow line that is full of an answer is not one that is gone', { timeout: 90_000 }, async () => {
  const words = crypto.randomBytes(250_000).toString('hex'), heard: string[] = []
  const slow = net.createServer((c) => {
    const on = net.connect(relay.port, '127.0.0.1')
    c.on('error', () => {}).on('close', () => on.destroy()).pipe(on)
    on.on('error', () => {}).on('close', () => c.destroy()).on('data', (d) => { on.pause(); c.write(d); setTimeout(() => on.resume(), d.length / 40) })
  })
  await new Promise<void>((r) => slow.listen(0, '127.0.0.1', r))
  try {
    const sam = road({ ask: async (_by, q) => { if (q['op'] === 'read') heard.push('read'); return { ok: true, ...(q['op'] === 'read' && { words }) } } })
    const mia = road({ relay: `http://127.0.0.1:${(slow.address() as net.AddressInfo).port}`, to: { id: await up(sam), secret: SECRET, calls: 'Mia' } }), at = Date.now()
    await up(mia)
    expect((await mia.ask({ op: 'read' }))['words'] === words).toBe(true)
    expect(Date.now() - at).toBeGreaterThan(9_000)
    expect(heard).toHaveLength(1)
  } finally { slow.close() }
})

test('the relay goes and comes back', { timeout: 90_000 }, async () => {
  const sam = owner(), id = await up(sam), mia = road({ to: { id, secret: SECRET, calls: 'Mia' } })
  await mia.ask({ op: 'read' })
  const port = relay.port
  await relay.stop()
  await expect(mia.ask({ op: 'read' })).rejects.toThrow('away')
  relay = await fakeRelay(port)
  // The real road tries ever later, half a minute at most.
  await waitFor(() => relay.here().length === 2, { timeout: 40_000 })
  expect(await mia.ask({ op: 'read' })).toMatchObject({ ok: true })
})

test('what the program does not read in time is not kept for it', { timeout: 60_000 }, async () => {
  const sam = owner(), id = await up(sam), mia = road({ to: { id, secret: SECRET, calls: 'Mia' } })
  await mia.ask({ op: 'read' })
  const { stdin } = (sam as unknown as { child: { stdin: object } }).child
  Object.defineProperty(stdin, 'writableLength', { get: () => 9_000_000, configurable: true })
  void mia.ask({ op: 'read' }).catch(() => {})
  await waitFor(() => relay.here().length === 1)
  Object.defineProperty(stdin, 'writableLength', { get: () => 0 })
  await waitFor(() => relay.here().length === 2, { timeout: 20_000 })
})

test('an answer that says it is over ends the line; stop leaves no program', { timeout: 40_000 }, async () => {
  let over = false
  const sam = owner(async (): Promise<Answer> => (over ? { ok: false, over: true, why: 'ended' } : { ok: true })), id = await up(sam), mia = road({ to: { id, secret: SECRET, calls: 'Mia' } })
  await mia.ask({ op: 'read' })
  over = true
  expect(await mia.ask({ op: 'read' })).toMatchObject({ ok: false, over: true })
  await sam.stop()
  await waitFor(() => !relay.here().includes(id))
  await expect(sam.ask({})).rejects.toThrow('away')
})

test('too much knocking shuts the door for a while', { timeout: 60_000 }, async () => {
  const sam = owner(), id = await up(sam), others = Array.from({ length: 4 }, () => road({ to: { id, secret: 'no', calls: '' } }))
  for (let i = 0; i < 30 && !sam.states.includes('stormed'); i++) await Promise.all(others.map((o) => o.ask({ op: 'read' }).catch(() => {})))
  expect(sam.states).toContain('stormed')
})
