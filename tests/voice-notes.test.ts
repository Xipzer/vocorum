// Voice notes turned into text on the hub's own computer: what an agent asks the hub, the process beside it, and the
// owner's press up to his note being done. A stand-in turns the notes into text here, and none of this computer's
// services has a part.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { botEnv, mendedEnv } from '../src/config.ts'
import { hasRecogniser, readState, voiceNoteObstacle, voiceNotePaths, writeState } from '../src/voice-note-setup.ts'
import { VoiceNotes } from '../src/voice-notes.ts'
import { memberDevice, pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

const jobs = vi.hoisted(() => [] as string[][])
vi.mock('../src/discord/local.ts', async (real) => ({ ...(await real<object>()), detach: async (_: unknown, __: string, argv: string[]) => { jobs.push(argv) } }))
vi.mock('../src/platform.ts', async (real) => ({ ...(await real<object>()), serviceManager: async () => null }))
vi.mock('../src/voice-note-setup.ts', async (real) => {
  const own = await real<typeof import('../src/voice-note-setup.ts')>()
  return { ...own, voiceNoteObstacle: (about: object) => own.voiceNoteObstacle({ system: 'linux-x64', memory: 8 * 1024 ** 3, ...about, free: 1e11 }) }
})

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let notes: VoiceNotes
let channel: string
let presses: Array<{ messageId?: unknown; customId?: unknown }>
let login: string

beforeAll(async () => {
  t = await startTestHub()
  owner = await pairedDevice(t.hub)
  const minted = await t.hub.store.addBot('desk')
  await t.hub.reload()
  login = `${minted.clientId}:${minted.secret}`
  channel = (await t.hub.twin.prisma.channel.findFirst({ where: { type: 0 } }))!.id
  // What is said in the recording is what the stand-in does.
  const writer = path.join(t.paths.root, 'writer.mjs')
  fs.writeFileSync(writer, `
let done = 0
process.on('message', ({ id, file }) => {
  const said = Buffer.from(file).toString()
  if (said === 'die') process.kill(process.pid, 'SIGKILL')
  else if (said === 'fail') process.send({ id, error: 'It needs more memory.' })
  else if (said === 'long fail') setTimeout(() => process.send({ id, error: 'It needs more memory.' }), 600)
  else setTimeout(() => process.send({ id, text: [said, ++done, ...process.argv.slice(2), process.env.SECRET_THING ?? ''].join(' ').trim() }), said.startsWith('long') ? 600 : 0)
})
process.once('disconnect', () => process.exit(0))`)
  process.env['SECRET_THING'] = 'not for it'
  notes = t.hub.voiceNotes
  Object.assign(notes, { command: [process.execPath, writer] })
  presses = []
  t.hub.api.interaction = (async (_: unknown, body: object) => (presses.push(body), {})) as never
}, 60_000)
afterAll(async () => {
  delete process.env['SECRET_THING']
  notes.close()
  await t.cleanup()
})
const here = () => {
  const at = voiceNotePaths(t.paths)
  fs.mkdirSync(at.folder, { recursive: true })
  for (const file of [at.program, at.model, at.works]) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '') }
}
beforeEach(() => {
  fs.rmSync(voiceNotePaths(t.paths).root, { recursive: true, force: true })
  writeState(t.paths, null)
  jobs.length = presses.length = 0
})

const listen = (said: string, given = login) => fetch(`${t.origin()}/api/transcribe`, { method: 'POST', body: said, headers: { authorization: `Bearer ${given}`, 'content-type': 'audio/ogg' } })

test('an agent asks with its own login; without a program here the hub says at once what is missing', async () => {
  expect((await listen('hello', `${login}x`)).status).toBe(401)
  const answer = await listen('hello')
  expect([answer.status, await answer.text(), notes['writer']]).toEqual([422, expect.stringMatching(/^No AI plan can listen/), null])
  here()
  expect(await (await listen('hello')).json()).toEqual({ text: 'hello 1 voice-notes write' })
})

test('a Kimaki that asks whether it was ever installed does not hear that it was not', async () => {
  expect((await fetch(`${t.origin()}/api/onboarding/status?client_id=a&secret=b`)).status).toBe(503)
})

test('one note that cannot be pressed does not take the others with it', async () => {
  const [one, two] = [await failedNote(null), await failedNote(null)]
  here()
  const press = t.hub.api.interaction
  t.hub.api.interaction = (async (_: unknown, body: { messageId: string }) => { if (body.messageId === one.message) throw new Error('not there'); presses.push(body); return {} }) as never
  writeState(t.paths, { id: 'a', at: new Date().toISOString(), done: true, notes: [one, two] })
  await notes.tick()
  t.hub.api.interaction = press
  expect(presses.map((p) => p.messageId)).toEqual([two.message])
})

test('ended hard under a note: the hub goes on, says why, and the next note starts it anew', async () => {
  here()
  const ended = await listen('die')
  expect([ended.status, await ended.text()]).toEqual([422, expect.stringContaining('memory ran out')])
  expect(await (await listen('fail')).text()).toBe('It needs more memory.')
  expect((await listen('again')).status).toBe(200)
})

// As Kimaki puts the answer under the note.
const answered = async (text: string) => t.hub.twin.prisma.message.create({ data: { id: String(BigInt(Date.now()) << 22n | BigInt(Math.floor(Math.random() * 4e6))), channelId: channel, authorId: (await t.hub.store.botUsers()).get('desk')?.userId ?? t.hub.options.config.botUserId, content: `-# ✗ Transcription API returned 422: ${text}`, components: '[{"type":1,"components":[{"type":2,"custom_id":"voice_retry:78","label":"Retry"}]}]' } })

test('a long note is asked for again by the hub as soon as its text is there, and one that failed after all says why at once', async () => {
  here()
  Object.assign(notes, { answerMs: 200 })
  const before = await answered('This is a long note. Its text comes here by itself in a few minutes.')
  await new Promise((resolve) => setTimeout(resolve, 20))
  for (const said of ['long talk', 'long fail']) {
    presses.length = 0
    const row = await answered(await (await listen(said)).text())
    await expect.poll(() => presses, { timeout: 5000 }).toEqual([{ type: 'button', channelId: channel, messageId: row.id, customId: 'voice_retry:78' }])
    const again = await listen(said)
    expect([again.status, await again.text()]).toEqual(said === 'long talk' ? [200, expect.stringContaining('long talk')] : [422, 'It needs more memory.'])
    await t.hub.twin.prisma.message.delete({ where: { id: row.id } })
  }
  await t.hub.twin.prisma.message.delete({ where: { id: before.id } })
  Object.assign(notes, { answerMs: 90_000 })
})

test('a hub that stopped while it wrote a long note asks for it again when it starts, and leaves old ones alone', async () => {
  here()
  const words = 'This is a long note. Its text comes here by itself in a few minutes.'
  const row = await answered(words), old = await answered(words)
  await t.hub.twin.prisma.message.update({ where: { id: old.id }, data: { timestamp: new Date(Date.now() - 2 * 3600_000) } })
  presses.length = 0
  notes.start()
  await expect.poll(() => presses, { timeout: 5000 }).toEqual([{ type: 'button', channelId: channel, messageId: row.id, customId: 'voice_retry:78' }])
  await t.hub.twin.prisma.message.deleteMany({ where: { id: { in: [row.id, old.id] } } })
})

test('a long note says so in time, and its Retry gets the words that came meanwhile, not a second go', async () => {
  here()
  Object.assign(notes, { answerMs: 200 })
  const early = await listen('long')
  expect([early.status, await early.text()]).toEqual([422, expect.stringContaining('Its text comes here by itself')])
  Object.assign(notes, { answerMs: 90_000 })
  const { text } = await (await listen('long')).json() as { text: string }
  expect(await (await listen('long')).json()).toEqual({ text })
})

test('an agent is set up to ask the hub, and one from before is changed to', () => {
  const env = botEnv({ ...t.hub.options.config, port: 47100 }, { clientId: 'a', secret: 'b' }, { local: true })
  expect(env).toContain('KIMAKI_WEBSITE_URL=http://127.0.0.1:47100')
  expect(botEnv({ ...t.hub.options.config, publicUrl: 'https://hub.example' }, { clientId: 'a', secret: 'b' }, { local: false })).toContain('KIMAKI_WEBSITE_URL=https://hub.example')
  expect(mendedEnv('A=1\nKIMAKI_WEBSITE_URL=http://127.0.0.1:9\nB=2', 47100)).toBe('A=1\nKIMAKI_WEBSITE_URL=http://127.0.0.1:47100\nB=2')
})

test('a computer it cannot run on says why', () => {
  expect(voiceNoteObstacle({ memory: 2 * 1024 ** 3 })).toContain('4 GB of memory')
  expect(voiceNoteObstacle({ system: 'sunos-x64' })).toContain('does not run on this kind')
})

const failedNote = async (authorId: string | null) => {
  const row = await t.hub.twin.prisma.message.create({ data: { id: String(BigInt(Date.now()) << 22n | BigInt(Math.floor(Math.random() * 4e6))), channelId: channel, authorId: authorId ?? t.hub.options.config.botUserId, content: '✗ Voice transcription needs ChatGPT', components: '[{"type":1,"components":[{"type":2,"custom_id":"voice_retry:77","label":"Retry"}]}]' } })
  return { channel, message: row.id }
}
const ask = (body: object) => owner.json('/client/voice-notes/setup', { method: 'PUT', json: body }) as Promise<{ state: string; asked?: boolean }>

test('pressed under two notes: fetched once, then each is pressed once; Remove takes it away', async () => {
  const [one, two] = [await failedNote(null), await failedNote(null)]
  expect(await ask({ on: true, ...one })).toMatchObject({ state: 'loading', asked: true })
  await ask({ on: true, ...two })
  const { id } = readState(t.paths)!
  expect(jobs).toEqual([['voice-notes', 'setup', '--for-app', id]])
  await notes.tick()
  expect(presses).toEqual([])
  // As its job ends.
  here()
  writeState(t.paths, { ...readState(t.paths)!, done: true })
  await Promise.all([notes.tick(), notes.tick()])
  await notes.tick()
  expect(presses.map((p) => [p.messageId, p.customId])).toEqual([[one.message, 'voice_retry:77'], [two.message, 'voice_retry:77']])
  expect([readState(t.paths), (await ask({ on: true })).state]).toEqual([null, 'on'])
  expect((await ask({ on: false })).state).toBe('none')
  expect([hasRecogniser(t.paths), (await listen('hello')).status]).toEqual([false, 422])
})

test('a message that is no such note and another person are refused, and a job that broke off can be pressed again', async () => {
  await expect(ask({ on: true, ...(await failedNote('123456789012345678')) })).rejects.toThrow('-> 409')
  const { device } = await memberDevice(t.hub, 'sam')
  expect((await device.fetch('/client/voice-notes/setup')).status).toBe(403)
  writeState(t.paths, { id: 'a', at: new Date(0).toISOString(), pid: 2 ** 22 + 1, started: null })
  expect(notes.state().state).toBe('failed')
  await ask({ on: true })
  expect(readState(t.paths)!.id).not.toBe('a')
  expect(jobs.length).toBe(1)
})
