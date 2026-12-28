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

async function hub(films: Films, there: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-help-')), asked: string[] = []
  closes.push(() => fs.rmSync(root, { recursive: true, force: true }))
  const from = await listen((req, res) => { asked.push(req.url!.slice(1)); const body = there[req.url!.slice(1)]; res.writeHead(body === undefined ? 404 : 200).end(body) })
  const help = new HelpFilms(root, films, from)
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
