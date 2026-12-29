// A closed room for commands of somebody else's agent (room.ts), on this system, in every kind that it can have.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, test, type TestContext } from 'vitest'
import tls from 'node:tls'
import { Door, greeted } from '../src/room/door.ts'
import { gitWithoutLogin, linesApart, secretName } from '../src/room/files.ts'
import { judgeRoom, proveRoom } from '../src/room/prove.ts'
import { Room, sharedFolder, type Kind } from '../src/room/room.ts'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-room-'))), keep = path.join(root, 'keep')
afterAll(() => { execFileSync('chmod', ['-R', 'u+rwX', root]); fs.rmSync(root, { recursive: true, force: true }) })
const kinds: Kind[] = process.platform === 'darwin' ? ['mac'] : process.platform === 'linux' ? ['names', 'land'] : []
const running = (what: string) => process.platform === 'linux' && fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p)).some((p) => { try { return fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').replaceAll('\0', ' ').trim() === what } catch { return false } })

describe.each(kinds)('the room: %s', (kind) => {
  let holds = false, n = 0
  const shared = () => {
    const share = path.join(root, `share-${kind}-${n++}`)
    fs.mkdirSync(path.join(share, 'src'), { recursive: true }); fs.mkdirSync(path.join(share, '.git/hooks'), { recursive: true })
    for (const [f, t] of Object.entries({ 'a.txt': 'hello', 'src/one.ts': '1', 'src/two.ts': '2', '.env': 'MADE_UP=1', 'src/old.ts': 'x' })) fs.writeFileSync(path.join(share, f), t)
    return share
  }
  const open = (share: string, more = {}) => Room.open({ share, keep, kind, door: null, ...more })
  beforeAll(async () => {
    const p = await proveRoom(keep, [kind])
    holds = p.ok
    // Where this system refuses it (Ubuntu: namespaces), it says so, and nothing else.
    if (!p.ok) expect(p.why).toMatch(/not permitted|denied|uid_map|Landlock/)
  }, 60_000)
  const it = (name: string, act: (c: TestContext) => Promise<void>, ms = 60_000) => test(name, { timeout: ms }, async (c) => { if (!holds) return c.skip(); await act(c) })

  it('each attempt counts, and one that was not made is no proof', async () => {
    const p = await proveRoom(keep, [kind])
    if (!p.ok) throw new Error(p.why)
    for (const name of Object.keys(p.seen)) {
      const { [name]: was, ...rest } = p.seen
      if (judgeRoom(kind, rest).ok) continue
      expect(judgeRoom(kind, { ...p.seen, [name]: was === 'yes' ? 'no' : 'yes' }), name).toMatchObject({ ok: false })
    }
    expect(Object.keys(p.seen).filter((name) => { const { [name]: _, ...rest } = p.seen; return !judgeRoom(kind, rest).ok }).length).toBeGreaterThanOrEqual(10)
    expect(fs.readdirSync(keep).filter((f) => f.startsWith('try-'))).toEqual([])
  })

  it('what is changed lies apart, is listed, and only ordinary files are taken', async () => {
    const share = shared(), room = await open(share)
    const ran = await room.runCommand('echo changed > a.txt; echo 3 > src/three.ts; rm src/old.ts; mkdir -p new/deep; echo d > new/deep/x.ts; echo "echo hi" > .git/hooks/pre-commit; chmod +x .git/hooks/pre-commit; ln -s /etc/passwd link; printf "#!/bin/sh\\n" > src/two.ts; chmod +x src/two.ts; cat .env | wc -c; pwd')
    expect(ran).toMatchObject({ code: 0, cut: false })
    expect(ran.out.split('\n')[0]!.trim()).toBe('0')
    // Files stay for the next command.
    expect((await room.runCommand('cat a.txt src/three.ts')).out).toBe('changed\n3\n')
    expect(fs.readFileSync(path.join(share, 'a.txt'), 'utf8')).toBe('hello')
    await room.close()
    await expect(room.runCommand('true')).rejects.toThrow('closed')
    const all = room.files.changes()
    expect(all.map((c) => [c.file, c.how, c.care])).toEqual([
      ['.git/hooks/pre-commit', 'new', true], ['a.txt', 'changed', false], ['link', 'new', true], ['new/deep/x.ts', 'new', false], ['src/old.ts', 'gone', false], ['src/three.ts', 'new', false], ['src/two.ts', 'changed', true],
    ])
    expect(room.files.take([...all.filter((c) => !c.care).map((c) => c.file), 'link', 'src/one.ts', '../out'])).toEqual([{ file: 'link', why: 'not an ordinary file' }, { file: 'src/one.ts', why: 'not changed' }, { file: '../out', why: 'not changed' }])
    expect(fs.readFileSync(path.join(share, 'a.txt'), 'utf8')).toBe('changed\n')
    expect(fs.readFileSync(path.join(share, 'new/deep/x.ts'), 'utf8')).toBe('d\n')
    expect(fs.existsSync(path.join(share, 'src/old.ts'))).toBe(false)
    expect(fs.existsSync(path.join(share, '.git/hooks/pre-commit'))).toBe(false)
    expect(fs.readFileSync(path.join(share, '.env'), 'utf8')).toBe('MADE_UP=1')
    await room.clear()
    expect(fs.existsSync(room.dir)).toBe(false)
  })

  it('a folder made anew hides what was in it, and that is gone', async () => {
    const share = shared(), room = await open(share)
    await room.runCommand('rm -r src; mkdir src; echo 1 > src/new.ts; mv a.txt b.txt')
    expect(room.files.changes().map((c) => [c.file, c.how])).toEqual([['a.txt', 'gone'], ['b.txt', 'new'], ['src/new.ts', 'new'], ['src/old.ts', 'gone'], ['src/one.ts', 'gone'], ['src/two.ts', 'gone']])
    await room.clear()
  })

  it('what the owner does meanwhile is his: it is not in the changes, and never replaced by itself', async () => {
    const share = shared(), room = await open(share)
    fs.writeFileSync(path.join(share, 'new-of-his.txt'), 'made while the job ran')
    fs.writeFileSync(path.join(share, 'a.txt'), 'second, by the owner'); fs.writeFileSync(path.join(share, 'src/one.ts'), 'his'); fs.rmSync(path.join(share, 'src/two.ts'))
    await room.runCommand('echo theirs > a.txt; echo theirs > src/three.ts; rm src/one.ts; echo theirs > src/two.ts')
    fs.writeFileSync(path.join(share, 'src/three.ts'), 'his own three')
    await room.close()
    expect(room.files.changes().map((c) => [c.file, c.how, c.yours])).toEqual([['a.txt', 'changed', true], ['src/one.ts', 'gone', true], ['src/three.ts', 'new', true], ['src/two.ts', 'changed', true]])
    const names = ['a.txt', 'src/one.ts', 'src/three.ts', 'src/two.ts']
    expect(room.files.take(names)).toEqual(names.map((file) => ({ file, why: 'you changed it too' })))
    expect(fs.readFileSync(path.join(share, 'a.txt'), 'utf8')).toBe('second, by the owner')
    // One he chose is no yes to the others.
    expect(room.files.take(names, { yours: ['src/one.ts'] }).map((l) => l.file)).toEqual(['a.txt', 'src/three.ts', 'src/two.ts'])
    expect(room.files.putBack()).toEqual([])
    // Chosen by his own hand, and put back.
    expect(room.files.take(names, { yours: names })).toEqual([])
    expect(fs.readFileSync(path.join(share, 'a.txt'), 'utf8')).toBe('theirs\n')
    expect(room.files.putBack()).toEqual([])
    expect(Object.fromEntries(['a.txt', 'src/one.ts', 'src/three.ts', 'new-of-his.txt'].map((f) => [f, fs.readFileSync(path.join(share, f), 'utf8')]))).toEqual({ 'a.txt': 'second, by the owner', 'src/one.ts': 'his', 'src/three.ts': 'his own three', 'new-of-his.txt': 'made while the job ran' })
    expect(fs.existsSync(path.join(share, 'src/two.ts'))).toBe(false)
    await room.clear()
  })

  it('all that was taken can be put back, but not over what he did since', async () => {
    const share = shared(), room = await open(share), all = () => execFileSync('sh', ['-c', 'find . -type f | sort | xargs ls -ln --time-style=+%s 2>/dev/null || find . -type f | sort | xargs ls -lnT; cat a.txt src/*'], { cwd: share, encoding: 'utf8' }), before = all()
    await room.runCommand('echo changed > a.txt; rm src/old.ts; mkdir -p new/deep; echo d > new/deep/x.ts; echo two > src/two.ts')
    await room.close()
    expect(room.files.canPutBack).toBe(false)
    expect(room.files.take(room.files.changes().map((c) => c.file))).toEqual([])
    expect(all()).not.toBe(before)
    fs.writeFileSync(path.join(share, 'src/two.ts'), 'since')
    expect(room.files.putBack()).toEqual([{ file: 'src/two.ts', why: 'you changed it since' }])
    fs.writeFileSync(path.join(share, 'src/two.ts'), '2')
    expect(fs.existsSync(path.join(share, 'new'))).toBe(false)
    expect(all().replace(/^.*two.*$/gm, '')).toBe(before.replace(/^.*two.*$/gm, ''))
    // After the rest was thrown away it still goes.
    await Room.thin(room.dir)
    expect(Room.again({ share, keep, id: path.basename(room.dir).slice(5) })!.files.canPutBack).toBe(true)
    await room.clear()
  })

  it('a room that was never whole gives nothing back', async () => {
    const share = shared(), room = await open(share)
    await room.runCommand('rm -r src; echo x > a.txt'); await room.close()
    fs.rmSync(path.join(room.dir, 'was.json'))
    expect(room.files.changes()).toEqual([])
    await room.clear()
  })

  it('what holds a key is empty in it: by name, by what is in it, and git without the login', async () => {
    const share = shared(), key = `ghp_${'Ab3'.repeat(12)}`
    for (const [f, t] of Object.entries({ 'prod.env': 'MADE_UP=1', 'server.KEY': 'made-up', 'id_utils.py': 'print(1)', 'src/credentials.ts': 'code', 'src/config.ts': `const t = '${key}'`, 'src/shown.ts': `const t = '${key}'`, '.env.example': 'A=' })) fs.writeFileSync(path.join(share, f), t)
    fs.writeFileSync(path.join(share, '.git/config'), `[remote "origin"]\n\turl = https://sam:${key}@example.com/shop.git\n`)
    expect(sharedFolder(share)).toMatchObject({ hidden: expect.arrayContaining(['.env', 'prod.env', 'server.KEY']), keys: ['src/config.ts', 'src/shown.ts'] })
    const room = await open(share, { show: ['src/shown.ts'] })
    const { out } = await room.runCommand('wc -c .env prod.env server.KEY id_utils.py src/credentials.ts src/config.ts src/shown.ts .env.example; cat .git/config; echo KEY=2 > .env; echo x >> .git/config; echo ok >> src/config.ts')
    const sizes = Object.fromEntries([...out.matchAll(/^\s*(\d+) (\S+)$/gm)].map((m) => [m[2], Number(m[1])]))
    expect(sizes).toMatchObject({ '.env': 0, 'prod.env': 0, 'server.KEY': 0, 'id_utils.py': 8, 'src/credentials.ts': 4, 'src/config.ts': 0, 'src/shown.ts': 52, '.env.example': 2 })
    expect(out).toContain('url = https://example.com/shop.git')
    expect(out).not.toContain(key)
    // One that he makes while it is open: where the room lies over his folder it would be seen.
    fs.writeFileSync(path.join(share, 'src/late.pem'), 'made-up')
    expect((await room.runCommand('cat src/late.pem')).out).not.toContain('made-up')
    await room.close()
    const all = room.files.changes()
    expect(all.map((c) => [c.file, c.care])).toEqual([['.env', true], ['.git/config', true], ['src/config.ts', true]])
    expect(all.every((c) => c.hidden)).toBe(true)
    // Neither is his key said where he looks at what changed.
    for (const c of all) expect(room.files.look(c.file)).toEqual({ before: null, after: null })
    expect(room.files.take(all.map((c) => c.file), { yours: all.map((c) => c.file) })).toEqual(all.map((c) => ({ file: c.file, why: 'yours has a key in it' })))
    expect(fs.readFileSync(path.join(share, 'src/config.ts'), 'utf8')).toContain(key)
    expect(fs.readFileSync(path.join(share, '.env'), 'utf8')).toBe('MADE_UP=1')
    await room.clear()
  })

  it('nobody in it hears whose computer it is', async () => {
    const share = shared(), room = await open(share), me = os.userInfo().username
    const { out } = await room.runCommand('pwd; id; whoami; uname -a; date +%Z; env; cat /etc/passwd /etc/hostname /etc/hosts /proc/self/mountinfo /proc/1/cmdline /proc/self/cgroup 2>/dev/null; readlink -f "$(command -v node)"')
    expect(out).toContain('UTC')
    expect(out).not.toContain(`${os.homedir()}/`)
    if (kind !== 'mac') expect(out.includes(os.hostname())).toBe(false)
    if (!['runner', 'guest'].includes(me)) expect(new RegExp(`(?<![\\w-])${me}(?![\\w-])`).test(out)).toBe(false)
    await room.clear()
  })

  it('node, npm and Python work in it, though it does not say what this computer is called', async () => {
    const room = await open(shared()), { out } = await room.runCommand(`node -e 'const os = require("os"); console.log("os", os.type(), os.release().length > 0, os.hostname() === ""); fetch("http://127.0.0.1:9").catch(() => console.log("fetch runs"))'; echo "npm $(npm --version)"; python3 -c 'import platform; print("python", platform.system()); print(platform.node())'`)
    const system = kind === 'mac' ? 'Darwin' : 'Linux'
    expect(out).toContain(`os ${system} true false`)
    expect(out).toContain('fetch runs')
    expect(out).toMatch(/^npm \d+\.\d+/m)
    expect(out).toContain(`python ${system}`)
    expect(out).not.toContain(os.hostname())
    await room.clear()
  })

  it('a folder with odd signs in its name is the one that is opened', async () => {
    const share = path.join(root, `odd ${kind},a:b [x] 'y' "z"`)
    fs.mkdirSync(share); fs.writeFileSync(path.join(share, 'here.txt'), 'the right one')
    const room = await open(share)
    expect(await room.runCommand('cat here.txt; echo 2 > here.txt')).toMatchObject({ code: 0, out: 'the right one' })
    expect(room.files.changes().map((c) => c.file)).toEqual(['here.txt'])
    await room.clear()
  })

  if (fs.existsSync('/mnt/c/Windows/System32/whoami.exe')) it('a program of Windows does not start in it', async (t) => {
    const share = shared()
    fs.copyFileSync('/mnt/c/Windows/System32/whoami.exe', path.join(share, 'whoami.exe')); fs.chmodSync(path.join(share, 'whoami.exe'), 0o755)
    // Outside it does; on a busy computer Windows itself refuses at times.
    let says = ''
    for (let i = 0; i < 3 && !says; i++) try { says = execFileSync(path.join(share, 'whoami.exe'), { encoding: 'utf8', timeout: 10_000 }).trim() } catch { await new Promise((ok) => setTimeout(ok, 1000)) }
    const room = await open(share), ran = await room.runCommand('./whoami.exe; echo "it says $?"', { secs: 20 })
    await room.clear()
    expect(ran.out).not.toContain('it says 0')
    if (!says) return t.skip('Windows started it outside neither, so the room shows nothing here')
    expect(says).toContain('\\')
    expect(ran.out).not.toContain(says)
  })

  it('no change is taken along a link, of the job or of the owner', async () => {
    const share = shared(), out = path.join(root, `outside-${kind}`), room0 = path.join(out, 'x')
    fs.mkdirSync(out); fs.symlinkSync(out, path.join(share, 'way'))
    const room = await open(share)
    await room.runCommand(`rm way; mkdir way; echo bad > way/x; rm -r src; ln -s ${out} src; true`)
    const all = room.files.changes(), left = room.files.take(all.map((c) => c.file))
    expect(fs.existsSync(room0)).toBe(false)
    expect(left.map((l) => l.file)).toContain('way/x')
    expect(fs.lstatSync(path.join(share, 'src')).isDirectory()).toBe(true)
    await room.clear()
  })

  it('it ends by itself, with all it started, and by Stop', async () => {
    const room = await open(shared()), began = Date.now()
    const steps = `perl -MPOSIX -e 'exit if fork; POSIX::setsid(); exit if fork; open STDIN,q(/dev/null);open STDOUT,q(>/dev/null);open STDERR,q(>/dev/null); exec q(/bin/sleep),q(97${kind.length}1)'`
    expect(await room.runCommand(`${steps}; sleep 60`, { secs: 2 })).toMatchObject({ why: 'time' })
    expect(Date.now() - began).toBeLessThan(15_000)
    expect(running(`/bin/sleep 97${kind.length}1`)).toBe(false)
    await room.runCommand(`${steps}; sleep 0.3`)
    expect(running(`/bin/sleep 97${kind.length}1`)).toBe(false)
    const long = room.runCommand('sleep 60'), again = await room.runCommand('true').catch((e) => String(e))
    expect(again).toContain('already')
    await room.close()
    expect(await long).toMatchObject({ why: 'stopped' })
    await room.clear()
  })

  it('memory has a limit, and so has what is said', async () => {
    const room = await open(shared(), { mb: 300 })
    const ran = await room.runCommand(`perl -e 'my @a; for (1..1500) { push @a, "x" x 1048576; select undef,undef,undef,0.002 } print "had it all"'`, { secs: 40 })
    expect(ran.out).not.toContain('had it all')
    expect(ran.code).not.toBe(0)
    expect(await room.runCommand(`perl -e 'print "y" x 1000000'`)).toMatchObject({ cut: true })
    await room.clear()
  })

  it('through the door to a registry by name, and past it nowhere', async () => {
    // A made-up registry can't be had by name, so what the door says is looked at.
    const room = await open(shared(), { door: ['registry.example'] })
    const say = (host: string) => `perl -MIO::Socket::INET -e '$ENV{HTTPS_PROXY} =~ m{//(.*):(\\d+)} or die "no way"; my $s = IO::Socket::INET->new(PeerAddr => $1, PeerPort => $2, Timeout => 5) or die "no door: $!"; print $s "CONNECT ${host}:443 HTTP/1.1\\r\\nHost: x\\r\\n\\r\\n"; my $l = <$s>; print $l // "closed\\n"'`
    expect((await room.runCommand(say('example.com'))).out).toContain('403')
    expect((await room.runCommand(say('registry.example'))).out).not.toContain('403')
    expect((room as unknown as { door: Door }).door.asked).toEqual(['refused example.com', 'registry.example'])
    await room.clear()
  })

  it('a folder that is too much, or that holds the room, is not opened', async () => {
    for (const share of ['/', path.dirname(os.homedir()), os.homedir()]) await expect(open(share), share).rejects.toThrow('too much')
    await expect(Room.open({ share: root, keep, kind, door: null })).rejects.toThrow('too much')
  })
})

test('the door is closed with the room, and speaks to nobody else', async () => {
  const door = new Door(['registry.example']); await door.listen()
  const c = net.connect(Number(door.at), '127.0.0.1'); let said = ''
  c.on('data', (d) => (said += d)); c.on('error', () => {}); c.write('GET http://example.com/ HTTP/1.1\r\nHost: example.com\r\n\r\n')
  await new Promise((r) => setTimeout(r, 200))
  expect(said).toContain('403')
  door.close()
  await new Promise((r) => setTimeout(r, 100))
  expect(c.destroyed || c.readableEnded).toBe(true)
})

test('the door reads whom the greeting of TLS is for, whole or in parts', async () => {
  const hello = async (servername: string) => {
    const got = await new Promise<Buffer>((ok) => { const s = net.createServer((c) => { c.once('data', (d) => { ok(d); c.destroy(); s.close() }); c.on('error', () => {}) }).listen(0, '127.0.0.1', () => { tls.connect({ port: (s.address() as net.AddressInfo).port, host: '127.0.0.1', servername, rejectUnauthorized: false }).on('error', () => {}) }) })
    return got
  }
  const one = await hello('registry.example')
  expect(greeted(one)).toBe('registry.example')
  for (const n of [0, 3, 5, 60, one.length - 1]) expect(greeted(one.subarray(0, n)), String(n)).toBe(null)
  // The same in two records.
  const body = one.subarray(5), cut = (b: Buffer) => Buffer.concat([Buffer.from([22, 3, 1, b.length >> 8, b.length & 255]), b])
  expect(greeted(Buffer.concat([cut(body.subarray(0, 40)), cut(body.subarray(40))]))).toBe('registry.example')
  expect(greeted(Buffer.from('GET / HTTP/1.1\r\n'))).toBe(false)
  // A name in the open that hides another one.
  const long = body.readUIntBE(1, 3), end = body.subarray(4, 4 + long), ech = Buffer.from([0xfe, 0x0d, 0, 1, 0])
  let at = 34; at += 1 + end[at]!; at += 2 + end.readUInt16BE(at); at += 1 + end[at]!
  const more = Buffer.concat([end.subarray(0, at), Buffer.from([(end.readUInt16BE(at) + 5) >> 8, (end.readUInt16BE(at) + 5) & 255]), end.subarray(at + 2), ech])
  expect(greeted(cut(Buffer.concat([Buffer.from([1, 0, more.length >> 8, more.length & 255]), more])))).toBe(false)
  const door = new Door(['registry.example']); await door.listen()
  const through = (servername: string) => new Promise<string>((ok) => {
    const c = net.connect(Number(door.at), '127.0.0.1'); c.on('error', () => {}); c.write('CONNECT registry.example:443 HTTP/1.1\r\n\r\n')
    c.once('data', () => { const t = tls.connect({ socket: c, servername, rejectUnauthorized: false }); t.on('error', (e) => ok(e.message)); t.on('secureConnect', () => ok('in')) })
  })
  expect(await through('elsewhere.example')).not.toBe('in')
  expect(door.refused).toEqual(['elsewhere.example'])
  door.close()
})

test('lines that came and went are counted', () => {
  const text = (...l: (string | number)[]) => `${l.join('\n')}\n`
  for (const [a, b, added, removed] of [['', text(1, 2), 2, 0], [text(1, 2), '', 0, 2], [text(1, 2, 3), text(1, 'x', 'y', 3), 2, 1], [text('a', 'b', 'c', 'd'), text('b', 'c', 'e', 'd', 'f'), 2, 1], [text(1), text(1), 0, 0], ['a', 'a\n', 0, 0]] as const) expect(linesApart(a, b), JSON.stringify([a, b])).toEqual({ added, removed })
  const far = (n: number) => text(...Array.from({ length: 3_000 }, (_, i) => i * 7 + n)), began = Date.now()
  expect(linesApart(far(1), far(2))).toBe(null)
  expect(Date.now() - began).toBeLessThan(5_000)
})

test('a folder can be named from home, and home itself is too much', () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'room-home-'))), was = process.env['HOME']
  fs.mkdirSync(path.join(home, 'work', 'shop'), { recursive: true })
  process.env['HOME'] = home
  try {
    expect(sharedFolder('~/work/shop').folder).toBe(path.join(home, 'work', 'shop'))
    for (const at of ['~/', '~/work/..', '~/none', '~', 'work/shop']) expect(() => sharedFolder(at), at).toThrow()
  } finally {
    process.env['HOME'] = was
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('which names mean a key, and what is left of a git config', () => {
  for (const f of ['.env', '.ENV.local', 'prod.env', 'a/server.KEY', 'x.p12', '.pypirc', 'credentials', 'Credentials.JSON', 'service-account-7.json', 'secrets.yaml', 'main.tfstate', 'kubeconfig', 'id.json', 'my-keypair.json', 'hot_wallet.json', 'id_rsa', 'id_ed25519_work', '.dev.vars']) expect(secretName(f), f).toBe(true)
  for (const f of ['id_utils.py', 'env.ts', 'credentials.ts', 'secrets.ts', '.env.example', 'id_rsa.pub', 'monkey.txt', 'keys.md', 'package.json']) expect(secretName(f), f).toBe(false)
  expect(gitWithoutLogin('[remote "o"]\n\turl = https://x:y@example.com/a.git\n[http]\n\textraheader = AUTHORIZATION: basic abc\n\turl = git@example.com:a.git\n')).toBe('[remote "o"]\n\turl = https://example.com/a.git\n[http]\n\textraheader =\n\turl = git@example.com:a.git\n')
})
