// A computer whose power goes: what the system had not written yet comes back empty, cut in half or not at all. The hub starts
// with every file of its folder like that. What it cannot make again has its last good copy (src/last-good.ts); what it can, it
// makes; the rest costs what stood in it. The databases guard themselves.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { hubPaths, initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { mend } from '../src/last-good.ts'
import { loadVapidKeys } from '../src/push.ts'
import { pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

const DIST = path.resolve(import.meta.dirname, '../dist/hub.mjs')
const NAME = 'hub.example.test', VALUE = 'made-up value'
const HOW = { empty: () => Buffer.alloc(0), half: (was: Buffer) => was.subarray(0, Math.floor(was.length / 2)), zeros: (was: Buffer) => Buffer.alloc(was.length), missing: () => null }
type How = keyof typeof HOW
const spoil = (file: string, how: How) => { const left = HOW[how](fs.readFileSync(file)); if (left) fs.writeFileSync(file, left); else fs.rmSync(file) }

const KEYS = ['config.json', 'moved.json', 'signing-key', 'admin-token', 'vault-key', 'vapid.json', 'ca/ca.key', 'ca/ca.crt']
const MADE = ['ca/server.key', 'ca/server.crt', 'voice-cert.pem', 'road-lock/this-hub']
const gone = { pid: 999999, started: 'x:1' }
// What else lies in the folder of a hub that has been in use, as far as a start or the first look at it reads it.
const REST = {
  'backup-state.json': { tried: 1 }, 'backup-offer.json': { folder: 'sftp:sam@nas:/x' }, 'update.json': { checked: { supported: false, checked_at: 1 } }, 'agent-update.json': { machine: 'laptop' }, 'agent-cert.json': { reads: {} },
  'jobs.json': [{ name: 'x', unit: null, pid: null, log: '/none', started: '2026-01-01' }], 'connect.json': { machine: 'laptop', stage: 'ready', at: '2026-01-01T00:00:00Z' }, 'promised.json': ['1'], 'joined.json': { address: '127.0.0.1', port: 1 },
  'voice-notes.json': { at: '2026-01-01', done: true }, 'talk-setup.json': { id: 'x', at: '2026-01-01' }, 'carried.json': { v: 3, at: 1, machines: [] }, 'slept.json': { at: 1, on: 'x' }, 'model-catalogues.json': { a: {} },
  'discord-servers.json': { owner: null, bots: {} }, 'discord-side.json': { stage: 'x' }, 'discord-bring.json': { stage: 'x' }, 'restored.json': { at: '2026-01-01' }, 'ffmpeg.json': { at: 'x' }, 'replicas.json': { a: {} },
  'switch-seen.json': { switch: 'x', by: 1, started: null, at: 1 }, 'port-opened.json': { at: 1 }, 'update.lock': gone, 'owner.pid': { ...gone, what: 'hub', at: 'x' }, 'hub.pid': '999999\nx\n', 'kimaki.pid': '999999\nx\n',
  'kimaki.start.json': { pid: '/none' }, 'writer-999999.pid': gone, 'restoring.pid': gone, 'import/progress.json': { a: 1 }, 'import/report.json': { finished: 'x', guilds: {} }, 'apps/list.json': { signed: null },
  'apps/0.1.0/release.json': { version: '0.1.0', files: {} }, 'apps/0.1.0/files.json': {}, 'uploads/0123456789abcdef0123456789abcdef.json': { device: 'x', attachment: '1' }, 'uploads/0123456789abcdef0123456789abcdef': 'abc',
  'laptop.env': 'KIMAKI_BOT_TOKEN=1:x\n', 'discord-app.json': { client_id: '1', client_secret: 'x' }, 'own-way/at.json': { address: '100.64.0.9', name: 'hub.example.ts.net', login: 'owner@example.com' },
}

describe.skipIf(!fs.existsSync(DIST))('the built hub starts', () => {
  let root: string, guildId: string, owner: TestDevice, vapid: string, ca: string
  const copies: string[] = []
  beforeAll(async () => {
    const t = await startTestHub()
    await t.hub.stop()
    const config = initHub(t.paths, { port: 0, privateListener: { address: '127.0.0.1', port: 0, httpPort: 0, names: [NAME], allowedCidrs: ['127.0.0.0/8'] } })
    fs.writeFileSync(path.join(t.paths.root, 'moved.json'), JSON.stringify({ epoch: 3 }))
    const hub = new Hub({ paths: t.paths, config, port: 0, webDir: `${t.paths.root}/web` })
    await hub.start()
    owner = await pairedDevice(hub)
    await owner.json('/client/secrets', { method: 'POST', json: { name: 'SOME_KEY', value: VALUE } })
    root = t.paths.root, guildId = config.guildId, vapid = hub.notifications.keys.publicKey
    await hub.stop()
    ca = fs.readFileSync(path.join(root, 'ca/ca.crt'), 'utf8')
    for (const [name, what] of Object.entries(REST)) {
      fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
      fs.writeFileSync(path.join(root, name), typeof what === 'string' ? what : JSON.stringify(what), { mode: 0o600 })
    }
  }, 60_000)
  afterAll(() => { for (const dir of [root, ...copies]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) })

  async function starts(files: string[], how: How, { copy = true } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-stop-'))
    copies.push(dir)
    fs.cpSync(root, dir, { recursive: true, preserveTimestamps: true })
    if (!copy) fs.rmSync(path.join(dir, 'last-good'), { recursive: true })
    for (const file of files) spoil(path.join(dir, file), how)
    const child = spawn(process.execPath, [DIST, 'start'], { cwd: dir, env: { ...process.env, NODE_PATH: undefined, VOCORUM_DIR: dir, VOCORUM_KIMAKI_DIRS: dir, VOCORUM_SYSTEMCTL: '/bin/false', VOCORUM_JOURNALCTL: '/bin/false', VOCORUM_PREVIEW_FETCH: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] })
    const over = new Promise((resolve) => child.once('exit', resolve))
    let said = ''
    for (const out of [child.stdout, child.stderr]) out.setEncoding('utf8').on('data', (text) => (said += text))
    try {
      const url = await waitFor(() => {
        if (child.exitCode !== null) throw new Error(`${files.join(', ')} ${how}: the hub ended:\n${said}`)
        return /listening on (http:\S+)/.exec(said)?.[1]
      }, { timeout: 60_000 })
      const phone = Object.assign(new TestDevice({ localUrl: url, port: Number(new URL(url).port) } as Hub), { cookie: owner.cookie, authenticator: owner.authenticator })
      const state = await phone.json('/client/state')
      const { challengeId, options } = await phone.json('/client/secrets/SOME_KEY/confirm', { method: 'POST', json: { action: 'reveal' } })
      const secret = await phone.json('/client/secrets/SOME_KEY/reveal', { method: 'POST', json: { challengeId, response: phone.authenticator.authenticate(options, phone.origin) } }).then((r) => r.value, (error: Error) => error.message)
      const admin = await fetch(`${url}/admin/stats`, { headers: { authorization: `Bearer ${fs.readFileSync(path.join(dir, 'admin-token'), 'utf8')}` } })
      return { said, home: state.guilds[0]?.id, secret, admin: admin.status, vapid: JSON.parse(fs.readFileSync(path.join(dir, 'vapid.json'), 'utf8')).publicKey, sameCa: fs.readFileSync(path.join(dir, 'ca/ca.crt'), 'utf8') === ca }
    } finally {
      child.kill('SIGKILL')
      await over
    }
  }
  const asBefore = () => ({ home: guildId, secret: VALUE, admin: 200, vapid, sameCa: true })

  test.each(Object.keys(HOW) as How[])('with each file it cannot make again %s, and nothing is lost', async (how) => {
    for (const file of KEYS) expect(await starts([file], how), `${file} ${how}`).toMatchObject({ ...asBefore(), said: expect.stringContaining(`${file} could not be read: the last good copy is back`) })
  }, 200_000)

  test.each(Object.keys(HOW) as How[])('with all the others %s', async (how) => {
    expect(await starts([...MADE, ...Object.keys(REST)], how)).toMatchObject(asBefore())
  }, 90_000)

  test('without a copy too, but for whose hub it is: what is lost is made anew, and said', async () => {
    const other = await starts(KEYS.slice(2), 'half', { copy: false })
    expect(other).toMatchObject({ home: guildId, sameCa: false, said: expect.stringContaining('the secrets that were saved cannot be read any more') })
    expect(other.secret).toContain('SOME_KEY cannot be read any more: its key is lost. Enter it again.')
    expect(other.vapid).not.toBe(vapid)
    await expect(starts(['config.json'], 'half', { copy: false })).rejects.toThrow('Copy config.json back')
  }, 90_000)
})

describe('the last good copies', () => {
  const folder = (files: Record<string, string>) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-good-'))
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(root, name), text)
    return { root, text: (name: string) => (fs.existsSync(path.join(root, name)) ? fs.readFileSync(path.join(root, name), 'utf8') : null) }
  }
  const config = JSON.stringify({ guildId: '1', ownerUserId: '2', port: 1 })

  test('follow what is changed, and keep what somebody wrote wrong', () => {
    const f = folder({ 'config.json': config })
    expect(mend(f)).toEqual([])
    fs.writeFileSync(path.join(f.root, 'config.json'), config.replace('1}', '2}'))
    expect(mend(f)).toEqual([])
    fs.writeFileSync(path.join(f.root, 'config.json'), '{ "guildId": ')
    expect(mend(f)).toEqual(['config.json'])
    expect([f.text('config.json'), f.text('config.json.broken')]).toEqual([config.replace('1}', '2}'), '{ "guildId": '])
    expect(fs.statSync(path.join(f.root, 'last-good/config.json')).mode & 0o077).toBe(0)
  })

  test("an agent's key comes back where its file was cut, and not where somebody took a line or the file away", () => {
    const env = 'KIMAKI_BOT_TOKEN=1:made-up\nOPENCODE_PATH=/usr/bin/opencode\n', f = folder({ 'laptop.env': env }), write = (text: string) => fs.writeFileSync(path.join(f.root, 'laptop.env'), text)
    mend(f)
    for (const cut of ['', env.slice(0, 40), '\0'.repeat(env.length)]) {
      write(cut)
      expect(mend(f), JSON.stringify(cut)).toEqual(['laptop.env'])
      expect(f.text('laptop.env')).toBe(env)
    }
    write('KIMAKI_BOT_TOKEN=1:made-up\n')
    expect(mend(f)).toEqual([])
    fs.rmSync(path.join(f.root, 'laptop.env'))
    expect(mend(f)).toEqual([])
    expect([f.text('laptop.env'), f.text('last-good/laptop.env')]).toEqual([null, null])
  })
})

describe('a file that is there, and cannot be read or copied at this moment', () => {
  afterEach(() => void vi.restoreAllMocks())
  const root = () => {
    const paths = hubPaths(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-held-')), 'hub'))
    initHub(paths)
    loadVapidKeys(paths.vapid)
    return paths
  }
  // As a scanner on Windows holds it.
  const held = (file: string) => {
    const read = fs.readFileSync
    vi.spyOn(fs, 'readFileSync').mockImplementation(((at: fs.PathOrFileDescriptor, ...rest: []) => { if (at === file) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); return read(at, ...rest) }) as typeof fs.readFileSync)
  }

  test('is not taken for lost: neither another key nor an older copy takes its place', () => {
    const paths = root()
    mend(paths)
    fs.writeFileSync(paths.adminToken, 'b'.repeat(64))
    const before = [paths.vapid, paths.adminToken].map((file) => fs.readFileSync(file, 'utf8'))
    held(paths.vapid)
    expect(() => loadVapidKeys(paths.vapid)).toThrow('EBUSY')
    vi.restoreAllMocks()
    held(paths.adminToken)
    expect(mend(paths)).toEqual([])
    vi.restoreAllMocks()
    expect([paths.vapid, paths.adminToken].map((file) => fs.readFileSync(file, 'utf8'))).toEqual(before)
  })

  test('on a full disk no copy is made, and the hub goes on', () => {
    const paths = root()
    vi.spyOn(fs, 'writeSync').mockImplementation(() => { throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }) })
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(mend(paths)).toEqual([])
    expect(String(said.mock.calls)).toContain('no copy of')
  })
})
