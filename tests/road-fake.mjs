// Stands in for the road between two hubs (src/road/road.mjs): the same calls over the same line to a relay, which passes sealed
// text on by name (fakeRelay in pass-kit.ts). It runs a piece of WebAssembly first, as the real one is one.
import crypto from 'node:crypto'
new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127, 3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 0, 10, 6, 1, 4, 0, 65, 42, 11]))
const K = crypto.createHash('sha256').update('made up').digest()
const seal = (o) => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', K, iv); return Buffer.concat([iv, c.update(JSON.stringify(o)), c.final(), c.getAuthTag()]).toString('base64') }
const unseal = (s) => { const b = Buffer.from(s, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', K, b.subarray(0, 12)); d.setAuthTag(b.subarray(-16)); return JSON.parse(Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString()) }
const queue = () => { const has = [], wants = []; return { push: (x) => (wants.length ? wants.shift()(x) : has.push(x)), next: () => (has.length ? Promise.resolve(has.shift()) : new Promise((r) => wants.push(r))) } }

export async function open({ key, relay }) {
  // As the real one does before it takes a relay.
  if (!(await fetch(new Request(new URL('/ping', relay)))).ok || (await fetch('https://example.com/ping').then(() => true, () => false))) throw new Error('the relay’s /ping is answered here, and nothing else')
  const id = crypto.createHash('sha256').update(key).digest('hex'), lines = new Map(), knocks = queue()
  let ws, up, isUp = new Promise((r) => (up = r))
  // As the real one: the relay speaks first, and it is listened to only some moments after the line has opened.
  const dial = () => { ws = new WebSocket(new URL('/relay', relay.replace(/^http/, 'ws')), ['iroh-relay-v1']); ws.binaryType = 'arraybuffer'; ws.onopen = async () => { for (let i = 0; i < 9; i++) await null; ws.onmessage = heard }; ws.onclose = () => { for (const l of lines.values()) l.end(); setTimeout(dial, 200) }; const heard = (e) => { const m = JSON.parse(Buffer.from(e.data).toString()); m.hi ? ws.send(JSON.stringify({ me: id })) : m.up ? up() : take(m.from, unseal(m.body)) } }
  const tell = (to, o) => ws.send(JSON.stringify({ to, body: seal(o) }))
  const lineOf = (peer, c) => {
    const opened = queue(), streams = new Map(); let over, n = 0, closed = false; const ended = new Promise((r) => (over = r))
    // `s`: a stream's number, with its maker's side.
    const stream = (s) => {
      const came = queue(), taken = new Set(); let wrote = false
      const one = (way) => { if (taken.has(way)) throw new Error('busy or ended'); taken.add(way); return () => taken.delete(way) }
      const part = async () => { const p = await came.next(); if (p === false) throw new Error('closed'); return p }
      const it = {
        came, async write(b) { const free = one('w'); if (closed) throw new Error('closed'); wrote = true; for (let i = 0; i < b.length; i += 200_000) tell(peer, { k: 'part', c, s, b: Buffer.from(b.subarray(i, i + 200_000)).toString('base64') }); await null; free() },
        cut() { taken.add('w').add('r'); came.push(false); if (!closed) tell(peer, { k: 'part', c, s, cut: true }) },
        end() { one('w'); if (!wrote && closed) throw new Error('closed'); tell(peer, { k: 'part', c, s, end: true }) },
        async some() { const free = one('r'), p = await part(); if (p) free(); return p ?? undefined },
        async all(max) { one('r'); const all = []; let size = 0; for (let p; (p = await part()); ) { size += p.length; if (size > max) throw new Error('too long'); all.push(p) } return Buffer.concat(all) },
      }
      streams.set(s, it)
      return it
    }
    const l = { peer, closed: () => ended, next: () => (closed ? Promise.resolve(undefined) : opened.next()),
      open: async () => { if (closed) throw new Error('closed'); return stream(`${id}${++n}`) },
      end() { if (closed) return; closed = true; lines.delete(peer + c); for (const s of streams.values()) s.came.push(false); opened.push(undefined); over() },
      close(why) { if (!closed) tell(peer, { k: 'close', c, why }); l.end() },
      take(m) {
        if (m.k === 'close') return l.end()
        if (!streams.has(m.s)) opened.push(stream(m.s))
        streams.get(m.s).came.push(m.cut ? false : m.end ? null : Buffer.from(m.b, 'base64'))
      } }
    lines.set(peer + c, l)
    return l
  }
  const take = (from, m) => {
    if (m.k === 'dial') return knocks.push({ refuse: () => tell(from, { k: 'close', c: m.c }), accept: async () => { const l = lineOf(from, m.c); tell(from, { k: 'yes', c: m.c }); return l } })
    const l = lines.get(from + m.c); if (!l) return
    m.k === 'yes' ? l.yes?.() : l.take(m)
  }
  dial()
  return { id, online: () => isUp, next: () => knocks.next(), async dial(to) { await isUp; const c = crypto.randomUUID(), l = lineOf(to, c); await new Promise((ok, no) => { l.yes = ok; l.closed().then(() => no(new Error('closed'))); tell(to, { k: 'dial', c }) }); return l } }
}
