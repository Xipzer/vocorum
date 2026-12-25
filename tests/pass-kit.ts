// A made-up relay for passes, and the folder with the small program and the stand-in for its road (pass-road-fake.mjs).
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import { ROAD, doorDir } from '../src/pass-road.ts'

export function passFolders() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-pass-')), dir = path.join(root, 'door'), keep = path.join(root, 'keep')
  fs.cpSync(doorDir(), dir, { recursive: true })
  fs.copyFileSync(path.join(import.meta.dirname, 'pass-road-fake.mjs'), path.join(dir, ROAD))
  fs.mkdirSync(keep)
  return { dir, keep, clean: () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }) }
}

export async function fakeRelay(port = 0) {
  const who = new Map<string, WebSocket>(), paths: string[] = [], all: WebSocket[] = []
  let carried = ''
  const server = new WebSocketServer({ port, host: '127.0.0.1', handleProtocols: (p) => [...p][0] ?? false })
  await new Promise<void>((r) => server.once('listening', r))
  server.on('connection', (ws, req) => {
    let me = ''
    paths.push(req.url ?? ''); all.push(ws)
    ws.on('error', () => {})
    ws.on('close', () => { if (who.get(me) === ws) who.delete(me) })
    ws.on('message', (data) => {
      carried += String(data)
      const m = JSON.parse(String(data)) as { me?: string; to: string; body: string }
      if (m.me) { me = m.me; who.set(me, ws); ws.send('{"up":true}') } else who.get(m.to)?.send(JSON.stringify({ from: me, body: m.body }))
    })
  })
  const at = (server.address() as net.AddressInfo).port
  return { url: `http://127.0.0.1:${at}`, port: at, paths, carried: () => carried, here: () => [...who.keys()], async stop() { for (const ws of all) ws.terminate(); await new Promise((r) => server.close(r)) } }
}

/** A made-up model: keeps every request it was sent, and says what `say` returns. */
export async function fakeModel() {
  const asked: Array<Record<string, any>> = [], m = { url: '', asked, say: async (_words: string): Promise<string> => 'PASS_ON', stop: () => new Promise((r) => { server.closeAllConnections(); server.close(r) }) }
  const server = http.createServer((q, r) => {
    let body = ''
    q.on('data', (c) => (body += c)).on('end', () => {
      const json = JSON.parse(body)
      asked.push(json)
      m.say(json.messages.at(-1).content).then((content) => r.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] })), () => { r.statusCode = 500; r.end() })
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  m.url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/v1`
  return m
}
