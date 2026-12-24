import http2 from 'node:http2'
import net from 'node:net'
import { afterEach, expect, test } from 'vitest'
import { Pace, paced } from '../src/paced.ts'

const ends: Array<() => void> = []
afterEach(() => { for (const end of ends.splice(0)) end() })

const listen = (server: net.Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port)))

/** A weak line: what the hub sends stands in a queue without an end and leaves it at `rate` bytes a ms. */
async function weak(port: number, rate: () => number) {
  const line = net.createServer((device) => {
    const hub = net.connect(port, '127.0.0.1')
    const queue: Buffer[] = []
    let free = 0
    device.on('data', (bytes) => hub.write(bytes))
    hub.on('data', (bytes: Buffer) => queue.push(bytes))
    let last = performance.now()
    const drain = setInterval(() => {
      const now = performance.now()
      free = queue.length ? Math.min(free + (now - last) * rate(), rate() * 100) : 0
      last = now
      while (queue.length && free > 0) {
        const part = queue[0]!.subarray(0, Math.ceil(free))
        free -= part.length
        device.write(part)
        if (part.length === queue[0]!.length) queue.shift()
        else queue[0] = queue[0]!.subarray(part.length)
      }
      // What the hub had sent before it closed still arrives.
      if (hub.destroyed && !queue.length) end()
    }, 5)
    const end = () => { clearInterval(drain); device.end(); hub.destroy() }
    device.on('error', end).on('close', end)
    hub.on('error', () => hub.destroy())
  })
  ends.push(() => line.close())
  return listen(line)
}

async function hub(answer: (req: http2.Http2ServerRequest, res: http2.Http2ServerResponse) => void, rate = () => 250, window = 4 << 20) {
  const server = http2.createServer(answer)
  paced(server)
  const client = http2.connect(`http://127.0.0.1:${await weak(await listen(server as unknown as net.Server), rate)}`, { settings: { initialWindowSize: window } })
  client.setMaxListeners(0)
  client.on('connect', () => client.setLocalWindowSize(8 << 20))
  ends.push(() => { client.destroy(); server.close() })
  return {
    client,
    get: (path: string) => new Promise<{ ms: number; body: Buffer }>((resolve, reject) => {
      const began = performance.now(), parts: Buffer[] = []
      client.request({ ':path': path }).on('data', (part: Buffer) => parts.push(part)).on('end', () => resolve({ ms: performance.now() - began, body: Buffer.concat(parts) })).on('error', reject)
    }),
  }
}

const big = Buffer.from(Array.from({ length: 1_200_000 }, (_, i) => (i * 31) % 251))
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test('a small answer does not wait behind a long one on a weak line, and the long one comes whole', async () => {
  // 1.2 MB at 250 bytes a ms: some 5 s.
  const { get } = await hub((req, res) => void res.end(req.url === '/big' ? big : 'small'))
  const long = get('/big')
  const small: Array<ReturnType<typeof get>> = []
  for (let i = 0; i < 5; i++) {
    await sleep(500)
    small.push(get('/small'))
  }
  const waits = (await Promise.all(small)).map((answer) => answer.ms)
  expect(Math.max(...waits), String(waits)).toBeLessThan(1500)
  const { ms, body } = await long
  expect(body.equals(big)).toBe(true)
  expect(ms).toBeGreaterThan(3000)
  expect(ms).toBeLessThan(8000)
})

test('a line that was fast and is weak now is not filled with what the fast one carried', async () => {
  let rate = 100_000
  const { get } = await hub((req, res) => void res.end(req.url === '/big' ? big : 'small'), () => rate)
  for (let i = 0; i < 3; i++) await get('/small')
  await get('/big')
  rate = 250
  await sleep(1200)
  const long = get('/big')
  await sleep(1000)
  expect((await get('/small')).ms).toBeLessThan(1500)
  expect((await long).body.equals(big)).toBe(true)
})

test('answers in pieces, in words and with nothing come as they were written', async () => {
  const words = 'ä€😀'.repeat(9000)
  const { get } = await hub(async (req, res) => {
    if (req.url === '/words') return void res.end(words)
    if (req.url === '/none') return void res.writeHead(204).end()
    if (req.url === '/called') return void res.end(big.subarray(0, 50_000), () => { called++ })
    for (let at = 0; at < 300_000; at += 70_001) if (!res.write(big.subarray(at, Math.min(at + 70_001, 300_000)))) await new Promise<void>((resolve) => res.once('drain', () => resolve()))
    res.end()
  }, () => 5000)
  let called = 0
  const [w, none, pieces, c] = await Promise.all([get('/words'), get('/none'), get('/pieces'), get('/called')])
  expect(w.body.toString()).toBe(words)
  expect(none.body.length).toBe(0)
  expect(pieces.body.equals(big.subarray(0, 300_000))).toBe(true)
  expect(c.body.length).toBe(50_000)
  expect(called).toBe(1)
})

test('a long answer the device takes back leaves the line to the others', async () => {
  const { client, get } = await hub((req, res) => void res.end(req.url === '/big' ? big : 'small'))
  for (let i = 0; i < 4; i++) {
    const gone = client.request({ ':path': '/big' })
    gone.on('error', () => {})
    await sleep(150)
    gone.close(http2.constants.NGHTTP2_CANCEL)
  }
  await sleep(1500)
  expect((await get('/small')).ms).toBeLessThan(1500)
  expect((await get('/big')).body.equals(big)).toBe(true)
}, 20_000)

test('a connection that ends while answers wait takes the hub nothing', async () => {
  const errors: unknown[] = []
  const { client, get } = await hub((_req, res) => { res.on('error', (e) => errors.push(e)); res.end(big) })
  const cut = [get('/a'), get('/b')].map((g) => g.then(() => 'whole', () => 'cut'))
  await sleep(300)
  client.destroy()
  await Promise.all(cut)
  await sleep(200)
  expect(errors).toEqual([])
})

test('two long answers share the line, and both end when the hub is about to stop', async () => {
  let sessions: http2.ServerHttp2Session[] = []
  const { get } = await hub((req, res) => {
    if (!sessions.includes(req.stream.session as http2.ServerHttp2Session)) sessions = [...sessions, req.stream.session as http2.ServerHttp2Session]
    res.end(req.url === '/small' ? 'small' : big)
  }, () => 500)
  const long = [get('/a'), get('/b')]
  await sleep(800)
  expect((await get('/small')).ms).toBeLessThan(1500)
  // As the listener's pause does: no new questions, and what is under way is answered to its end.
  for (const session of sessions) session.close()
  for (const { body } of await Promise.all(long)) expect(body.equals(big)).toBe(true)
}, 20_000)

test.each([['as much on its way as at first', 0], ['the least on its way', 1]])('files whose readers stand still keep nothing from the others: %s', async (_name, slowed) => {
  const rate = 250
  let late = 0
  const { client, get } = await hub((req, res) => void res.end(req.url === '/small' ? 'small' : big), () => (late ? 20 : rate), 64 * 1024)
  if (slowed) {
    // The line gets much slower under a long answer, so little is let out at once.
    const long = client.request({ ':path': '/big' }).on('error', () => {}).resume()
    await sleep(500)
    late = 1
    await sleep(6000)
    long.close(http2.constants.NGHTTP2_CANCEL)
    late = 0
    await sleep(1500)
  }
  const files = Array.from({ length: 20 }, () => client.request({ ':path': '/big' }))
  const first = files[0]!
  await sleep(8000)
  for (let i = 0; i < 4; i++) expect((await get('/small')).ms).toBeLessThan(1500)
  for (const file of files.slice(1)) file.on('error', () => {}).close(http2.constants.NGHTTP2_CANCEL)
  const parts: Buffer[] = []
  await new Promise((resolve) => first.on('data', (part: Buffer) => parts.push(part)).on('end', resolve))
  expect(Buffer.concat(parts).equals(big)).toBe(true)
}, 60_000)

test('many pieces that leave at once ask for more pings than Node lets out, and the line goes on', async () => {
  // As Node does: past ten that are out a ping is refused, and `done` is told so before it returns.
  const out: Array<(answered: boolean) => void> = []
  const pace = new Pace((done) => {
    if (out.length >= 10) {
      done(false)
      return false
    }
    out.push(done)
    return true
  })
  const inside: Array<Parameters<Pace['out']>[0]> = []
  let went = 0
  const give = (many: number) => { for (let i = 0; i < many; i++) pace.take(16 * 1024, () => 0, (piece) => { went++; inside.push(piece) }) }
  const leave = () => { for (const piece of inside.splice(0)) pace.out(piece) }
  const answered = () => { for (const done of out.splice(0)) done(true) }
  // Forty wait for their readers, on a line that carries the least.
  while (went < 40) { give(8); answered(); answered() }
  pace.limit = 32 * 1024
  leave()
  while (out.length) answered()
  const before = went
  pace.limit = 32 * 1024
  give(30)
  for (let i = 0; i < 40; i++) { leave(); answered() }
  expect(went - before).toBe(30)
})
