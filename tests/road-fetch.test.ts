// The part of the road that lies beside a release: only the one whose sum stands in the source is ever kept.
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { hasRoad, road, roadHome, ROAD_FILE, ROAD_SUM } from '../src/road-fetch.ts'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-road-fetch-'))
let asked = 0, say = (r: http.ServerResponse) => void r.end('another program')
const server = http.createServer((_, r) => { asked++; say(r) })
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${ROAD_FILE}`
afterAll(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }) })

test('the sum in the source is the one the build wrote down', () => {
  const sums = Object.fromEntries(fs.readFileSync(path.join(import.meta.dirname, '../crates/road/SUMS.txt'), 'utf8').trim().split('\n').map((l) => l.split(/\s+/).reverse()))
  expect(sums['road.wasm']).toBe(ROAD_SUM)
  for (const name of ['road.mjs', 'road-glue.mjs']) expect(sums[name], name).toBe(crypto.createHash('sha256').update(fs.readFileSync(path.join(import.meta.dirname, '../src/road', name))).digest('hex'))
})

test('another file, a broken line and a refusal leave nothing, and say which it was', async () => {
  await expect(road(root, url)).rejects.toThrow('The download was damaged, so it was not used. Try again.')
  say = (r) => { r.writeHead(200, { 'content-length': '2000000' }); r.write('half'); setTimeout(() => r.destroy(), 50) }
  await expect(road(root, url)).rejects.toThrow("Couldn't download what Connect needs. Try again.")
  say = (r) => { r.statusCode = 404; r.end() }
  await expect(road(root, url)).rejects.toThrow("Couldn't download what Connect needs. Try again.")
  say = (r) => { const go = () => { while (r.write(Buffer.alloc(500_000)) && !r.destroyed); }; r.on('drain', go); go() }
  await expect(road(root, url)).rejects.toThrow('damaged')
  expect(hasRoad(root)).toBe(false)
  expect(fs.existsSync(path.join(roadHome(root), 'road.wasm'))).toBe(false)
})

// ROAD=<folder with the built road>
test.runIf(process.env['ROAD'])('the right one is fetched once, also when two ask, and a changed one anew', async () => {
  const right = fs.readFileSync(path.join(process.env['ROAD']!, 'road.wasm'))
  say = (r) => void r.end(right)
  asked = 0
  const [dir] = await Promise.all([road(root, url), road(root, url)])
  expect(fs.readdirSync(dir).sort()).toEqual(['door.mjs', 'pass-probe.mjs', 'road-glue.mjs', 'road.mjs', 'road.wasm'])
  await road(root, url)
  expect(asked).toBe(1)
  fs.appendFileSync(path.join(dir, 'road.wasm'), 'x')
  await road(root, url)
  expect(asked).toBe(2)
})
