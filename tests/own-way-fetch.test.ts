// The program of the hub's own way into Tailscale: only the one whose sum the hub names is ever started.

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { canWay, WAY_SUMS, wayProgram, wayProved } from '../src/own-way-fetch.ts'

const sum = (b: string) => crypto.createHash('sha256').update(b).digest('hex'), system = 'linux-x64', FIRST = 'the first program', NEXT = 'the next program'
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'way-fetch-')), files = new Map<string, Buffer>()
let asked = 0, from = '', slow: PromiseWithResolvers<void> | null = null
const server = http.createServer(async (req, res) => {
  asked++
  await slow?.promise
  const file = files.get(req.url!)
  res.writeHead(file ? 200 : 404).end(file)
})
const lies = (program: string, as = program) => files.set(`/way-${system}-${sum(as).slice(0, 12)}.gz`, zlib.gzipSync(program))
const get = (program: string) => wayProgram(root, { sums: { [system]: sum(program) }, system, from })
beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  from = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
})
afterAll(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }) })

test('one that is not what the hub names is not kept, and a system without one is told', async () => {
  await expect(get(FIRST)).rejects.toThrow("Couldn't download what this needs. Try again.")
  lies('something else', FIRST)
  await expect(get(FIRST)).rejects.toThrow('The download was damaged, so it was not used. Try again.')
  expect(fs.existsSync(path.join(root, 'own-way', 'program')) ? fs.readdirSync(path.join(root, 'own-way', 'program')) : []).toEqual([])
  expect(canWay({}, system)).toBe(false)
  await expect(wayProgram(root, { sums: {}, system, from })).rejects.toThrow('Install Tailscale on it.')
})

test('it is fetched once for all who ask, for this user alone, and again when somebody changed it', async () => {
  lies(FIRST)
  asked = 0
  const [one, two] = await Promise.all([get(FIRST), get(FIRST)])
  expect([one, asked]).toEqual([two, 1])
  expect(fs.readFileSync(one, 'utf8')).toBe(FIRST)
  if (process.platform !== 'win32') expect(fs.statSync(one).mode & 0o777).toBe(0o700)
  await get(FIRST)
  expect(asked).toBe(1)
  fs.writeFileSync(one, 'changed')
  expect(fs.readFileSync(await get(FIRST), 'utf8')).toBe(FIRST)
  expect(asked).toBe(2)
})

test('after an update of the hub the program from before goes on until the newer one is there', async () => {
  const before = await get(FIRST)
  wayProved(root, before)
  expect(await get(NEXT)).toBe(before)
  // But not when it is no longer what was checked.
  fs.writeFileSync(before, 'changed')
  await expect(get(NEXT)).rejects.toThrow("Couldn't download")
  lies(FIRST)
  expect(await get(FIRST)).toBe(before)
  // A slow line holds nobody up.
  slow = Promise.withResolvers<void>()
  lies(NEXT)
  let came = 0
  expect(await wayProgram(root, { sums: { [system]: sum(NEXT) }, system, from, newer: () => came++ })).toBe(before)
  expect(came).toBe(0)
  slow.resolve()
  const next = path.join(path.dirname(before), `way-${system}-${sum(NEXT).slice(0, 12)}`)
  await expect.poll(() => came).toBe(1)
  expect(fs.existsSync(next)).toBe(true)
  const now = await get(NEXT)
  expect(fs.readFileSync(now, 'utf8')).toBe(NEXT)
  // Until it was in once, the one from before is there to go back to.
  const former = () => wayProgram(root, { sums: { [system]: sum(NEXT) }, system, from, former: true })
  expect(await former()).toBe(before)
  wayProved(root, now)
  expect(await former()).toBe(now)
  expect(fs.readdirSync(path.dirname(now)).sort()).toEqual(['checked.json', path.basename(now)])
})

test('each sum the hub names is one of those built from the source', () => {
  const built = fs.readFileSync(path.join(import.meta.dirname, '../crates/way/SUMS.txt'), 'utf8')
  for (const [name, one] of Object.entries(WAY_SUMS)) expect(built).toContain(`${one}  way-${name}\n`)
})
