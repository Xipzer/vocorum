// The small program of a pass, locked in (pass-lock.ts). It speaks with another Vocorum and decides nothing: each question goes
// to its own hub, which knows what the pass opens. It has no network either: what goes to the relay goes through the hub too,
// sealed, as bytes.
//
//   another hub ◀─sealed─▶ relay ◀─▶ hub (pass-road.ts) ◀─frames─▶ this ◀─questions─▶ hub (passes.ts)
//
// Frames, both ways: four bytes of length, one of kind, then JSON (0), or four bytes of a line's number and its bytes (1).
// The keys come in with the first frame and are never written out.
import { pathToFileURL } from 'node:url'

export const FIRST = 1024, ONE = 16 * 1024, ANSWER = 700 * 1024, PATIENCE = 5_000, UNPROVEN = 4, KNOCKS = 60, TOGETHER = 8, SILENT = 3_000, REACHED = 8_000
const text = (b) => Buffer.from(b).toString('utf8'), bytes = (v) => Buffer.from(JSON.stringify(v))
const within = (ms, p, why) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(why)), ms) })]).finally(() => clearTimeout(t)) }
const frame = (kind, body) => { const h = Buffer.alloc(5); h.writeUInt32BE(body.length + 1); h[4] = kind; process.stdout.write(Buffer.concat([h, body])) }
const tell = (o) => frame(0, bytes(o))

let begin
const begun = new Promise((r) => (begin = r)), heard = { say: () => {}, ask: () => {} }, sockets = new Map()
let buffer = Buffer.alloc(0), came = 0
// Each in a turn of its own, in order, as in a browser: the road begins to listen for messages only once it has heard that the line is
// open, and the relay's first one may have come in the same piece.
const on = (s, what) => setImmediate(() => { const line = sockets.get(s); if (line) what(line) })
process.stdin.on('data', (chunk) => {
  buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk
  while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32BE(0)) {
    const end = 4 + buffer.readUInt32BE(0), kind = buffer[4], body = buffer.subarray(5, end)
    buffer = buffer.subarray(end)
    if (kind === 1) { came = Date.now(); on(body.readUInt32BE(0), (line) => line.take(body.subarray(4))); continue }
    const m = JSON.parse(text(body))
    if (m.t === 'begin') begin(m)
    else if (m.t === 'open') on(m.s, (line) => line.opened(m.protocol))
    else if (m.t === 'shut') on(m.s, (line) => line.closed())
    else heard[m.t]?.(m)
  }
})
process.stdin.on('end', () => process.exit(0))

// What the road finds as WebSocket: every line it opens leads to the hub, and from there to the one relay of this pass.
let made = 0
class Line extends EventTarget {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3
  CONNECTING = 0; OPEN = 1; CLOSING = 2; CLOSED = 3
  readyState = 0; protocol = ''; extensions = ''; bufferedAmount = 0; binaryType = 'blob'; onopen = null; onmessage = null; onclose = null; onerror = null
  constructor(url, protocols = []) { super(); this.url = String(url); this.s = ++made; sockets.set(this.s, this); tell({ t: 'dial', s: this.s, url: this.url, protocols: [protocols].flat() }) }
  fire(name, event) { this[`on${name}`]?.(event); this.dispatchEvent(event) }
  opened(protocol) { if (this.readyState !== 0) return; this.readyState = 1; this.protocol = protocol ?? ''; this.fire('open', new Event('open')) }
  take(b) { if (this.readyState !== 1) return; const data = b.buffer.slice(b.byteOffset, b.byteOffset + b.length); this.fire('message', new MessageEvent('message', { data: this.binaryType === 'arraybuffer' ? data : new Blob([data]) })) }
  send(data) {
    if (this.readyState !== 1) return
    const b = typeof data === 'string' ? Buffer.from(data) : ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : Buffer.from(data)
    const h = Buffer.alloc(4); h.writeUInt32BE(this.s); frame(1, Buffer.concat([h, b]))
  }
  close() { if (this.readyState > 1) return; this.readyState = 2; tell({ t: 'shut', s: this.s }); setTimeout(() => this.closed(), 0) }
  closed() {
    if (this.readyState === 3) return
    const was = this.readyState; this.readyState = 3; sockets.delete(this.s)
    if (was === 0) this.fire('error', new Event('error'))
    this.fire('close', Object.assign(new Event('close'), { code: was === 2 ? 1000 : 1006, reason: '', wasClean: was === 2 }))
  }
}
const begins = await begun
globalThis.WebSocket = Line
// Nothing else leads out. The road measures its relays by asking each for /ping, and takes none that is silent: there is one, so
// that is answered here.
const ping = new URL('/ping', begins.relay).href
globalThis.fetch = async (what) => {
  const url = String(what?.url ?? what)
  if (url !== ping) throw new TypeError('no way out')
  return Object.defineProperty(new Response(''), 'url', { value: url })
}

const { open } = await import(pathToFileURL(`${import.meta.dirname}/${begins.road}`).href)
const road = await open({ key: Buffer.from(begins.key, 'hex'), relay: begins.relay })
begins.key = null
tell({ t: 'up', id: road.id })
road.online().then(() => tell({ t: 'online' }), () => {})

let n = 0
const asks = new Map()
if (begins.role === 'owner') {
  heard.say = ({ n, a }) => { asks.get(n)?.(a); asks.delete(n) }
  const hub = (by, q) => new Promise((r) => { asks.set(++n, r); tell({ t: 'ask', n, by, q }) })
  let unproven = 0, knocks = []
  const knocked = () => {
    const now = Date.now(); knocks = [...knocks.filter((t) => t > now - 60_000), now]
    if (knocks.length >= KNOCKS) { tell({ t: 'stormed' }); setTimeout(() => process.exit(0), 50) }
  }
  for (let knock; (knock = await road.next()); ) {
    if (unproven >= UNPROVEN) { knocked(); knock.refuse(); continue }
    unproven++
    void serve(knock)
  }
  async function serve(knock) {
    let line, proven = false
    try {
      line = await within(PATIENCE, knock.accept(), 'too slow')
      const first = await within(PATIENCE, line.next(), 'too slow'), said = JSON.parse(text(await within(PATIENCE, first.read(FIRST), 'too slow')))
      const a = await hub(line.peer, { op: 'open', secret: typeof said.secret === 'string' ? said.secret.slice(0, 100) : null, calls: typeof said.calls === 'string' ? said.calls.slice(0, 200) : '' })
      await within(PATIENCE, first.answer(bytes(a)), 'too slow')
      proven = a?.ok === true
    } catch { /* thrown out below */ } finally { unproven-- }
    if (!proven) { knocked(); setTimeout(() => line?.close('no'), 200); return }
    let running = 0
    for (let q; (q = await line.next().catch(() => null)); ) {
      if (running >= TOGETHER) { line.close('too much'); return }
      running++
      void (async () => {
        const { op, before, text: words, id } = JSON.parse(text(await within(PATIENCE, q.read(ONE), 'too slow')))
        // Whether the line stands is answered here: his hub may be busy with another question of this pass.
        const a = op === 'there' ? { ok: true } : await hub(line.peer, { op, before, text: words, id })
        const out = bytes(a)
        await within(60_000, q.answer(out.length > ANSWER ? bytes({ ok: false, why: 'too long' }) : out), 'too slow')
        if (a?.over) setTimeout(() => line.close('over'), 200)
      })().catch(() => line.close('no')).finally(() => running--)
    }
  }
} else {
  const TWICE = new Set(['look', 'read', 'ask', 'news', 'stop'])
  let line = null, coming = null
  // The line itself notices only after most of a minute that nobody is there any more: his computer is off, or began anew. So while
  // answers are out, it is asked every few seconds whether it stands: once for all of them, since his side takes only so many together.
  const watched = new WeakMap()
  const watch = (l) => {
    const w = watched.get(l) ?? { out: 0, dead: null }
    watched.set(l, w)
    w.out++
    if (!w.dead) {
      w.dead = (async () => {
        for (;;) {
          await new Promise((r) => setTimeout(r, SILENT).unref())
          if (!w.out) { w.dead = null; return new Promise(() => {}) }
          // On a slow line it waits behind a long answer: as long as that comes in, somebody is there.
          for (const there = l.ask(bytes({ op: 'there' }), FIRST); ; ) try { await within(SILENT, there, 'dead'); break } catch (e) { if (e.message !== 'dead' || Date.now() - came > SILENT) throw e }
        }
      })()
      w.dead.catch(() => {})
    }
    return w
  }
  const ask = async (l, q, max, w) => {
    try { return JSON.parse(text(await within(30_000, Promise.race([l.ask(bytes(q), max), ...(w ? [w.dead] : [])]), 'away'))) } finally { if (w) w.out-- }
  }
  const reach = async () => {
    const l = await within(REACHED, road.dial(begins.to), 'away')
    // Nothing else is heard over there before this is answered, so the line is not asked meanwhile.
    const a = await ask(l, { secret: begins.secret ?? null, calls: begins.calls ?? '' }, FIRST)
    if (a?.ok !== true) { l.close('no'); throw Object.assign(new Error('refused'), { a }) }
    // From here on the other hub knows this one by its key.
    begins.secret = null
    tell({ t: 'let-in' })
    l.closed().then(() => { if (line === l) line = null })
    return (line = l)
  }
  heard.ask = async ({ n, q }) => {
    const now = async () => {
      const l = line ?? (await (coming ??= reach().finally(() => (coming = null))))
      try { return await ask(l, q, ANSWER, watch(l)) } catch (e) { l.close('no'); if (line === l) line = null; throw e }
    }
    // Over a dead line it was perhaps never heard. These may be asked twice, and are, once, over a new one.
    try { tell({ t: 'say', n, a: await now().catch((e) => { if (e.message !== 'dead' || !TWICE.has(q.op)) throw e; return now() }) }) }
    catch (e) { tell({ t: 'no', n, why: e.message === 'refused' ? 'refused' : 'away', ...(e.a && { a: e.a }) }) }
  }
}
