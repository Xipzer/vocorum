// The hub's own Kimaki and OpenCode move to the versions a new Vocorum names: downloaded beside the
// running ones, swapped when no agent works, and back if the new ones do not come online. Stand-ins
// for both; no service manager, so nothing here touches this computer's own.

import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { ADMIN_MACHINE, adminPid, adminSetup } from '../src/admin.ts'
import { giveBackData, keepData } from '../src/agent-keep.ts'
import { AgentUpdate, outdated, updateAgent, updateFromInside } from '../src/agent-update.ts'
import { loadConfig } from '../src/config.ts'
import { thisProcess } from '../src/folder-owner.ts'
import { kimakiSetup, PROGRAMS } from '../src/kimaki-setup.ts'
import { readEnv, runningPid } from '../src/platform.ts'
import { memberDevice, pairedDevice, startTestHub } from './helpers.ts'

const jobs = vi.hoisted(() => [] as Array<{ argv: string[]; inside: string | undefined }>)
vi.mock('../src/discord/local.ts', async (real) => ({ ...(await real<object>()), detach: async (_: unknown, __: string, argv: string[]) => { jobs.push({ argv, inside: process.env['KIMAKI_DATA_DIR'] }); return '' } }))

let t: Awaited<ReturnType<typeof startTestHub>>
let own: string
const saved = { PATH: process.env['PATH'], HOME: process.env['HOME'], XDG_STATE_HOME: process.env['XDG_STATE_HOME'] ?? '' }
const linux = process.platform === 'linux'
const config = () => ({ ...loadConfig(t.paths)!, port: Number(new URL(t.hub.localUrl).port) })
const at = (name: string) => path.join(t.paths.root, name)
const said = (name: string) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8').trim().split('\n') : [])
const DATA = ['kimaki-data/kimaki.db', 'opencode.db']
const whole = (file: string) => {
  const db = new DatabaseSync(at(file), { readOnly: true })
  try { return { tables: db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r['name']), said: db.prepare('SELECT words FROM said').all().map((r) => r['words']) } } finally { db.close() }
}
const kept = () => DATA.map(whole)
const saves = () => JSON.parse(fs.readFileSync(at('agent-update.json'), 'utf8'))

const versionOf = (dir: string, version: string) => fs.writeFileSync(path.join(dir, 'node_modules/kimaki/package.json'), JSON.stringify({ name: 'kimaki', version }))

// A Kimaki that connects its bot to the hub and notes its version, or one that ends at once; an
// OpenCode that says what it is asked, or not. `changes`: both their databases, as new versions do.
function programs(dir: string, version: string, { lock = '{}', works = true, opencode = 'cli-linux-x64-baseline', answers = true as boolean | 'once' | 'again' | 'late' | 'ends once', changes = false } = {}) {
  const cli = path.join(dir, 'node_modules/kimaki/dist/cli.js')
  const bin = path.join(dir, `node_modules/@opencode/${opencode}/bin/opencode`)
  for (const file of [cli, bin]) fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(path.join(dir, 'package-lock.json'), lock)
  fs.writeFileSync(cli, `
const fs = require('node:fs')
fs.appendFileSync(${JSON.stringify(at('ran'))}, '${version} ' + process.env.OPENCODE_PATH + '\\n')
${changes ? `for (const file of ${JSON.stringify(DATA.map(at))}) { const db = new (require('node:sqlite').DatabaseSync)(file); db.exec('ALTER TABLE said RENAME TO said_anew; CREATE TABLE more (n)'); db.close() }` : ''}
${works ? '' : 'process.exit(1)'}
if (process.argv.includes('project')) { console.log('[]'); process.exit(0) }
const data = process.argv[process.argv.indexOf('--data-dir') + 1]
if (data.endsWith('admin-kimaki')) {
  const db = new (require('node:sqlite').DatabaseSync)(data + '/kimaki.db')
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS bot_tokens (token)'); db.prepare('INSERT INTO bot_tokens VALUES (?)').run('${version}'); db.close()
}
const { Client } = require(${JSON.stringify(createRequire(import.meta.url).resolve('discord.js'))})
new Client({ intents: [1], rest: { api: '${t.hub.localUrl}/api' } }).login(process.env.KIMAKI_BOT_TOKEN)
`)
  fs.writeFileSync(bin, `#!/bin/sh
echo "${version} $*" >> "${at('opencode-said')}"
case "$*" in
  "debug paths") echo "data       ${t.paths.root}"; echo "db         ${at('opencode.db')}" ;;
  api*) ${answers === 'late' || answers === 'ends once' ? `mkdir -p ${at('state/opencode')}; echo "{\\"id\\":\\"n$(cat ${at('over')} 2>/dev/null | wc -l)\\"}" > ${at('state/opencode/service.json')}; [ "$2" = delete ] ${answers === 'late' ? '' : `&& [ ! -f ${at('over')} ] `}&& echo >> ${at('over')}${answers === 'late' ? '' : `; [ -f ${at('over')} ] && [ "$2" != delete ] && [ ! -f ${at('cut')} ] && touch ${at('cut')} && exit 1`}` : answers === 'again' ? `mkdir -p ${at('state/opencode')}; [ -f ${at('state/opencode/service.json')} ] || echo "{\\"id\\":\\"$$\\"}" > ${at('state/opencode/service.json')}; [ "$2" = delete ] && (sleep 1; rm ${at('state/opencode/service.json')}) > /dev/null 2>&1 &` : answers === true ? '' : answers === 'once' ? `[ -f ${at('over')} ] && exit 1; [ "$2" = delete ] && touch ${at('over')}` : 'exit 1'}
    case "$2" in
      get) echo '{"data":[{"type":"shell","output":{"output":"it-works"}}]}' ;;
      *) echo '{"data":{"id":"ses_look"}}' ;;
    esac ;;
  *) echo "opencode v2.0.0" ;;
esac
`, { mode: 0o755 })
}
const shipped = () => fs.readFileSync(path.join(PROGRAMS, 'package-lock.json'), 'utf8')

beforeAll(async () => {
  t = await startTestHub()
  own = at('kimaki')
  const bin = at('bin')
  fs.mkdirSync(bin)
  for (const none of ['systemctl', 'launchctl']) fs.writeFileSync(path.join(bin, none), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  Object.assign(process.env, { XDG_STATE_HOME: at('state'), PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter), HOME: t.paths.root })
  if (!linux) return
  programs(own, 'first')
  fs.mkdirSync(at('kimaki-data'), { recursive: true })
  for (const file of DATA) {
    const db = new DatabaseSync(at(file))
    // The last words stand beside it, not in it, as they do when a program was just stopped.
    db.exec(`PRAGMA journal_mode = WAL; CREATE TABLE said (words); INSERT INTO said VALUES ('Hello from ${file}')`)
    db.close()
  }
  await kimakiSetup(config(), t.paths, { machine: 'desk', guilds: [], kimaki: path.join(own, 'node_modules/kimaki/dist/cli.js'), service: true, extraArgs: [] })
  await vi.waitFor(async () => expect((await t.hub.sessions.machines()).find((m) => m.name === 'desk')?.online).toBe(true), { timeout: 20_000 })
  await vi.waitFor(() => expect(t.hub.sessions.warmed).toBe(true), { timeout: 20_000 })
}, 60_000)
afterAll(async () => {
  const pid = runningPid(at('kimaki.pid'))
  for (const one of [pid, adminPid(t.paths)]) if (one) process.kill(one)
  Object.assign(process.env, saved)
  await t?.cleanup()
})

// What the hub starts, without starting it.
class Noted extends AgentUpdate {
  begun: string[][] = []
  protected override async begin(flags: string[]) { this.begun.push(flags) }
}
const look = async () => {
  const hub = new Noted(t.hub)
  hub.start()
  await hub.tick()
  hub.close()
  return { begun: hub.begun, says: hub.summary() }
}

test.skipIf(!linux)('the hub gets the new versions first, and swaps them when no agent on this computer works or asks', async () => {
  expect(outdated(t.paths)).toBe('desk')
  expect(await look()).toEqual({ begun: [['--download']], says: { machine: 'desk', state: 'waiting' } })
  programs(at('kimaki.next'), 'second', { lock: shipped() })
  const list = vi.spyOn(t.hub.sessions, 'list')
  try {
    for (const session of [{ state: 'busy' }, { state: 'waiting' }, { state: 'done', activity: { working: false, workers: true, background: 1 } }]) {
      list.mockReturnValue([{ machine: 'Desk', ...session }] as never)
      expect((await look()).begun).toEqual([])
    }
    // After a crash nobody is known to work until the chats are read.
    list.mockReturnValue([])
    t.hub.sessions.warmed = false
    try { expect((await look()).begun).toEqual([]) } finally { t.hub.sessions.warmed = true }
    // Its agent says that no run of it waits: the question in the chat is still there afterwards.
    const says = vi.spyOn(t.hub.sessions.activity, 'get').mockReturnValue({ running: false, workers: false, waiting: true })
    list.mockReturnValue([{ machine: 'desk', id: '5', state: 'waiting' }] as never)
    expect((await look()).begun).toEqual([])
    says.mockReturnValue({ running: false, workers: false, waiting: false })
    expect((await look()).begun).toEqual([['--when-idle']])
    says.mockRestore()
    // Work on another computer does not hold it.
    list.mockReturnValue([{ machine: 'laptop', state: 'busy' }, { machine: 'desk', state: 'done', activity: { working: false, workers: false, background: 9 } }] as never)
    expect((await look()).begun).toEqual([['--when-idle']])
  } finally { list.mockRestore() }
})

test.skipIf(!linux)('typed by the agent itself, the update goes on without it; typed by a person it stays in his terminal', async () => {
  expect(await updateFromInside(t.paths, {})).toBe(false)
  expect(await updateFromInside(t.paths, { KIMAKI_DATA_DIR: path.join(os.homedir(), '.kimaki') })).toBe(false)
  expect(jobs).toEqual([])
  vi.stubEnv('KIMAKI_DATA_DIR', at('kimaki-data'))
  try {
    expect(await updateFromInside(t.paths)).toBe(true)
    // The job itself is not inside any more, or it would hand itself on for ever.
    expect(jobs).toEqual([{ argv: ['kimaki', 'update'], inside: undefined }])
  } finally { vi.unstubAllEnvs() }
})

test.skipIf(!linux)('new versions that do not run: the agent is back with the ones it had, and it is not tried again', async () => {
  programs(at('kimaki.next'), 'broken', { lock: shipped(), works: false })
  await expect(updateAgent(config(), t.paths, { waitMs: 3000, steadyMs: 200 })).rejects.toThrow(/did not come online/)
  await vi.waitFor(() => expect(said('ran').map((l) => l.split(' ')[0])).toEqual(['first', 'broken', 'first']), { timeout: 10_000 })
  await vi.waitFor(async () => expect((await t.hub.sessions.machines()).find((m) => m.name === 'desk')?.online).toBe(true), { timeout: 20_000 })
  expect(saves()).toMatchObject({ failed: 'switch' })
  expect(await look()).toEqual({ begun: [], says: { machine: 'desk', state: 'failed' } })
}, 60_000)

test.skipIf(!linux)('new versions that changed the databases and then do not run: the agent has those it had, too', async () => {
  const before = kept()
  expect(before.map((d) => d.said)).toEqual(DATA.map((file) => [`Hello from ${file}`]))
  // Kimaki ends after it has changed them; then one that stays, whose OpenCode never answers, or ends again and again and is started by the next question, or ends in each last look.
  for (const [broken, why] of [[{ works: false }, /did not come online/], [{ answers: false }, /OpenCode does not work/], [{ answers: 'once' }, /OpenCode did not go on working/], [{ answers: 'again' }, /OpenCode keeps ending/], [{ answers: 'late' }, /OpenCode keeps ending/]] as const) {
    fs.rmSync(at('over'), { force: true })
    fs.rmSync(at('agent-update.json'), { force: true })
    programs(at('kimaki.next'), 'changing', { lock: shipped(), changes: true, ...broken })
    await expect(updateAgent(config(), t.paths, { waitMs: 3000, steadyMs: 'answers' in broken && broken.answers === 'again' ? 3000 : 200 })).rejects.toThrow(why)
    expect(kept()).toEqual(before)
    await vi.waitFor(() => expect(said('ran').slice(-2).map((l) => l.split(' ')[0])).toEqual(['changing', 'first']), { timeout: 10_000 })
    expect(DATA.map((file) => fs.existsSync(`${at(file)}.part`))).toEqual([false, false])
    expect(fs.readdirSync(own)).not.toContain('before')
  }
  // Nothing is kept where the disk would be full: the agent goes on as it is.
  fs.rmSync(at('agent-update.json'))
  programs(at('kimaki.next'), 'second', { lock: shipped() })
  const tries = said('ran').length
  const full = vi.spyOn(fs, 'statfsSync').mockReturnValue({ bavail: 10, bsize: 4096 } as never)
  try { await expect(updateAgent(config(), t.paths, { waitMs: 3000, steadyMs: 200 })).rejects.toThrow(/MB free on the disk/) } finally { full.mockRestore() }
  expect(said('ran')).toHaveLength(tries)
  expect(saves()).toMatchObject({ failed: 'switch' })
}, 90_000)

test.skipIf(!linux)('the old versions run again only with the databases they had, and where those cannot be put back yet it is tried again', async () => {
  const before = kept()
  fs.rmSync(at('agent-update.json'))
  programs(at('kimaki.next'), 'changing', { lock: shipped(), changes: true, works: false })
  const tries = said('ran').length
  fs.mkdirSync(at('opencode.db.part'))
  await expect(updateAgent(config(), t.paths, { waitMs: 1000, steadyMs: 200 })).rejects.toThrow()
  expect(said('ran').slice(tries).map((l) => l.split(' ')[0])).toEqual(['changing'])
  fs.rmdirSync(at('opencode.db.part'))
  expect(await look()).toEqual({ begun: [[]], says: { machine: 'desk', state: 'failed' } })
  await expect(updateAgent(config(), t.paths, { waitMs: 1000, steadyMs: 200 })).rejects.toThrow(/had not come online/)
  expect(kept()).toEqual(before)
  await vi.waitFor(() => expect(said('ran').at(-1)).toMatch(/^first /), { timeout: 10_000 })
  await vi.waitFor(async () => expect((await t.hub.sessions.machines()).find((m) => m.name === 'desk')?.online).toBe(true), { timeout: 20_000 })
  expect(await look()).toEqual({ begun: [], says: { machine: 'desk', state: 'failed' } })
}, 60_000)

test('what new versions were writing when they ended is not read into the database that is put back', async () => {
  const [file, programs] = [at('one.db'), at('one')]
  fs.mkdirSync(programs)
  const db = new DatabaseSync(file)
  const words = () => db.prepare('SELECT words FROM said').all().map((r) => r['words'])
  db.exec("CREATE TABLE said (n INTEGER PRIMARY KEY, words); BEGIN")
  for (let i = 0; i < 400; i++) db.prepare('INSERT INTO said (words) VALUES (?)').run(`${i} ${'x'.repeat(200)}`)
  db.exec('COMMIT')
  const had = words()
  await keepData(programs, [file])
  // Half of a change is in the file and its way back beside it, as where a program is ended in it.
  db.exec("PRAGMA cache_size = 2; UPDATE said SET words = words || words; BEGIN; UPDATE said SET words = 'anew'")
  const beside = fs.readFileSync(`${file}-journal`)
  db.exec('ROLLBACK')
  db.close()
  fs.writeFileSync(`${file}-journal`, beside)
  await giveBackData(programs)
  const back = new DatabaseSync(file)
  try {
    expect(back.prepare('SELECT words FROM said').all().map((r) => r['words'])).toEqual(had)
    expect(back.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }])
  } finally { back.close() }
})

test.skipIf(!linux)('new versions that run take their place; OpenCode is stopped too and found under a new name', async () => {
  fs.rmSync(at('kimaki.next'), { recursive: true, force: true })
  // Its OpenCode ends once in a look, as a slow one is ended by its own client, and the next one stays.
  fs.rmSync(at('over'), { force: true })
  programs(at('kimaki.next'), 'second', { lock: shipped(), opencode: 'cli-linux-x64', answers: 'ends once' })
  // A message came between the look of the hub and this job: its run is not cut, and the hub looks again.
  const was = { version: JSON.parse(fs.readFileSync(at('agent-update.json'), 'utf8')).version, at: '2026-01-01T00:00:00.000Z' }
  fs.writeFileSync(at('agent-update.json'), JSON.stringify(was))
  const ran = said('ran').length, pid = runningPid(at('kimaki.pid'))
  const works = vi.spyOn(t.hub.agentUpdate, 'atWork').mockReturnValue(true)
  expect(await updateAgent(config(), t.paths, { whenIdle: true, steadyMs: 200 })).toBe('later')
  expect([said('ran').length, runningPid(at('kimaki.pid')), JSON.parse(fs.readFileSync(at('agent-update.json'), 'utf8'))]).toEqual([ran, pid, was])
  // A hub that does not answer starts again just now, and the agent works on through it.
  works.mockReturnValue(false)
  expect(await updateAgent({ ...config(), port: 1 }, t.paths, { whenIdle: true, steadyMs: 200 })).toBe('later')
  expect(said('ran')).toHaveLength(ran)
  expect(await updateAgent(config(), t.paths, { whenIdle: true, steadyMs: 200 })).toBe(true)
  works.mockRestore()
  for (const did of ['over', 'cut']) expect(fs.existsSync(at(did))).toBe(true)
  const opencode = path.join(own, 'node_modules/@opencode/cli-linux-x64/bin/opencode')
  expect(said('ran').at(-1)).toBe(`second ${opencode}`)
  expect(readEnv(at('desk.env'))['OPENCODE_PATH']).toBe(opencode)
  expect(said('opencode-said')).toContain('first service stop')
  expect(fs.readdirSync(t.paths.root).filter((f) => /^(kimaki\.(part|next|old)|agent-update)/.test(f))).toEqual([])
  expect(outdated(t.paths)).toBeNull()
  expect(await updateAgent(config(), t.paths)).toBe(false)
  expect(await look()).toEqual({ begun: [], says: null })
}, 60_000)

test.skipIf(!linux)('a computer turned off during the swap has one whole copy when the hub starts', async () => {
  const cli = path.join(own, 'node_modules/kimaki/dist/cli.js')
  // Between the two moves.
  fs.renameSync(own, at('kimaki.old'))
  expect(await look()).toEqual({ begun: [], says: null })
  expect(fs.existsSync(cli)).toBe(true)
  // While copies that did not run were taken away again: part of them is still there.
  fs.cpSync(own, at('kimaki.old'), { recursive: true })
  fs.rmSync(path.join(own, 'package-lock.json'))
  fs.rmSync(cli)
  expect(await look()).toEqual({ begun: [], says: null })
  expect(fs.existsSync(cli)).toBe(true)
  // While the earlier copy was thrown away.
  fs.mkdirSync(at('kimaki.old/node_modules'), { recursive: true })
  expect(await look()).toEqual({ begun: [], says: null })
  expect(fs.existsSync(at('kimaki.old'))).toBe(false)
})

test.skipIf(!linux)('turned off after the moves: new versions nobody saw come online are looked at, and go back if they do not', async () => {
  programs(at('kimaki.old'), 'first')
  programs(own, 'second', { lock: shipped() })
  expect(await look()).toEqual({ begun: [[]], says: { machine: 'desk', state: 'waiting' } })
  expect(await updateAgent(config(), t.paths, { steadyMs: 200 })).toBe(true)
  expect(fs.existsSync(at('kimaki.old'))).toBe(false)
  expect(outdated(t.paths)).toBeNull()

  process.kill(runningPid(at('kimaki.pid'))!)
  await vi.waitFor(() => expect(runningPid(at('kimaki.pid'))).toBeNull(), { timeout: 10_000 })
  programs(at('kimaki.old'), 'first')
  programs(own, 'broken', { lock: shipped(), works: false })
  await expect(updateAgent(config(), t.paths, { waitMs: 3000, steadyMs: 200 })).rejects.toThrow(/did not come online/)
  await vi.waitFor(() => expect(said('ran').at(-1)).toMatch(/^first /), { timeout: 10_000 })
  expect(await look()).toEqual({ begun: [], says: { machine: 'desk', state: 'failed' } })

  // Turned off as it was about to go back: that is finished, and they are not tried again.
  fs.renameSync(own, at('kimaki.old'))
  programs(own, 'broken', { lock: shipped(), works: false })
  expect((await look()).begun).toEqual([[]])
  const tries = said('ran').length
  await expect(updateAgent(config(), t.paths, { waitMs: 3000, steadyMs: 200 })).rejects.toThrow(/had not come online/)
  await vi.waitFor(() => expect(said('ran').length).toBeGreaterThan(tries), { timeout: 10_000 })
  expect(said('ran').slice(tries).every((line) => line.startsWith('first '))).toBe(true)
  expect(await look()).toEqual({ begun: [], says: { machine: 'desk', state: 'failed' } })
}, 60_000)

test.skipIf(!linux)('one that waits for an agent that is never idle says since when; the owner can do it now, and try a failed one again', async () => {
  const since = Date.now() - 3 * 86_400_000
  const hub = new Noted(t.hub)
  const owner = await pairedDevice(t.hub, 'laptop')
  const { device: friend } = await memberDevice(t.hub, 'robin')
  const list = vi.spyOn(t.hub.sessions, 'list').mockReturnValue([{ machine: 'desk', state: 'waiting' }] as never)
  try {
    fs.renameSync(at('agent-update.json'), at('failed.json'))
    programs(at('kimaki.next'), 'second', { lock: shipped() })
    fs.writeFileSync(at('agent-update.json'), JSON.stringify({ version: JSON.parse(fs.readFileSync(at('failed.json'), 'utf8')).version, at: new Date(since).toISOString() }))
    hub.start()
    await hub.tick()
    expect({ begun: hub.begun, says: hub.summary() }).toEqual({ begun: [], says: { machine: 'desk', state: 'waiting', since } })
    Object.assign(t.hub, { agentUpdate: hub })
    await expect(friend.json('/client/hub/update/agent', { method: 'POST', json: {} })).rejects.toThrow(/403/)
    await owner.json('/client/hub/update/agent', { method: 'POST', json: {} })
    fs.renameSync(at('failed.json'), at('agent-update.json'))
    await owner.json('/client/hub/update/agent', { method: 'POST', json: {} })
    expect(hub.begun).toEqual([[], []])
  } finally { list.mockRestore(); hub.close() }
}, 60_000)

test.skipIf(!linux)('an agent that rests gets the new versions as soon as they are here, and nothing says that it is waited for', async () => {
  const kept = fs.readFileSync(at('agent-update.json'), 'utf8')
  const { version } = saves()
  const list = vi.spyOn(t.hub.sessions, 'list').mockReturnValue([])
  const hub = new Noted(t.hub, 3_600_000, 0)
  fs.renameSync(at('kimaki.next'), at('aside'))
  try {
    fs.rmSync(at('agent-update.json'))
    hub.start()
    await hub.tick()
    expect(hub.begun).toEqual([['--download']])
    // One that could not even begin leaves nothing: no next one until the next look.
    await new Promise((r) => setTimeout(r, 2500))
    expect(hub.begun).toEqual([['--download']])
    await hub.tick()
    fs.renameSync(at('aside'), at('kimaki.next'))
    fs.writeFileSync(at('agent-update.json'), JSON.stringify({ version, at: new Date().toISOString() }))
    expect(hub.summary()).toEqual({ machine: 'desk', state: 'waiting' })
    await expect.poll(() => hub.begun, { timeout: 5000 }).toEqual([['--download'], ['--download'], ['--when-idle']])
  } finally {
    hub.close()
    list.mockRestore()
    if (fs.existsSync(at('aside'))) fs.renameSync(at('aside'), at('kimaki.next'))
    fs.writeFileSync(at('agent-update.json'), kept)
  }
}, 60_000)

test.skipIf(!linux)('a hub that starts while the new versions are being got still puts them in', async () => {
  const kept = fs.readFileSync(at('agent-update.json'), 'utf8')
  const { version } = saves()
  const list = vi.spyOn(t.hub.sessions, 'list').mockReturnValue([])
  const hub = new Noted(t.hub, 20)
  try {
    fs.writeFileSync(at('agent-update.json'), JSON.stringify({ version, at: new Date().toISOString(), step: 'download', by: thisProcess() }))
    hub.start()
    expect(hub.summary()).toEqual({ machine: 'desk', state: 'waiting' })
    await new Promise((r) => setTimeout(r, 100))
    expect(hub.begun).toEqual([])
    // It is done.
    fs.writeFileSync(at('agent-update.json'), JSON.stringify({ version, at: new Date().toISOString() }))
    await expect.poll(() => hub.begun[0]).toEqual(['--when-idle'])
  } finally { hub.close(); list.mockRestore(); fs.writeFileSync(at('agent-update.json'), kept) }
}, 60_000)

test.skipIf(!linux)('Try again gets the new versions first where they are not here: what the agent does goes on meanwhile', async () => {
  const kept = fs.readFileSync(at('agent-update.json'), 'utf8')
  const hub = new Noted(t.hub)
  fs.renameSync(at('kimaki.next'), at('aside'))
  try {
    fs.writeFileSync(at('agent-update.json'), JSON.stringify({ version: saves().version, at: new Date().toISOString(), failed: 'download' }))
    hub.start()
    expect(hub.summary()).toEqual({ machine: 'desk', state: 'failed' })
    await hub.now()
    expect(hub.begun).toEqual([['--download']])
  } finally { hub.close(); fs.renameSync(at('aside'), at('kimaki.next')); fs.writeFileSync(at('agent-update.json'), kept) }
}, 60_000)

test.skipIf(!linux)('a Kimaki and an OpenCode of his own are left alone', async () => {
  const env = fs.readFileSync(at('desk.env'), 'utf8')
  fs.writeFileSync(path.join(own, 'package-lock.json'), '{}')
  try {
    fs.writeFileSync(at('desk.env'), env.replace(/^OPENCODE_PATH=.*\n/m, '').replace(/^# kimaki: .*$/m, '# kimaki: /usr/local/bin/kimaki'))
    expect(outdated(t.paths)).toBeNull()
  } finally { fs.writeFileSync(at('desk.env'), env) }
})

test.skipIf(!linux)('an agent that the hub set up with a plain Kimaki from npm gets the hub\'s own, and is back on that one where it does not run', async () => {
  const his = at('npm'), cli = (dir: string) => path.join(dir, 'node_modules/kimaki/dist/cli.js')
  const env = fs.readFileSync(at('desk.env'), 'utf8'), runs = () => /^# kimaki: (.*)$/m.exec(fs.readFileSync(at('desk.env'), 'utf8'))![1]
  const clear = () => { for (const name of ['agent-update.json', 'kimaki', 'kimaki.next', 'kimaki.old', 'kimaki.before']) fs.rmSync(at(name), { recursive: true, force: true }) }
  const plain = async () => {
    clear()
    programs(his, 'plain')
    versionOf(his, '1.0.0')
    process.kill(runningPid(at('kimaki.pid'))!)
    await vi.waitFor(() => expect(runningPid(at('kimaki.pid'))).toBeNull(), { timeout: 10_000 })
    fs.writeFileSync(at('desk.env'), env.replace(/^OPENCODE_PATH=.*\n/m, '').replace(/^# kimaki: .*$/m, `# kimaki: ${process.execPath} ${cli(his)}`))
    await kimakiSetup(config(), t.paths, { machine: 'desk', guilds: [], kimaki: cli(his), service: true, extraArgs: [] })
  }
  await plain()
  expect(outdated(t.paths)).toBe('desk')
  expect((await look()).begun).toEqual([['--download']])
  // What it had, as another test left it, is anew here.
  const db = new DatabaseSync(at('kimaki-data/kimaki.db'))
  db.exec("DROP TABLE IF EXISTS said; DROP TABLE IF EXISTS said_anew; DROP TABLE IF EXISTS more; CREATE TABLE said (words); INSERT INTO said VALUES ('Hello')")
  db.close()
  const had = whole(DATA[0]!)

  // One that changes its database and ends.
  programs(at('kimaki.next'), 'broken', { lock: shipped(), works: false, changes: true })
  await expect(updateAgent(config(), t.paths, { waitMs: 3000, steadyMs: 200 })).rejects.toThrow(/did not come online/)
  await vi.waitFor(() => expect(said('ran').at(-1)).toMatch(/^plain /), { timeout: 10_000 })
  expect(runs()).toBe(`${process.execPath} ${cli(his)}`)
  expect(whole(DATA[0]!)).toEqual(had)
  expect(fs.existsSync(at('kimaki.before'))).toBe(false)
  expect(saves()).toMatchObject({ failed: 'switch' })
  expect(saves()).not.toHaveProperty('from')
  expect(await look()).toEqual({ begun: [], says: { machine: 'desk', state: 'failed' } })

  // Turned off after the hub's own was named, before anybody saw it online: it goes back too, with what it had.
  await plain()
  programs(own, 'broken', { lock: shipped(), works: false })
  fs.mkdirSync(at('kimaki.before'))
  await keepData(at('kimaki.before'), [at('kimaki-data/kimaki.db')])
  fs.writeFileSync(at('desk.env'), fs.readFileSync(at('desk.env'), 'utf8').replace(cli(his), cli(own)))
  fs.writeFileSync(at('agent-update.json'), JSON.stringify({ version: 'cut', at: new Date().toISOString(), step: 'switch', from: cli(his) }))
  process.kill(runningPid(at('kimaki.pid'))!)
  expect((await look()).begun).toEqual([[]])
  await expect(updateAgent(config(), t.paths, { waitMs: 3000, steadyMs: 200 })).rejects.toThrow(/did not come online/)
  await vi.waitFor(() => expect(said('ran').at(-1)).toMatch(/^plain /), { timeout: 10_000 })
  expect(runs()).toBe(`${process.execPath} ${cli(his)}`)
  expect(whole(DATA[0]!)).toEqual(had)

  // Turned off between the two names: the plain one came up, and does not pass for the hub's own.
  await plain()
  programs(own, 'third', { lock: shipped() })
  fs.mkdirSync(at('kimaki.before'))
  await keepData(at('kimaki.before'), [at('kimaki-data/kimaki.db')])
  fs.writeFileSync(at('desk.env'), fs.readFileSync(at('desk.env'), 'utf8').replace(cli(his), cli(own)))
  fs.writeFileSync(at('agent-update.json'), JSON.stringify({ version: 'cut', at: new Date().toISOString(), step: 'switch', from: cli(his) }))
  expect(await updateAgent(config(), t.paths, { steadyMs: 200 })).toBe(true)
  expect(said('ran').at(-1)).toMatch(/^third /)

  // And one that runs: his own folder stays as it is.
  await plain()
  programs(at('kimaki.next'), 'second', { lock: shipped() })
  expect(await updateAgent(config(), t.paths, { steadyMs: 200 })).toBe(true)
  expect(said('ran').at(-1)).toMatch(/^second /)
  expect(runs()).toBe(`${process.execPath} ${cli(own)}`)
  expect(fs.existsSync(cli(his))).toBe(true)
  expect(outdated(t.paths)).toBeNull()
  expect(fs.readdirSync(t.paths.root).filter((f) => /^(kimaki\.(part|next|old|before)|agent-update)/.test(f))).toEqual([])
}, 120_000)

test.skipIf(!linux)("the admin agent runs on the hub's own Kimaki, with none on the PATH, and moves with it", async () => {
  fs.rmSync(at('agent-update.json'), { force: true })
  fs.rmSync(at('kimaki.next'), { recursive: true, force: true })
  programs(own, 'first')
  const cli = path.join(own, 'node_modules/kimaki/dist/cli.js')
  await adminSetup(config(), t.paths, { service: true })
  const first = adminPid(t.paths)
  expect(first).not.toBeNull()
  const env = fs.readFileSync(at('admin.env'), 'utf8')
  expect(env).toContain(`# kimaki: ${process.execPath} ${cli}\n`)
  expect(readEnv(at('admin.env'))['OPENCODE_PATH']).toContain(`${own}/node_modules/@opencode/`)
  // The app offers no projects on it: those are of the other one.
  const key = [...t.hub.botTokens].find(([, name]) => name === ADMIN_MACHINE)?.[0]
  expect(key).toBeDefined()
  expect(t.hub.machineProjects.available(ADMIN_MACHINE, key)).toBe(false)
  // Nor where its Kimaki offers them itself, as the one the hub brings does.
  const can = vi.spyOn(t.hub.queues, 'hasFeature').mockReturnValue(true)
  try {
    expect([t.hub.machineProjects.available(ADMIN_MACHINE, key), t.hub.machineProjects.binds(ADMIN_MACHINE)]).toEqual([false, false])
    await expect(t.hub.machineProjects.passOn(ADMIN_MACHINE, { op: 'create', name: 'Shop', slug: 'shop' })).rejects.toThrow('its own folder alone')
  } finally { can.mockRestore() }

  // Its turn holds an update as the other agent's does.
  programs(at('kimaki.next'), 'broken', { lock: shipped(), works: false })
  const list = vi.spyOn(t.hub.sessions, 'list').mockReturnValue([{ machine: ADMIN_MACHINE, state: 'busy' }] as never)
  try { expect((await look()).begun).toEqual([]) } finally { list.mockRestore() }

  // New ones that do not run: it is back on the old ones, with the database it had.
  await expect(updateAgent(config(), t.paths, { waitMs: 3000, steadyMs: 200 })).rejects.toThrow(/did not come online/)
  const back = adminPid(t.paths)
  expect(back).not.toBeNull()
  expect(back).not.toBe(first)

  expect(saves()).not.toHaveProperty('admin')

  // It asks for the update itself: a job of its own does it, or it would end with the agent it stops.
  jobs.length = 0
  expect(await updateFromInside(t.paths, { KIMAKI_DATA_DIR: at('admin-kimaki') })).toBe(true)
  expect(jobs.map((job) => job.argv)).toEqual([['kimaki', 'update']])

  // A job that ended after it had stopped both: the next one starts the admin agent too.
  fs.rmSync(at('kimaki.next'), { recursive: true, force: true })
  programs(at('kimaki.next'), 'second', { lock: shipped(), opencode: 'cli-linux-x64' })
  process.kill(back!)
  await vi.waitFor(() => expect(adminPid(t.paths)).toBeNull(), { timeout: 10_000 })
  fs.writeFileSync(at('agent-update.json'), JSON.stringify({ version: 'cut', at: new Date().toISOString(), step: 'switch', admin: { command: [process.execPath, cli], service: false } }))
  expect(await updateAgent(config(), t.paths, { steadyMs: 200 })).toBe(true)
  expect(adminPid(t.paths)).not.toBeNull()
  expect(readEnv(at('admin.env'))['OPENCODE_PATH']).toBe(path.join(own, 'node_modules/@opencode/cli-linux-x64/bin/opencode'))
  await vi.waitFor(() => {
    const db = new DatabaseSync(at('admin-kimaki/kimaki.db'), { readOnly: true })
    try { expect(db.prepare('SELECT token FROM bot_tokens').all().map((r) => r['token']).at(-1)).toBe('second') } finally { db.close() }
  }, { timeout: 10_000 })
}, 90_000)
