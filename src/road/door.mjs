// The small program that speaks with other Vocorums, locked in (pass-lock.ts): one for all friends, both ways. It decides
// nothing: each question goes to its own hub, which knows who may ask what. It has no network either: what goes to the relay
// goes through the hub too, sealed, as bytes.
//
//   another hub ◀─sealed─▶ relay ◀─▶ hub (road.ts) ◀─frames─▶ this ◀─questions─▶ hub (connect.ts)
//
// Frames, both ways: four bytes of length, one of kind, then JSON (0), four bytes of a line's number and its bytes (1),
// or 32 bytes of a friend's key and 20 ms of speech (2).
// The key comes in with the first frame and is never written out.
import { pathToFileURL } from 'node:url'

export const FIRST = 1024, ONE = 64 * 1024, ANSWER = 700 * 1024, PATIENCE = 5_000, UNPROVEN = 4, KNOCKS = 60, TOGETHER = 8, MINE = 6, SILENT = 3_000, REACHED = 10_000, LATE = 45_000
// Of a call. The relay lets about 350 kbit/s through and keeps the rest waiting, and speech would wait behind it: so beside a call
// whatever is long goes in small parts, 100 kbit/s in all, and may take longer. Speech is dropped, not late, once BEHIND pieces of
// 20 ms are on their way that the other side has not heard yet; it says so after every TOLD.
export const PART = 1_250, PART_MS = 100, SLOWER = 3, BEHIND = 35, TOLD = 5, SOUND = 1_275
const text = (b) => Buffer.from(b).toString('utf8'), bytes = (v) => Buffer.from(JSON.stringify(v))
const within = (ms, p, why) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(why)), ms) })]).finally(() => clearTimeout(t)) }
const frame = (kind, body) => { const h = Buffer.alloc(5); h.writeUInt32BE(body.length + 1); h[4] = kind; process.stdout.write(Buffer.concat([h, body])) }
const tell = (o) => frame(0, bytes(o))
// Numbers can grow as they are written anew (1e20), so what goes to the hub is measured here and not as it came.
const fits = (a) => (bytes(a).length > ANSWER ? { ok: false, why: 'too long' } : a)

let begin
const begun = new Promise((r) => (begin = r)), heard = { say: () => {}, ask: () => {}, drop: () => {}, call: () => {}, sound: () => {} }, sockets = new Map()
// Told by a clock that never jumps: the one on the wall is put right now and then, on some computers by seconds a minute.
let buffer = Buffer.alloc(0), came = 0
// Each in a turn of its own, in order, as in a browser: the road begins to listen for messages only once it has heard that the
// line is open, and the relay's first one may have come in the same piece.
const on = (s, what) => setImmediate(() => { const line = sockets.get(s); if (line) what(line) })
process.stdin.on('data', (chunk) => {
  buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk
  while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32BE(0)) {
    const end = 4 + buffer.readUInt32BE(0), kind = buffer[4], body = buffer.subarray(5, end)
    buffer = buffer.subarray(end)
    if (kind === 1) { came = performance.now(); on(body.readUInt32BE(0), (line) => line.take(body.subarray(4))); continue }
    if (kind === 2) { heard.sound(body.toString('hex', 0, 32), Buffer.from(body.subarray(32))); continue }
    const m = JSON.parse(text(body))
    if (m.t === 'begin') begin(m)
    else if (m.t === 'open') on(m.s, (line) => line.opened(m.protocol))
    else if (m.t === 'shut') on(m.s, (line) => line.closed())
    else heard[m.t]?.(m)
  }
})
process.stdin.on('end', () => process.exit(0))

// What the road finds as WebSocket: every line it opens leads to the hub, and from there to the one relay.
let made = 0
class Socket extends EventTarget {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3
  CONNECTING = 0; OPEN = 1; CLOSING = 2; CLOSED = 3
  readyState = 0; protocol = ''; extensions = ''; bufferedAmount = 0; binaryType = 'blob'; onopen = null; onmessage = null; onclose = null; onerror = null
  constructor(url, protocols = []) { super(); this.url = String(url); this.s = ++made; sockets.set(this.s, this); tell({ t: 'dial', s: this.s, protocols: [protocols].flat() }) }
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
globalThis.WebSocket = Socket
// Nothing else leads out. The road measures its relays by asking each for /ping, and takes none that is silent: there is one, so
// that is answered here.
const ping = new URL('/ping', begins.relay).href
globalThis.fetch = async (what) => {
  const url = String(what?.url ?? what)
  if (url !== ping) throw new TypeError('no way out')
  return Object.defineProperty(new Response(''), 'url', { value: url })
}

const { open } = await import(pathToFileURL(`${import.meta.dirname}/road.mjs`).href)
const road = await open({ key: Buffer.from(begins.key, 'hex'), relay: begins.relay })
begins.key = null
tell({ t: 'up', id: road.id })
road.online().then(() => tell({ t: 'online' }), () => {})

// --- questions of this hub's own, answered by it
let n = 0
const asks = new Map()
heard.say = ({ n, a }) => { asks.get(n)?.(a); asks.delete(n) }
const hub = (by, q) => new Promise((r) => { asks.set(++n, r); tell({ t: 'ask', n, by, q }) })

// --- lines: by the key of the other side. Whoever dialled, both ask on it; of two that were dialled at once each side asks on
// the one it knows last, and hears both.
const lines = new Map(), every = new Set(), coming = new Map()
// The friends somebody speaks with now.
const calls = new Set()
// What brings much may come slowly also where nobody speaks here: its hub may be in a call with somebody else.
const late = (q) => (calls.size || q?.op === 'file' || q?.op === 'job' ? SLOWER * LATE : LATE)
let free = 0
async function send(s, b) {
  for (let at = 0; at < b.length;) {
    const slow = calls.size > 0 && b.length > PART, end = slow ? at + PART : Math.min(b.length, at + 32 * 1024)
    if (slow) { const now = performance.now(); free = Math.max(free, now) + PART_MS; await new Promise((r) => setTimeout(r, free - now)) }
    await s.write(b.subarray(at, end))
    at = end
  }
}
// A stream that is let go looks whole to the other side: whatever does not come to its end in time is cut.
const whole = async (s, ms, work) => { try { return await within(ms, work(), 'too slow') } catch (e) { s.cut(); throw e } }
const ask = async (line, q, max) => { const s = await line.open(); return whole(s, late(q), async () => { await send(s, bytes(q)); s.end(); return JSON.parse(text(await s.all(max))) }) }

function keep(line) {
  const at = line.peer, l = { line, out: 0, dead: null, turns: [], mouth: null, ear: null }
  lines.set(at, l); every.add(line)
  tell({ t: 'line', with: at, open: true })
  line.closed().then(() => {
    every.delete(line)
    if (lines.get(at) !== l) return
    lines.delete(at)
    tell({ t: 'line', with: at, open: false })
  })
  void serve(l)
  return l
}
async function serve(l) {
  const { line } = l
  let running = 0
  for (let s; (s = await line.next().catch(() => null)); ) {
    if (running >= TOGETHER) return line.close('too much')
    running++
    const one = s
    let heardOut = false
    void (async () => {
      // As long as an answer has: beside a file that goes out, a weak line needs it. One that is late or no question ends alone, or a
      // call and a file would end with it. One that is too long is somebody who does as he likes: that ends the line.
      const begins = await whole(one, late(), () => one.some())
      // A question is JSON, speech begins with a 0. It is no question and has no end.
      if (begins?.[0] === 0) { running--; heardOut = true; return listen(l, one, Buffer.from(begins.subarray(1))) }
      const q = JSON.parse(text(await whole(one, late(), () => rest(one, begins, ONE))))
      // Whether the line stands is answered here: the hub may be busy.
      const a = bytes(q?.op === 'there' ? { ok: true } : await hub(line.peer, q))
      await whole(one, late(), async () => { await send(one, a.length > ANSWER ? bytes({ ok: false, why: 'too long' }) : a); one.end() })
    })().catch((e) => { one.cut(); if (/too long/.test(e.message)) line.close('no') }).finally(() => { if (!heardOut) running-- })
  }
}

// --- speech: each side has one stream of its own on the line, for as long as its person is in the call. A 0, then pieces: two
// bytes of length and an Opus packet. Back come bytes: how many pieces were heard.
async function rest(s, begins, max) {
  const all = begins ? [begins] : []
  let size = begins?.length ?? 0
  if (begins) for (let part; (part = await s.some()); ) { all.push(part); if ((size += part.length) > max) throw new Error('too long') }
  return Buffer.concat(all)
}
async function listen(l, s, b) {
  l.ear?.cut()
  l.ear = s
  const to = Buffer.from(l.line.peer, 'hex')
  try {
    for (let n = 0; ;) {
      while (b.length >= 2) {
        const end = 2 + b.readUInt16BE(0)
        if (end === 2 || end > 2 + SOUND) return
        if (b.length < end) break
        frame(2, Buffer.concat([to, b.subarray(2, end)]))
        b = b.subarray(end)
        if (++n % TOLD === 0) await s.write(Uint8Array.of(TOLD))
      }
      const more = await s.some()
      if (!more) return
      b = Buffer.concat([b, more])
    }
  } finally { s.cut(); if (l.ear === s) l.ear = null }
}
function mouth(l) {
  let s = null, out = 0, going = false, waits = []
  const m = {
    end() { s?.cut(); if (l.mouth === m) l.mouth = null },
    say(opus) {
      // Told that all was heard, by one who takes nothing: what waits here ends as well.
      if (out >= BEHIND || waits.length >= BEHIND) return
      out++
      waits.push(opus)
      if (!going) { going = true; void flush().catch(() => m.end()).finally(() => (going = false)) }
    },
  }
  async function flush() {
    if (!s) {
      s = await l.line.open()
      // He has hung up meanwhile.
      if (l.mouth !== m) return s.cut()
      await s.write(Uint8Array.of(0))
      void (async () => { for (let told; (told = await s.some()); ) for (const n of told) out = Math.max(0, out - n) })().catch(() => {}).finally(() => m.end())
    }
    while (waits.length) await s.write(Buffer.concat(waits.splice(0).flatMap((o) => { const h = Buffer.alloc(2); h.writeUInt16BE(o.length); return [h, o] })))
  }
  return m
}
heard.call = ({ to, on }) => { if (on) calls.add(to); else { calls.delete(to); lines.get(to)?.mouth?.end() } }
heard.sound = (to, opus) => { const l = lines.get(to); if (l && calls.has(to)) (l.mouth ??= mouth(l)).say(opus) }

// --- who knocks
let unproven = 0, knocks = []
const knocked = () => {
  const now = Date.now(); knocks = [...knocks.filter((t) => t > now - 60_000), now]
  if (knocks.length >= KNOCKS) { tell({ t: 'stormed' }); setTimeout(() => process.exit(0), 50) }
}
void (async () => {
  for (let knock; (knock = await road.next()); ) {
    if (unproven >= UNPROVEN) { knocked(); knock.refuse(); continue }
    unproven++
    void letIn(knock)
  }
})()
async function letIn(knock) {
  let line, proven = false
  try {
    line = await within(PATIENCE, knock.accept(), 'too slow')
    const s = await within(PATIENCE, line.next(), 'too slow'), said = JSON.parse(text(await whole(s, PATIENCE, () => s.all(FIRST))))
    const a = await within(PATIENCE * 2, hub(line.peer, { op: 'open', secret: typeof said.secret === 'string' ? said.secret.slice(0, 100) : null, name: typeof said.name === 'string' ? said.name.slice(0, 200) : '' }), 'too slow')
    await whole(s, PATIENCE, async () => { await s.write(bytes(a)); s.end() })
    proven = a?.ok === true
  } catch { /* thrown out below */ } finally { unproven-- }
  if (proven) return void keep(line)
  knocked()
  setTimeout(() => line?.close('no'), 200)
}

// --- this hub asks. `open` goes with the first question of a line: the secret of a link, or nothing for one that knows this key.
async function reach(to, first) {
  const line = await within(REACHED, road.dial(to), 'away')
  const a = await within(PATIENCE * 3, ask(line, first, FIRST), 'away').catch((e) => { line.close('no'); throw e })
  if (a?.ok !== true) { line.close('no'); throw Object.assign(new Error('refused'), { a }) }
  return Object.assign(keep(line), { said: a })
}
// The line itself notices only after most of a minute that nobody is there any more: that computer is off, or began anew. So while
// answers are out, it is asked every few seconds whether it stands: once for all of them, as only so many are heard together.
function watch(l) {
  l.dead ??= (async () => {
    for (;;) {
      await new Promise((r) => setTimeout(r, SILENT).unref())
      if (!l.out) { l.dead = null; return new Promise(() => {}) }
      // On a slow line it waits behind a long answer: as long as that comes in, somebody is there.
      for (const there = ask(l.line, { op: 'there' }, FIRST); ; ) try { await within(SILENT, there, 'dead'); break } catch (e) { if (e.message !== 'dead' || performance.now() - came > SILENT) throw e }
    }
  })()
  // Nobody answers on it any more: that ends the line, and not that one answer was late.
  l.dead.catch(() => l.line.close('no'))
  return l.dead
}
heard.ask = async ({ n, to, first, q }) => {
  let l
  try {
    l = lines.get(to)
    if (!l) {
      if (!coming.has(to)) coming.set(to, reach(to, { secret: first?.secret ?? null, name: first?.name ?? '' }).finally(() => coming.delete(to)))
      l = await coming.get(to)
    }
    if (!q) return tell({ t: 'say', n, a: l.said ?? { ok: true } })
    // Fewer than are heard over there: asking whether the line stands needs room as well, and so does the word of a call, which
    // is one at a time and must not stand behind files that go slowly for it.
    if (q.op !== 'call' && l.out >= MINE) await new Promise((go) => l.turns.push(go))
    l.out++
    try { tell({ t: 'say', n, a: fits(await within(late(q), Promise.race([ask(l.line, q, ANSWER), watch(l)]), 'away')) }) } finally { if (--l.out < MINE) l.turns.shift()?.() }
  } catch (e) {
    tell({ t: 'no', n, why: e.message === 'refused' ? 'refused' : 'away', ...(e.a && { a: e.a }) })
  }
}
// Of two that were dialled at once the other one ends as well.
heard.drop = ({ to }) => { const l = lines.get(to); lines.delete(to); for (const line of every) if (line.peer === to) line.close('bye'); if (l) tell({ t: 'line', with: to, open: false }) }
