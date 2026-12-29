// Whoever leaves before the end of an answer takes nothing with him: neither the file it came from stays open, nor what a machine sends.
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, expect, test } from 'vitest'
import { give } from '../src/let-go.ts'

const closes: Array<() => void> = []
afterEach(() => { for (const close of closes.splice(0)) close() })
async function hub(answer: http.RequestListener) {
  const server = http.createServer(answer).listen(0, '127.0.0.1')
  await new Promise((done) => server.once('listening', done))
  closes.push(() => { server.closeAllConnections(); server.close() })
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
}
/** Asks, and is gone with the first piece. */
const leaves = (url: string) => new Promise<void>((done) => { const asked = http.get(url, { agent: false }, (res) => void res.once('data', () => { asked.destroy(); done() })) })

test('a film given up on the way lets go of its file, and one heard to the end comes whole', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-let-go-')), file = path.join(dir, 'film.mp4')
  closes.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(file, Buffer.alloc(4_000_000, 7))
  const read: fs.ReadStream[] = []
  const url = await hub((_req, res) => { res.writeHead(200, { 'content-length': 4_000_000 }); read.push(fs.createReadStream(file)); give(read.at(-1)!, res) })
  for (let i = 0; i < 5; i++) await leaves(url)
  await expect.poll(() => read.map((r) => r.closed)).toEqual(Array(5).fill(true))
  expect((await (await fetch(url)).arrayBuffer()).byteLength).toBe(4_000_000)
})

test('what comes from another machine without an end is ended there too', async () => {
  const from = new PassThrough()
  const url = await hub((_req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); from.write('data: 1\n\n'); give(from, res) })
  await leaves(url)
  await expect.poll(() => from.destroyed).toBe(true)
})

test('a file that is gone cuts the answer off, and the hub stands', async () => {
  const url = await hub((_req, res) => { res.writeHead(200, { 'content-length': 5 }); give(fs.createReadStream(path.join(os.tmpdir(), 'vocorum-none-such', 'gone')), res) })
  await expect(fetch(url).then((r) => r.text())).rejects.toThrow()
  await expect(fetch(url).then((r) => r.text())).rejects.toThrow()
})

test('one who left before it began, and a file that is gone: nothing is thrown, and no error is left unheard', async () => {
  const loud: unknown[] = [], heard = (error: unknown) => { loud.push(error) }
  process.on('uncaughtException', heard)
  closes.push(() => process.off('uncaughtException', heard))
  let from: fs.ReadStream | undefined
  const url = await hub((_req, res) => { res.destroy(); from = fs.createReadStream(path.join(os.tmpdir(), 'vocorum-none-such', 'gone')); try { give(from, res) } catch (error) { loud.push(error) } })
  await fetch(url).catch(() => {})
  await expect.poll(() => from?.closed).toBe(true)
  await new Promise((done) => setTimeout(done, 100))
  expect(loud).toEqual([])
})

test('the hub gives nothing out by any other way', () => {
  const src = path.join(import.meta.dirname, '../src')
  const others = fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.ts') && /\.pipe\(res\b/.test(fs.readFileSync(path.join(src, name), 'utf8')))
  expect(others).toEqual([])
})
