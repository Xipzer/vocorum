// A computer's clock can be behind for a while: a restart before it has fetched the time, a sleep, another system on the
// same machine. Or it was ahead once. What is written then still comes after what is there, and the owner is told.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { compareSnowflakes, idsAfter, generateSnowflake, notBefore, timeOf } from 'discord-digital-twin/src/snowflake'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { caFiles, ensureCa, ensureServerCert } from '../src/ca.ts'
import { snowflakeAt } from '../src/discord/rest.ts'
import { clockBehind } from '../src/doctor.ts'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

const HOUR = 3600_000, DAY = 24 * HOUR
let t: Awaited<ReturnType<typeof startTestHub>>, phone: TestDevice, general: string
beforeAll(async () => {
  t = await startTestHub()
  phone = await pairedDevice(t.hub)
  general = (await t.hub.twin.prisma.channel.findFirstOrThrow({ where: { name: 'general', type: 0 } })).id
})
afterEach(() => void vi.restoreAllMocks())
afterAll(() => t.cleanup())
const real = Date.now.bind(Date), clock = (by: number) => vi.spyOn(Date, 'now').mockImplementation(() => real() + by)
const say = async (content: string) => (await phone.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content } })) as { id: string; timestamp: string }
const read = async () => ((await phone.json(`/client/channels/${general}/messages?limit=50`)) as { messages: { content: string }[] }).messages.map((m) => m.content)

test('with the clock three hours behind, what he writes stands under what is there, and is new', async () => {
  const before = await say('before')
  clock(-3 * HOUR)
  expect(await clockBehind(t.paths)).not.toBeNull()
  const after = await say('after')
  expect(compareSnowflakes(after.id, before.id)).toBe(1)
  expect(Date.parse(after.timestamp)).toBeGreaterThanOrEqual(Date.parse(before.timestamp))
  const list = await read()
  expect(list.slice(-2)).toEqual(['before', 'after'])
  vi.restoreAllMocks()
  expect(await clockBehind(t.paths)).toBeNull()
})

test('a clock behind the version that runs is behind however far, as with an empty battery', () => {
  const now = real(), id = snowflakeAt(now)
  idsAfter(id)
  notBefore(now - HOUR)
  clock(-400 * DAY)
  try { expect(timeOf(generateSnowflake()).getTime()).toBeGreaterThanOrEqual(now - 1) } finally { idsAfter(null); notBefore(0) }
})

test('after a clock that was a year ahead ids go on from there, and the time shown is today', () => {
  const ahead = snowflakeAt(real() + 400 * DAY)
  idsAfter(ahead)
  try {
    const id = generateSnowflake()
    expect(compareSnowflakes(id, ahead)).toBe(1)
    expect(Math.abs(timeOf(id).getTime() - real())).toBeLessThan(1000)
    // More than one millisecond has numbers for.
    let last = id
    for (let i = 0; i < 10_000; i++) { const next = generateSnowflake(); if (compareSnowflakes(next, last) !== 1) throw new Error(`${next} after ${last}`); last = next }
  } finally { idsAfter(null) }
})

test('a certificate from a clock that was ahead is made anew, and a clock from before the CA costs nobody a good one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-clock-')), files = caFiles(dir), names = ['desk.example.ts.net']
  const cert = () => new crypto.X509Certificate(fs.readFileSync(files.cert)), at = (ms: number) => vi.spyOn(Date, 'now').mockImplementation(() => ms)
  try {
    await ensureCa(files, { names, ips: [] })
    // Certificates count in whole seconds.
    await new Promise((resolve) => setTimeout(resolve, 2100))
    expect(await ensureServerCert(files, { names, ips: [] })).toBe(true)
    expect(await ensureServerCert(files, { names, ips: [] })).toBe(false)
    const old = cert().serialNumber, made = Date.parse(cert().validFrom)
    at(made - 900 * DAY)
    expect(await ensureServerCert(files, { names, ips: [] })).toBe(false)
    at(made - 500)
    expect(await ensureServerCert(files, { names, ips: [] })).toBe(true)
    expect(cert().serialNumber).not.toBe(old)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
