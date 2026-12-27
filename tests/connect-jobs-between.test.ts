// A friend's agent works here, and something comes between: an answer that is lost, a share taken back, a slow room (connect-jobs.ts).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { FriendJobs, Job } from '../src/connect-jobs.ts'
import { LIMITS } from '../src/connect-jobs.ts'
import { HttpError } from '../src/http-error.ts'
import { connected, type Side } from './connect-kit.ts'
import { roomsFolder } from '../src/room/room.ts'
import { waitFor } from './helpers.ts'
import { roadFolders } from './road-kit.ts'
import { fakeRelay } from './pass-kit.ts'

const folders = roadFolders(), root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-jobs-'))), shop = path.join(root, 'shop')
let sam: Side, robin: Side, relay: Awaited<ReturnType<typeof fakeRelay>>
const jobs = (s: Side): FriendJobs => s.hub.friends.jobs
const hand = (what: string, method = 'POST', json: object = {}) => sam.device.json(`/client/friends/${sam.friend().id}/work/${what}`, method === 'GET' ? {} : { method, json })
const work = async () => (await sam.device.json('/client/friends')).friends[0].work
const ask = async (question = false) => { const share = (await jobs(robin).folders(robin.friend())).folders.find((x) => x.name === 'shop'); return jobs(robin).begin(robin.friend(), share!, 'Run the tests', null, question) }
const last = async () => (await work()).jobs[0]
const run = (j: Job, c: string) => jobs(robin).command(robin.friend(), j.id, c)
const cart = path.join(shop, 'src/cart.ts')
beforeAll(async () => {
  relay = await fakeRelay()
  ;({ sam, robin } = await connected(relay.url, folders.dir))
  for (const s of [sam, robin]) s.hub.options.config.connect!.rooms = true
  fs.mkdirSync(path.join(shop, 'src'), { recursive: true })
  await robin.device.json(`/client/friends/${robin.friend().id}/work/level`, { method: 'POST', json: { level: 'normal' } })
}, 90_000)
afterAll(async () => { const keeps = [sam, robin].map((s) => roomsFolder(s.hub.options.paths.root)); await Promise.all([sam.t.cleanup(), robin.t.cleanup()]); await relay.stop(); folders.clean(); fs.rmSync(root, { recursive: true, force: true }); for (const k of keeps) fs.rmSync(k, { recursive: true, force: true }) })
const fresh = async (level: string) => { fs.writeFileSync(cart, 'one\n'); await hand('level', 'POST', { level }); if (!(await work()).folders.length) await hand('folders', 'POST', { folder: shop }) }

test('the answer to a take is lost on Trusted: the way back stays', { timeout: 60_000 }, async () => {
  await fresh('trusted'); const j = await ask(), rooms = jobs(sam).rooms, was = rooms.ask.bind(rooms)
  await run(j, 'echo two > src/cart.ts')
  rooms.ask = async (m, op, q) => { const r = await was(m, op, q); if (op === 'take') { rooms.ask = was; throw new HttpError(504, 'away') } return r }
  await jobs(robin).finish(robin.friend(), j.id)
  await waitFor(() => fs.readFileSync(cart, 'utf8') === 'two\n')
  await new Promise((r) => setTimeout(r, 500)); await jobs(sam)['settleAll']()
  expect((await last()).back).toBe(true)
  expect((await hand(`jobs/${j.id}/back`)).left).toEqual([])
  expect(fs.readFileSync(cart, 'utf8')).toBe('one\n')
})

test('the folder is shared no more: what was taken can still be put back', { timeout: 60_000 }, async () => {
  await fresh('trusted'); const j = await ask()
  await run(j, 'echo two > src/cart.ts'); await jobs(robin).finish(robin.friend(), j.id)
  await waitFor(async () => (await last()).back)
  await hand(`folders/${(await work()).folders[0].id}`, 'DELETE')
  expect((await last()).back).toBe(true)
  expect((await hand(`jobs/${j.id}/back`)).left).toEqual([])
})

test('a question that ended while its room was made stays ended', { timeout: 60_000 }, async () => {
  await fresh('normal'); const j = await ask(true), rooms = jobs(sam).rooms, was = rooms.ask.bind(rooms), helper = jobs(sam).helper
  helper.where = () => 'desk'
  let go!: () => void; const held = new Promise<void>((r) => { go = r })
  rooms.ask = async (m, op, q) => { if (op === 'open') { await held; throw new HttpError(409, 'no room') } return was(m, op, q) }
  const yes = hand(`jobs/${j.id}/yes`).catch(() => {})
  await waitFor(() => jobs(sam)['going'].has(j.id))
  await hand(`jobs/${j.id}/stop`); go(); await yes; rooms.ask = was
  expect((await last()).state).toBe('ended')
  await hand(`jobs/${j.id}/no`)
})

test('a draft that came after its hour is over by itself too', { timeout: 60_000 }, async () => {
  await fresh('normal'); const was = LIMITS.question; LIMITS.question = 1_500
  const helper = jobs(sam).helper; helper.where = () => 'desk'; helper.ask = async () => { await new Promise((r) => setTimeout(r, 2_500)); return { text: 'Two' } }
  const j = await ask(true); await hand(`jobs/${j.id}/yes`)
  await waitFor(async () => (await last()).state === 'draft', { timeout: 10_000 })
  LIMITS.question = was
  expect(jobs(sam)['timers'].has(j.id)).toBe(true)
  await hand(`jobs/${j.id}/no`)
})

test('Trusted, and a large folder: the agent hears asked at once, not when the room stands', { timeout: 60_000 }, async () => {
  await fresh('trusted'); const rooms = jobs(sam).rooms, was = rooms.ask.bind(rooms)
  rooms.ask = async (m, op, q) => { if (op === 'open') await new Promise((r) => setTimeout(r, 5_000)); return was(m, op, q) }
  const wait = LIMITS.wait; LIMITS.wait = 500
  const t = Date.now(), j = await ask(); rooms.ask = was; LIMITS.wait = wait
  await jobs(robin).finish(robin.friend(), j.id).catch(() => {})
  expect(Date.now() - t).toBeLessThan(4_000)
})

test('the program of the rooms began anew: the job ends, and what was changed is there to take', { timeout: 60_000 }, async () => {
  await fresh('normal')
  const j = await ask()
  await waitFor(async () => (await last()).state === 'asked')
  await hand(`jobs/${j.id}/yes`)
  await waitFor(async () => (await jobs(robin).look(robin.friend(), j.id)).state === 'open')
  expect((await run(j, 'echo two > src/cart.ts')).code).toBe(0)
  const { child } = jobs(sam).rooms['here']!, gone = new Promise((r) => child.once('exit', r))
  child.kill('SIGKILL'); await gone
  await run(j, 'ls').then((a) => expect(a).toMatchObject({ ended: 'stopped' }), (e) => expect(e.message).toContain('restarted'))
  await waitFor(async () => (await last()).state === 'ended')
  expect(await last()).toMatchObject({ why: 'Its computer’s Vocorum was restarted' })
  await expect(run(j, 'ls')).rejects.toThrow('This job is over')
  expect((await hand(`jobs/${j.id}/changes`, 'GET')).changes).toMatchObject([{ file: 'src/cart.ts', how: 'changed' }])
  await hand(`jobs/${j.id}/take`, 'POST', { files: ['src/cart.ts'], all: true })
  expect(fs.readFileSync(cart, 'utf8')).toBe('two\n')
})
