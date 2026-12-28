// The packs of Help as the hub gives them out: fetched once, only what the list names, whole or not at all, and in pieces.
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { HelpFilms, packFile, type Films } from '../src/help-films.ts'

const closes: Array<() => void> = []
afterEach(() => { for (const close of closes.splice(0)) close() })
const listen = async (answer: http.RequestListener) => {
  const server = http.createServer(answer).listen(0, '127.0.0.1')
  await new Promise((done) => server.once('listening', done))
  closes.push(() => server.close())
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
}
const pack = (text: string) => ({ sum: crypto.createHash('sha256').update(text).digest('hex'), size: text.length, parts: { 'phone.webp': [0, 5], 'phone.mp4': [5, text.length] } })

async function hub(films: Films, there: Record<string, string>, refuses: { status?: number; after?: string; cut?: boolean } = {}, now?: () => number) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-help-')), asked: string[] = []
  closes.push(() => fs.rmSync(root, { recursive: true, force: true }))
  const from = await listen((req, res) => { asked.push(req.url!.slice(1)); if (refuses.cut) return void req.socket.destroy(); if (refuses.status) return void res.writeHead(refuses.status, refuses.after ? { 'retry-after': refuses.after } : {}).end(); const body = there[req.url!.slice(1)]; res.writeHead(body === undefined ? 404 : 200).end(body) })
  const help = new HelpFilms(root, films, from, now)
  const at = await listen((req, res) => { const [, sum, part] = req.url!.split('/'); help.serve(req, res, sum!, part!).catch((e: { status?: number }) => res.writeHead(e.status ?? 500).end()) })
  return { root, asked, get: (sum: string, part: string, range?: string) => fetch(`${at}${sum.slice(0, 12)}/${part}`, { headers: range ? { range } : {} }) }
}

test('a film comes in the pieces a player asks for; its pack is fetched once, the others behind it, and an old one goes', async () => {
  const one = pack('STILLthe first film'), two = pack('STILLthe second film')
  const on = await hub({ release: 'help', packs: { stop: one, queue: two } }, { [packFile(one.sum)]: 'STILLthe first film', [packFile(two.sum)]: 'STILLthe second film' })
  fs.mkdirSync(path.join(on.root, 'help'))
  fs.writeFileSync(path.join(on.root, 'help', 'help-0123456789ab.pack'), 'old')
  const [still, piece] = await Promise.all([on.get(one.sum, 'phone.webp'), on.get(one.sum, 'phone.mp4', 'bytes=4-8')])
  expect([still.status, still.headers.get('content-type'), await still.text()]).toEqual([200, 'image/webp', 'STILL'])
  expect([piece.status, piece.headers.get('content-range'), await piece.text()]).toEqual([206, 'bytes 4-8/14', 'first'])
  expect((await on.get(one.sum, 'phone.mp4', 'bytes=14-')).status).toBe(416)
  await expect.poll(() => fs.readdirSync(path.join(on.root, 'help')).sort()).toEqual([packFile(one.sum), packFile(two.sum)].sort())
  expect(on.asked).toEqual([packFile(one.sum), packFile(two.sum)])
})

test('nothing but what the list names is given, and a pack that is not the one it names is not kept', async () => {
  const one = pack('STILLthe first film')
  const on = await hub({ release: 'help', packs: { stop: one } }, { [packFile(one.sum)]: 'STILLanother  film' })
  expect((await on.get(one.sum, 'phone.webp')).status).toBe(502)
  expect(fs.existsSync(path.join(on.root, 'help'))).toBe(false)
  for (const part of ['tablet.mp4', 'constructor', '..%2Fhub.db']) expect((await on.get(one.sum, part)).status, part).toBe(404)
  expect((await on.get('0'.repeat(64), 'phone.webp')).status).toBe(404)
})

const MINUTE = 60_000
test.each([
  ['refuses', { status: 403 }, 10], ['has too many asking', { status: 429, after: '5' }, 10], ['says how long', { status: 429, after: '3600' }, 60],
  ['says until when', { status: 403, after: () => new Date(Date.now() + 30 * MINUTE + 5000).toUTCString() }, 30], ['is not well', { status: 503 }, 10], ['does not answer', { cut: true }, 10],
] as const)('where GitHub %s, no film is asked for until it is time, and one that lies here still plays', async (_, how, minutes) => {
  const one = pack('STILLthe first film'), two = pack('STILLthe second film'), refuses: { status?: number; after?: string; cut?: boolean } = {}
  let time = 0
  const on = await hub({ release: 'help', packs: { stop: one, queue: two } }, { [packFile(two.sum)]: 'STILLthe second film' }, refuses, () => time)
  fs.mkdirSync(path.join(on.root, 'help'))
  fs.writeFileSync(path.join(on.root, 'help', packFile(one.sum)), 'STILLthe first film')
  Object.assign(refuses, how, 'after' in how && typeof how.after === 'function' ? { after: how.after() } : {})
  expect((await on.get(two.sum, 'phone.webp')).status).toBe(502)
  const before = on.asked.length
  // Opened again and again, and with every film that is here the others are thought of too.
  for (time of [1000, minutes * MINUTE - 1000]) {
    expect((await on.get(two.sum, 'phone.webp')).status).toBe(502)
    expect((await on.get(one.sum, 'phone.webp')).status).toBe(200)
  }
  await new Promise((done) => setTimeout(done, 50))
  expect(on.asked.length).toBe(before)
  for (const key of ['status', 'after', 'cut'] as const) delete refuses[key]
  time = minutes * MINUTE + 10_000
  expect((await on.get(two.sum, 'phone.webp')).status).toBe(200)
})
