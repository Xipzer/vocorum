// "Everything it can do" (src/extras.ts): what somebody has already counts, what he turned off himself is not raised
// again, one press begins all of it, and a download that broke off goes on by itself (src/goes-on.ts).

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { loadConfig } from '../src/config.ts'
import { cancelConnect, connecting, connectStands, startConnect } from '../src/connect-machine.ts'
import { extras, talkExtra, turnOn, updatesExtra, usageExtra, voiceExtra, type Extra } from '../src/extras.ts'
import { ffmpegStands, soundNow, type Sound } from '../src/ffmpeg.ts'
import { GoesOn, keptOn, whyWaits, worthIt, type Waits } from '../src/goes-on.ts'
import { thisProcess } from '../src/folder-owner.ts'
import type { PlanAccount } from '../src/plan-usage.ts'
import { talkRemove } from '../src/talk-setup.ts'
import { chooseTalk, talkChoice, talkGoesOn, talkStands, type TalkSetupState } from '../src/talk-choice.ts'
import { choose as chooseBackup } from '../src/night-copy.ts'
import { notWanted, wants } from '../src/not-wanted.ts'
import { voiceNotePaths, writeState } from '../src/voice-note-setup.ts'
import type { VoiceNotesHere } from '../src/voice-notes.ts'
import { memberDevice, pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

const jobs = vi.hoisted(() => [] as string[][])
vi.mock('../src/discord/local.ts', async (real) => ({ ...(await real<object>()), detach: async (_: unknown, __: string, argv: string[]) => { jobs.push(argv) } }))
vi.mock('../src/platform.ts', async (real) => ({ ...(await real<object>()), serviceManager: async () => null }))
vi.mock('../src/talk-setup.ts', async (real) => ({ ...(await real<object>()), talkObstacles: () => [] }))
vi.mock('../src/voice-note-setup.ts', async (real) => ({ ...(await real<object>()), voiceNoteObstacle: () => null }))

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
beforeAll(async () => {
  t = await startTestHub()
  owner = await pairedDevice(t.hub)
}, 60_000)
afterAll(async () => { await t.cleanup() })
beforeEach(() => { jobs.length = 0 })

const row = (rows: Extra[], id: string) => rows.find((r) => r.id === id)
const plan = (provider: string, more: Partial<PlanAccount> = {}) => ({ provider, kind: 'plan', status: 'ok', ...more }) as PlanAccount
const net = () => Object.assign(new Error('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND example.com'), { code: 'ENOTFOUND' }) })

test('what somebody has already does its part, and is no download', () => {
  const sound: Sound = { there: true, bytes: 0, now: null }, without: Sound = { there: false, bytes: 59e6, now: null }
  const none = { state: 'none', off: null, download_gb: 0.8 } as VoiceNotesHere
  expect(voiceExtra(none, [], {}, sound)).toMatchObject({ state: 'off', gb: 0.8 })
  expect(voiceExtra(none, [plan('ChatGPT')], {}, sound)).toMatchObject({ state: 'on', line: expect.stringContaining('ChatGPT') })
  // Signed out, or a key that listens to nobody: no.
  expect(voiceExtra(none, [plan('ChatGPT', { status: 'login' }), plan('Claude')], {}, sound)).toMatchObject({ state: 'off' })
  expect(voiceExtra(none, [], { KIMAKI_WHISPER_URL: 'http://localhost:9' }, sound)).toMatchObject({ state: 'on', line: expect.stringContaining('own speech server') })
  expect(voiceExtra(none, [], { GEMINI_API_KEY: 'made up' }, sound)).toMatchObject({ state: 'on', line: expect.stringContaining('Gemini') })
  // Its agent was set up by hand: how that one listens is not known here.
  expect(voiceExtra(none, [], null, sound)).toBeNull()
  expect(voiceExtra({ ...none, off: 'This computer cannot.' }, [], {}, sound)).toBeNull()
  expect(voiceExtra({ ...none, off: 'It needs 1.2 GB, and 0.4 GB are free.' }, [], {}, sound)).toMatchObject({ state: 'waiting' })
  // What reads the phones' recordings is missing: it comes with the rest, or alone.
  expect(voiceExtra(none, [], {}, without)).toMatchObject({ state: 'off', gb: 0.859 })
  expect(voiceExtra(none, [plan('ChatGPT')], {}, without)).toMatchObject({ state: 'off', gb: 0.059, sound: true })
  expect(voiceExtra(none, [], null, without)).toMatchObject({ state: 'off', sound: true })
  expect(voiceExtra(none, [plan('ChatGPT')], {}, { ...without, now: { percent: 30 } })).toMatchObject({ state: 'loading', percent: 30 })
  expect(voiceExtra(none, [plan('ChatGPT')], {}, { ...without, now: { percent: 30, failed: 'fetch failed', waits: 'net' } })).toMatchObject({ state: 'waiting' })
  // There is none for this system: nothing to press.
  expect(voiceExtra(none, [plan('ChatGPT')], {}, { ...without, bytes: null })).toMatchObject({ state: 'on' })
  expect(usageExtra([plan('Claude'), plan('ChatGPT'), plan('ChatGPT')])).toMatchObject({ state: 'on', line: 'What is left of Claude and ChatGPT' })
  expect(usageExtra([])).toMatchObject({ state: 'off' })
  expect([updatesExtra('off'), updatesExtra('notify')?.state, updatesExtra('auto')?.state]).toEqual([null, 'off', 'on'])
})

test('Talk: the strength that suits this computer, and no row where neither runs or his own does', () => {
  const best = { id: 'best' as const, recommended: true, off: null, download_gb: 3.7, memory_gb: 3 }, light = { id: 'light' as const, recommended: false, off: null, download_gb: 1.1, memory_gb: 2.5 }
  const now = (more: Partial<TalkSetupState>): TalkSetupState => ({ state: 'none', strength: null, options: [best, light], ...more })
  expect(talkExtra(now({}))).toMatchObject({ state: 'off', gb: 3.7 })
  expect(talkExtra(now({ options: [{ ...best, recommended: false, off: 'No card.' }, { ...light, recommended: true }] }))).toMatchObject({ gb: 1.1 })
  expect(talkExtra(now({ options: [{ ...best, off: 'No.' }, { ...light, off: 'Talk needs a processor from about 2013 or later (with AVX2) to listen in time.' }] }))).toEqual({ id: 'talk', state: 'waiting', never: true, line: 'Not on this computer: its processor is too old. A newer one can.' })
  expect(talkExtra(now({ options: [{ ...best, off: 'No.' }, { ...light, off: 'Talk needs 4 GB, and 1.2 GB are free.' }] }))).toMatchObject({ state: 'waiting', line: expect.stringContaining('1.2 GB are free') })
  expect(talkExtra(now({ state: 'on', by_hand: true }))).toBeNull()
  expect(talkExtra(now({ state: 'failed', why: 'fetch failed', waits: 'net', percent: 12 }))).toEqual({ id: 'talk', state: 'waiting', line: 'Waits for the internet, then goes on', percent: 12 })
})

test('one press begins all of it; what he turns off himself is not raised again', async () => {
  expect((await owner.json('/client/state')).features).toContain('extras')
  // A test's hub makes none; here it is one of the rows.
  chooseBackup(t.paths, 'here')
  const before = await owner.json('/client/setup/extras') as Extra[]
  expect(before.map((r) => [r.id, r.state])).toEqual([['talk', 'off'], ['voice-notes', 'off'], ['usage', 'off'], ['backup', 'on'], ['updates', 'off']])
  const { device: member } = await memberDevice(t.hub, 'member')
  expect((await member.fetch('/client/setup/extras')).status).toBe(403)
  expect((await owner.fetch('/client/setup/extras', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(400)

  const after = await owner.json('/client/setup/extras', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['talk', 'voice-notes', 'updates', 'usage'] }) }) as Extra[]
  expect(after.map((r) => [r.id, r.state])).toEqual([['talk', 'loading'], ['voice-notes', 'loading'], ['usage', 'off'], ['backup', 'on'], ['updates', 'on']])
  expect(jobs.map((argv) => argv[0]).sort()).toEqual(['talk', 'voice-notes'])
  expect(loadConfig(t.paths)!.updates).toBe('auto')
  // Pressed twice, begun once.
  await turnOn(t.hub, ['talk', 'voice-notes', 'updates'])
  expect(jobs).toHaveLength(2)

  const put = (route: string, body: object) => owner.json(route, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  await put('/client/talk/setup', { strength: 'none' })
  await put('/client/voice-notes/setup', { on: false })
  await put('/client/hub/update', { mode: 'notify' })
  // A download taken back is offered as before; what was on and is turned off is not.
  expect((await extras(t.hub)).map((r) => [r.id, r.state])).toEqual([['talk', 'off'], ['voice-notes', 'off'], ['usage', 'off'], ['backup', 'on']])
  const at = voiceNotePaths(t.paths)
  for (const file of [at.program, at.model, at.works]) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '') }
  await put('/client/voice-notes/setup', { on: false })
  wants(t.paths, 'talk', false)
  expect((await extras(t.hub)).map((r) => r.id)).toEqual(['usage', 'backup'])
  expect(await owner.json('/client/talk/setup')).toMatchObject({ state: 'none', unwanted: true })
  // Turned on where it always was, it counts again.
  await put('/client/hub/update', { mode: 'auto' })
  expect(row(await extras(t.hub), 'updates')).toMatchObject({ state: 'on' })
  await put('/client/voice-notes/setup', { on: true })
  expect(row(await extras(t.hub), 'voice-notes')).toMatchObject({ state: 'loading' })
  expect(loadConfig(t.paths)!.notWanted).toEqual(['talk'])
}, 60_000)

test('only what can pass by itself is worth another try', () => {
  const full = Object.assign(new Error('write'), { code: 'ENOSPC' })
  expect([whyWaits(net()), whyWaits(new Error('Run it again.', { cause: full })), whyWaits(new Error('https://example.com answered 503')), whyWaits(new Error('https://example.com answered 404')), whyWaits(new Error('Another file than the one named'))])
    .toEqual(['net', 'room', 'net', null, null])
})

test('a download that broke off goes on: at once after a cut, then less and less often', async () => {
  let why: Waits | 'cut' | false = 'cut', goes = 0
  const on = new GoesOn([{ name: 'broken', look: () => { throw new Error('unreadable') }, go: async () => {} }, { name: 'one', look: () => why, go: async () => { goes++ } }])
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const minute = 60_000, at = async (minutes: number) => { await on.tick(minutes * minute); return goes }
  expect([await at(0), await at(0.5), await at(1.1), await at(2), await at(3.2), await at(8), await at(8.3)]).toEqual([1, 1, 2, 2, 3, 3, 4])
  why = false
  expect(await at(100)).toBe(4)
  log.mockRestore()
})

test('which ones stand still: cut off by the computer, or waiting; never one that failed for good, is given up or runs', async () => {
  const talk = path.join(t.paths.root, 'talk-setup.json'), connect = path.join(t.paths.root, 'connect.json')
  const gone = { pid: 2 ** 22 + 1, started: null }, now = new Date().toISOString(), long = new Date(Date.now() - 30 * 86_400_000).toISOString()
  const said = (more: object) => {
    fs.writeFileSync(talk, JSON.stringify({ id: 'x', strength: 'light', at: now, ...gone, percent: 40, ...more }))
    writeState(t.paths, { id: 'x', at: now, ...gone, percent: 40, ...more })
    fs.writeFileSync(connect, JSON.stringify({ app: true, machine: 'desk', stage: 'install', at: now, ...gone, ...more, ...('failed' in more && { stage: 'failed', failed: 'install' }) }))
    return [connectStands(t.paths), talkStands(t.paths), t.hub.voiceNotes.stands()]
  }
  expect(said({})).toEqual(['cut', 'cut', 'cut'])
  expect(said({ failed: 'fetch failed', waits: 'net' })).toEqual(['net', 'net', 'net'])
  expect(said({ failed: 'Another file.' })).toEqual([false, false, false])
  expect(said({ at: long })).toEqual([false, false, false])
  // Cut after the download, it is gone on with too; what failed there has its button.
  fs.writeFileSync(connect, JSON.stringify({ app: true, machine: 'desk', stage: 'start', at: now, ...gone }))
  expect(connectStands(t.paths)).toBe('cut')
  fs.writeFileSync(connect, JSON.stringify({ app: true, machine: 'desk', stage: 'failed', failed: 'start', at: now, ...gone }))
  expect(connectStands(t.paths)).toBe(false)
  // It goes on from where it was, in the strength he chose, and taken back it stays away.
  said({ failed: 'fetch failed', waits: 'net' })
  expect(await chooseTalk(t.paths, t.hub.store, 'light')).toMatchObject({ state: 'loading', percent: 40 })
  expect((await chooseTalk(t.paths, t.hub.store, 'none')).state).toBe('none')
  expect(talkStands(t.paths)).toBe(false)
  expect((await talkChoice(t.paths, t.hub.store)).state).toBe('none')
  fs.rmSync(connect)
  writeState(t.paths, null)
})

test('turned off in the moment it goes on, it stays off', async () => {
  fs.writeFileSync(path.join(t.paths.root, 'talk-setup.json'), JSON.stringify({ id: 'x', strength: 'light', at: new Date().toISOString(), pid: 2 ** 22 + 1, started: null, percent: 40, failed: 'fetch failed', waits: 'net' }))
  const off = chooseTalk(t.paths, t.hub.store, 'none')
  await new GoesOn([{ name: 'talk', look: () => talkStands(t.paths), go: () => talkGoesOn(t.paths, t.hub.store) }]).tick()
  await off
  expect((await talkChoice(t.paths, t.hub.store)).state).toBe('none')
})

test('a computer that slept: the job is old by its last word, and still there', async () => {
  const slept = { at: new Date(Date.now() - 60 * 60_000).toISOString(), ...thisProcess() }
  const talk = path.join(t.paths.root, 'talk-setup.json'), connect = path.join(t.paths.root, 'connect.json')
  fs.writeFileSync(talk, JSON.stringify({ id: 'x', strength: 'light', percent: 40, ...slept }))
  fs.writeFileSync(connect, JSON.stringify({ app: true, machine: 'desk', stage: 'install', ...slept }))
  const said = [talkStands(t.paths), connectStands(t.paths)]
  expect(said).toEqual([false, false])
  // Nor does the page offer to begin it a second time beside it.
  expect(await talkChoice(t.paths, t.hub.store)).toMatchObject({ state: 'loading', percent: 40 })
  expect(connecting(t.paths)).toBe(true)
  // ffmpeg alone, which waits: its Cancel leaves what writes the notes out, that of voice notes takes both away.
  const { model, works, root } = voiceNotePaths(t.paths)
  for (const file of [model, works]) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '') }
  const cancel = (more: object) => owner.json('/client/voice-notes/setup', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on: false, ...more }) })
  const alone = path.join(t.paths.root, 'ffmpeg.json')
  const wait = (more: object = {}) => fs.writeFileSync(alone, JSON.stringify({ at: slept.at, percent: 10, failed: 'fetch failed', waits: 'net', pid: 2 ** 22 + 1, started: null, ...more }))
  wait()
  expect(ffmpegStands(t.paths)).toBe('net')
  expect(await cancel({ sound: true })).toMatchObject({ state: 'on' })
  expect([fs.existsSync(alone), fs.existsSync(model), notWanted(t.paths).has('voice-notes')]).toEqual([false, true, false])
  wait()
  await cancel({})
  expect([fs.existsSync(alone), fs.existsSync(root)]).toEqual([false, false])
  wants(t.paths, 'voice-notes', true)
  // After a week it does not go on: nothing says that it does.
  const long = { first: new Date(Date.now() - 8 * 86_400_000).toISOString() }
  wait(long)
  expect((await soundNow(t.paths)).now).toEqual({ percent: 10, failed: 'The internet was gone.' })
  fs.rmSync(alone)
  fs.writeFileSync(talk, JSON.stringify({ id: 'x', strength: 'light', at: slept.at, failed: 'fetch failed', waits: 'net', ...long }))
  expect(talkExtra(await talkChoice(t.paths, t.hub.store))).toMatchObject({ state: 'failed', line: 'The internet was gone.' })
  for (const file of [talk, connect]) fs.rmSync(file)
})

test('taken back while it waits, and one that was not begun in the app, stay away', async () => {
  const talk = path.join(t.paths.root, 'talk-setup.json'), connect = path.join(t.paths.root, 'connect.json')
  const waits = { at: new Date().toISOString(), stage: 'failed', failed: 'install', waits: 'net', pid: 2 ** 22 + 1, machine: 'desk' }
  // Ctrl-C in a Terminal, or a move from Discord that was put back.
  fs.writeFileSync(connect, JSON.stringify(waits))
  expect(connectStands(t.paths)).toBe(false)
  fs.writeFileSync(connect, JSON.stringify({ ...waits, app: true }))
  expect(connectStands(t.paths)).toBe('net')
  expect(await cancelConnect(t.paths)).toBe(true)
  expect(fs.existsSync(connect)).toBe(false)
  // The hub was about to: it looks once more.
  await startConnect(t.paths, '/nowhere', { again: true })
  expect(jobs).toEqual([])
  fs.writeFileSync(talk, JSON.stringify({ id: 'x', strength: 'light', at: waits.at, failed: 'fetch failed', waits: 'net' }))
  await talkRemove(null, t.paths)
  expect(fs.existsSync(talk)).toBe(false)
  // A download taken back is offered as before.
  expect((await chooseTalk(t.paths, t.hub.store, 'light')).state).toBe('loading')
  await owner.json('/client/talk/setup', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ strength: 'none' }) })
  expect(await talkChoice(t.paths, t.hub.store)).toMatchObject({ state: 'none' })
})

test('it ends: after a week in all, and after five cuts that brought nothing more', async () => {
  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()
  const at = day(8)
  let last = { at, ...keptOn({ at, failed: 'x' }, 10) }
  expect(last).toMatchObject({ first: last.at, cuts: 0, had: 10 })
  last = { ...last, at: day(0) }
  expect(worthIt(last)).toBe(false)
  let cut: Parameters<typeof keptOn>[0] = { at: day(0) }
  for (let i = 0; i < 4; i++) cut = { at: day(0), ...keptOn(cut, 10) }
  expect([cut.cuts, worthIt(cut)]).toEqual([4, true])
  // It got further: counted anew.
  expect(keptOn(cut, 11).cuts).toBe(1)
  cut = { at: day(0), ...keptOn(cut, 10) }
  expect(worthIt(cut)).toBe(false)
  // Waiting for the internet brings nothing down.
  expect(keptOn({ ...cut, cuts: 2, failed: 'fetch failed' }, 10).cuts).toBe(2)
  // The file has it from one try to the next.
  const talk = path.join(t.paths.root, 'talk-setup.json')
  fs.writeFileSync(talk, JSON.stringify({ id: 'x', strength: 'light', at: day(0), pid: 2 ** 22 + 1, started: null, percent: 40, first: day(2), cuts: 1, had: 40 }))
  await talkGoesOn(t.paths, t.hub.store)
  expect(JSON.parse(fs.readFileSync(talk, 'utf8'))).toMatchObject({ first: expect.stringContaining(day(2).slice(0, 10)), cuts: 2, had: 40 })
  await chooseTalk(t.paths, t.hub.store, 'none')
})
