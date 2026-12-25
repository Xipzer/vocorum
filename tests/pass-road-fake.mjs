// Stands in for the road of a pass (pass-door.mjs): the same calls over the same line to a relay, which passes sealed text on by
// name (fakeRelay in pass-kit.ts). It runs a piece of WebAssembly first, as the real one is one.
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
  const lineOf = (peer, c, mine) => {
    const asked = queue(), waits = new Map(); let over, n = 0, closed = false; const ended = new Promise((r) => (over = r))
    const l = { peer, closed: () => ended, next: () => (closed ? Promise.resolve(null) : asked.next()), end() { if (closed) return; closed = true; lines.delete(peer + c); for (const w of waits.values()) w.no(new Error('closed')); asked.push(null); over() },
      close(why) { if (!closed) tell(peer, { k: 'close', c, why }); l.end() },
      ask: (b, max) => new Promise((ok, no) => { if (closed) return no(new Error('closed')); waits.set(++n, { ok, no, max }); tell(peer, { k: 'ask', c, n, b: Buffer.from(b).toString('base64') }) }),
      take(m) {
        if (m.k === 'close') return l.end()
        const b = Buffer.from(m.b ?? '', 'base64')
        if (m.k === 'ask') return asked.push({ read: async (max) => { if (b.length > max) throw new Error('too long'); return b }, answer: async (a) => tell(peer, { k: 'say', c, n: m.n, b: Buffer.from(a).toString('base64') }) })
        const w = waits.get(m.n); waits.delete(m.n); if (w) b.length > w.max ? w.no(new Error('too long')) : w.ok(b)
      } }
    if (mine) lines.set(peer + c, l)
    return l
  }
  const take = (from, m) => {
    if (m.k === 'dial') return knocks.push({ refuse: () => tell(from, { k: 'close', c: m.c }), accept: async () => { const l = lineOf(from, m.c, true); tell(from, { k: 'yes', c: m.c }); return l } })
    const l = lines.get(from + m.c); if (!l) return
    m.k === 'yes' ? l.yes?.() : l.take(m)
  }
  dial()
  return { id, online: () => isUp, next: () => knocks.next(), async dial(to) { await isUp; const l = lineOf(to, crypto.randomUUID(), true); await new Promise((ok, no) => { l.yes = ok; l.closed().then(() => no(new Error('closed'))); tell(to, { k: 'dial', c: [...lines].find(([, x]) => x === l)[0].slice(to.length) }) }); return l } }
}
