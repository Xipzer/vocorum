// A made-up relay for passes, and the folder with the small program and the stand-in for its road (pass-road-fake.mjs).
// PASS_ROAD=<folder with the built road> PASS_RELAY=<iroh's relay program>: the same tests with the real ones, the relay behind a tap.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import { ROAD, doorDir } from '../src/pass-road.ts'

export const REAL = { road: process.env['PASS_ROAD'], relay: process.env['PASS_RELAY'] }

export function passFolders() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-pass-')), dir = path.join(root, 'door'), keep = path.join(root, 'keep')
  fs.cpSync(doorDir(), dir, { recursive: true })
  if (REAL.road) for (const f of fs.readdirSync(REAL.road)) fs.copyFileSync(path.join(REAL.road, f), path.join(dir, f))
  else fs.copyFileSync(path.join(import.meta.dirname, 'pass-road-fake.mjs'), path.join(dir, ROAD))
  fs.mkdirSync(keep)
  return { dir, keep, clean: () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }) }
}

const listen = (server: net.Server, port = 0) => new Promise<number>((r, no) => server.once('error', no).listen(port, '127.0.0.1', () => r((server.address() as net.AddressInfo).port)))

// What a client sends is masked, as every WebSocket's is; what the relay hands on to the other one is not, so all of it is seen here.
async function realRelay(port: number) {
  const free = async () => { const s = net.createServer(), at = await listen(s); await new Promise((r) => s.close(r)); return at }
  // What a client signs counts at one address, so the relay is told those it is reached by: the tap's, and one for a test's own.
  const inner = await free(), aside = await free()
  port ||= await free()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-relay-')), file = path.join(root, 'relay.toml')
  fs.writeFileSync(file, `http_bind_addr = "127.0.0.1:${inner}"\nenable_metrics = false\nenable_quic_addr_discovery = false\nmin_protocol_version = "iroh-relay-v3"\nrelay_urls = [${[port, aside].map((p) => `"http://127.0.0.1:${p}/"`).join(', ')}]\n`)
  const program = spawn(REAL.relay!, ['--dev', '--config-path', file], { env: { PATH: '/usr/bin', HOME: root, RUST_LOG: 'debug' }, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  for (const s of [program.stdout, program.stderr]) s.on('data', (c) => (log += c))
  const there = () => new Promise<boolean>((r) => { const c = net.connect(inner, '127.0.0.1', () => { c.destroy(); r(true) }).on('error', () => r(false)) })
  for (let i = 0; !(await there()); i++) { if (i > 100) throw new Error(`the relay did not start: ${log.slice(-500)}`); await new Promise((r) => setTimeout(r, 50)) }
  const paths: string[] = [], open = new Set<net.Socket>(), passed: Buffer[] = []
  const tap = net.createServer((c) => {
    const on = net.connect(inner, '127.0.0.1')
    open.add(c)
    c.once('data', (d) => paths.push(d.toString('latin1').split(' ')[1]!.split('?')[0]!))
    for (const [from, to] of [[c, on], [on, c]] as const) from.on('data', (d) => passed.push(d)).on('error', () => {}).on('close', () => { open.delete(c); to.destroy() }).pipe(to)
  })
  const at = await listen(tap, port)
  return {
    url: `http://127.0.0.1:${at}`, port: at, aside, paths, here: () => [...open].map((_, i) => String(i)), log: () => log,
    carried: () => Buffer.concat(passed).toString('latin1'), saw: (id: string) => Buffer.concat(passed).includes(Buffer.from(id, 'hex')),
    async stop() { program.kill('SIGKILL'); for (const c of open) c.destroy(); await new Promise((r) => tap.close(r)); fs.rmSync(root, { recursive: true, force: true }) },
  }
}

export async function fakeRelay(port = 0) {
  if (REAL.relay) return realRelay(port)
  const who = new Map<string, WebSocket>(), paths: string[] = [], all: WebSocket[] = []
  let carried = ''
  const server = new WebSocketServer({ port, host: '127.0.0.1', handleProtocols: (p) => [...p][0] ?? false })
  await new Promise<void>((r) => server.once('listening', r))
  server.on('connection', (ws, req) => {
    let me = ''
    paths.push(req.url ?? ''); all.push(ws)
    ws.send('{"hi":true}')
    ws.on('error', () => {})
    ws.on('close', () => { if (who.get(me) === ws) who.delete(me) })
    ws.on('message', (data) => {
      carried += String(data)
      const m = JSON.parse(String(data)) as { me?: string; to: string; body: string }
      if (m.me) { me = m.me; who.set(me, ws); ws.send('{"up":true}') } else who.get(m.to)?.send(JSON.stringify({ from: me, body: m.body }))
    })
  })
  const at = (server.address() as net.AddressInfo).port
  return { url: `http://127.0.0.1:${at}`, port: at, aside: 0, paths, carried: () => carried, saw: (id: string) => carried.includes(id), here: () => [...who.keys()], async stop() { for (const ws of all) ws.terminate(); await new Promise((r) => server.close(r)) } }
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

/** A made-up model server that streams and counts as the real one. `others`: requests of its owner at this moment. */
export async function fakeEngine(key = '') {
  const asked: Array<Record<string, any>> = [], e = {
    url: '', asked, others: 0, waiting: 0, total: 0, cut: 0, running: 0, size: 5, paths: [] as string[],
    /** Writes the answer: each piece a delta of OpenAI's stream. */
    say: async function* (_q: Record<string, any>): AsyncGenerator<Record<string, unknown>> { yield { content: 'Hel' }; yield { content: 'lo' } },
    stop: () => new Promise((r) => { server.closeAllConnections(); server.close(r) }),
  }
  const server = http.createServer((q, r) => {
    e.paths.push(q.url!)
    if (key && q.headers.authorization !== `Bearer ${key}`) { r.statusCode = 401; r.end(); return }
    if (q.url === '/v1/models') { r.end(JSON.stringify({ data: [{ id: 'made-up', meta: { size: e.size } }] })); return }
    if (q.url === '/metrics') { r.end(`# HELP made up\nmade_requests_running ${e.running + e.others}\nmade_requests_waiting ${e.waiting}\nmade_requests_total{outcome="completed"} ${e.total}\nmade_prompt_tokens_total ${e.total * 7}\nmade_server_start_time_seconds 1798212091.2\n`); return }
    let body = ''
    q.on('data', (c) => (body += c)).on('end', async () => {
      const json = JSON.parse(body)
      asked.push(json); e.running++
      let over = false
      const done = (cut: boolean) => { if (over) return; over = true; e.running--; e.total++; if (cut) e.cut++ }
      r.on('close', () => done(!r.writableFinished))
      r.writeHead(200, { 'content-type': 'text/event-stream' })
      let last = 'stop'
      for await (const delta of e.say(json)) { if (over) return; if (delta['error'] || delta['ends']) { r.end(delta['error'] ? `data: ${JSON.stringify(delta)}\n\ndata: [DONE]\n\n` : ''); return } if (delta['tool_calls']) last = 'tool_calls'; r.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`) }
      r.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: last }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 3 } })}\n\ndata: [DONE]\n\n`)
      r.end()
    })
  })
  e.url = `http://127.0.0.1:${await listen(server)}/v1`
  return e
}
