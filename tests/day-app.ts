// A made-up web app of somebody's own, whole enough for a day of use: a list of a few hundred rows drawn from its data, a row's own
// page, a dialog, a long form, a map to drag, sound, files up and down, links of every kind and a sign-in at somebody else's.
// It is served as the hub serves a site: at another host than the page that shows it, with the relay's script and the hub's
// policy. Every request is written down, with what it cost.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { RELAY_SCRIPT } from './relay-script.ts'
import { SITE_POLICY } from '../src/workspace-sites.ts'

export const ROWS = 400
/** A second of a quiet tone, as many as asked for. */
function tone(seconds: number) {
  const rate = 8000, n = rate * seconds, out = Buffer.alloc(44 + n)
  out.write('RIFF', 0); out.writeUInt32LE(36 + n, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22)
  out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate, 28); out.writeUInt16LE(1, 32); out.writeUInt16LE(8, 34); out.write('data', 36); out.writeUInt32LE(n, 40)
  for (let i = 0; i < n; i++) out[44 + i] = 128 + Math.round(3 * Math.sin(i / 3))
  return out
}
const SOUND = tone(60)

const CSS = `*{box-sizing:border-box}body{margin:0;font:16px/1.4 sans-serif;background:#fff;color:#111}nav{position:sticky;top:0;display:flex;gap:16px;padding:12px 16px;background:#eef;z-index:1}
main{padding:16px}.row{display:block;padding:12px 0;border-bottom:1px solid #ddd;color:inherit;text-decoration:none}label{display:block;margin:12px 0}input,textarea,select{font:inherit;width:100%}input[type=checkbox]{width:auto}
canvas{display:block;width:100%;height:240px;background:#cde;touch-action:none}dialog{width:80%}.foot{position:fixed;left:0;right:0;bottom:0;padding:8px 16px calc(8px + env(safe-area-inset-bottom));background:#eef}`

// What makes the pages: one bundle, as such apps have, of about 300 kB. It draws only once its data is there.
const JS = `const $=(q)=>document.querySelector(q),main=$('main');
const list=async()=>{main.innerHTML='<p id=wait>Loading</p>';const rows=await(await fetch('/api/rows')).json();
main.innerHTML='<h1>Stalls</h1><input id=find placeholder="Find a stall"><button id=new>New stall</button><dialog id=ask><form method=dialog><label>Name <input id=name></label><button>Add</button></form></dialog><div id=rows></div>';
const draw=()=>{$('#rows').innerHTML=rows.filter((r)=>r.name.includes($('#find').value)).map((r)=>'<a class=row href="/row/'+r.id+'">'+r.name+'</a>').join('')};draw();$('#find').oninput=draw;$('#new').onclick=()=>$('#ask').showModal()};
const row=async(id)=>{const r=await(await fetch('/api/rows/'+id)).json();main.innerHTML='<h1>'+r.name+'</h1><p>'+r.text+'</p><button id=more>More</button><div id=sheet hidden><p>More about it</p></div>';$('#more').onclick=()=>{$('#sheet').hidden=!$('#sheet').hidden}};
const map=()=>{main.innerHTML='<h1>Map</h1><canvas width=600 height=480></canvas><p id=at>0,0</p>';const c=$('canvas');let x=0,y=0,down;const draw=()=>{const g=c.getContext('2d');g.clearRect(0,0,600,480);g.fillRect(290+x,230+y,20,20);$('#at').textContent=Math.round(x)+','+Math.round(y)};
c.onpointerdown=(e)=>{down=[e.clientX-x,e.clientY-y];c.setPointerCapture(e.pointerId)};c.onpointermove=(e)=>{if(down){x=e.clientX-down[0];y=e.clientY-down[1];draw()}};c.onpointerup=()=>{down=null};draw()};
const at=location.pathname;if(at==='/')list();else if(at.startsWith('/row/'))row(at.slice(5));else if(at==='/map')map();
addEventListener('keydown',(e)=>{if(e.key==='/'&&document.activeElement===document.body&&$('#find')){e.preventDefault();$('#find').focus()}});
//${'x'.repeat(300_000)}`

const page = (body = '', title = 'Harbour market') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><link rel="stylesheet" href="/app-1.css"></head><body><nav><a href="/">Stalls</a><a href="/form">Order</a><a href="/map">Map</a><a href="/links">Links</a><a href="/me">Me</a></nav><main>${body}</main><script src="/app-1.js"></script></body></html>`
const FORM = `<h1>Order</h1><form method="post" action="/order" enctype="multipart/form-data">
<label>Name <input name="who" autocomplete="name"></label><label>Mail <input name="mail" type="email" autocomplete="email"></label><label>Telephone <input name="tel" type="tel" autocomplete="tel"></label>
<label>Day <input name="day" type="date"></label><label>Time <input name="time" type="time"></label><label>Stall <select name="stall"><option>One</option><option>Two</option></select></label>
<label>What <textarea name="what" rows="6"></textarea></label><label>Paper <input name="paper" type="file"></label><label>How many <input name="many" type="number" inputmode="numeric"></label>
<label>Street <input name="street" autocomplete="street-address"></label><label>Town <input name="town"></label><label><input name="gift" type="checkbox"> Gift</label><label>Last word <input name="last"></label><button>Send the order</button></form>`

export type Asked = { at: number; how: string; path: string; out: number; from?: string }

export async function dayApp({ relay = true } = {}) {
  const asked: Asked[] = [], line = { latency: 0, bytesPerSecond: Infinity, free: 0 }, state = { on: true, slow: 0 }
  // One line for all that is asked of it, as a phone's is.
  const mines = new WeakMap<http.ServerResponse, Asked>()
  const give = async (res: http.ServerResponse, status: number, headers: http.OutgoingHttpHeaders, body: string | Buffer) => {
    const bytes = Buffer.from(body as string)
    await new Promise((done) => setTimeout(done, line.latency + state.slow))
    if (res.destroyed) return
    mines.get(res)!.out = bytes.length
    res.writeHead(status, { 'content-length': bytes.length, 'content-security-policy': SITE_POLICY, ...headers })
    if (line.bytesPerSecond === Infinity) return void res.end(bytes)
    for (let i = 0; i < bytes.length && !res.destroyed; i += 16_000) {
      const part = bytes.subarray(i, i + 16_000), from = Math.max(performance.now(), line.free)
      line.free = from + (part.length / line.bytesPerSecond) * 1000
      await new Promise((done) => setTimeout(done, line.free - performance.now()))
      res.write(part)
    }
    res.end()
  }
  const listen = (serve: http.RequestListener) => new Promise<http.Server>((done) => { const s = http.createServer(serve).listen(0, '127.0.0.1', () => done(s)) })
  const portOf = (s: http.Server) => (s.address() as AddressInfo).port
  // Somebody else's sign-in: it asks, and sends him back with a word. Most of them forbid to be shown in a frame.
  const other = await listen((req, res) => {
    const to = new URL(req.url!, 'http://x')
    asked.push({ at: Date.now(), how: req.method!, path: `other:${to.pathname}`, out: 0, ...(req.headers['sec-fetch-dest'] && { from: String(req.headers['sec-fetch-dest']) }) })
    res.writeHead(200, { 'content-type': 'text/html', ...(to.pathname === '/strict' && { 'x-frame-options': 'DENY' }) })
    res.end(`<!doctype html><title>Sign in</title><h1>Sign in elsewhere</h1><a id="yes" href="${to.searchParams.get('back') ?? '/'}">Yes, it is me</a>`)
  })
  const site = await listen(async (req, res) => {
    const to = new URL(req.url!, 'http://x'), p = to.pathname, how = req.method!, html = { 'content-type': 'text/html; charset=utf-8' }
    const mine: Asked = { at: Date.now(), how, path: req.url!, out: 0, ...(req.headers['sec-fetch-dest'] && { from: String(req.headers['sec-fetch-dest']) }) }
    asked.push(mine)
    mines.set(res, mine)
    // What the hub says of a site whose program does not run (workspace-sites.ts, fail).
    if (!state.on) {
      const page = req.headers['sec-fetch-mode'] === 'navigate', again = page && how === 'GET'
      return void res.writeHead(502, page ? { 'content-type': 'text/html', 'cache-control': 'no-store', ...(again && { refresh: '3' }) } : { 'content-type': 'text/plain' }).end(page ? '<!doctype html><h1>Nothing answers</h1>' : 'Nothing answers')
    }
    if (how === 'POST') { for await (const _ of req) { /* The whole of it. */ } }
    const framed = relay && req.headers['sec-fetch-dest'] === 'iframe'
    const doc = (body: string, more = {}, status = 200) => give(res, status, { ...html, 'cache-control': 'no-cache', ...more }, framed ? body.replace('<head>', `<head>${RELAY_SCRIPT}`) : body)
    const known = /(?:^|; )who=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
    const kept = { 'cache-control': 'public, max-age=31536000, immutable' }
    if (p === '/app-1.js') return give(res, 200, { 'content-type': 'text/javascript', ...kept }, JS)
    if (p === '/app-1.css') return give(res, 200, { 'content-type': 'text/css', ...kept }, CSS)
    if (p === '/api/rows') return give(res, 200, { 'content-type': 'application/json', 'cache-control': 'no-store' }, JSON.stringify(Array.from({ length: ROWS }, (_, i) => ({ id: i + 1, name: `Stall ${i + 1}`, text: 'Bread, cheese and what the sea gave today. '.repeat(3) }))))
    if (p.startsWith('/api/rows/')) return give(res, 200, { 'content-type': 'application/json' }, JSON.stringify({ name: `Stall ${p.slice(10)}`, text: 'Bread, cheese and what the sea gave today.' }))
    if (p === '/form') return doc(page(FORM))
    if (p === '/order') return doc(page('<h1>Thank you</h1>'))
    if (p === '/sound.wav') {
      const [, a, b] = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '') ?? [], from = Number(a ?? 0), end = Math.min(Number(b || SOUND.length - 1), SOUND.length - 1)
      return give(res, a ? 206 : 200, { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', ...(a && { 'content-range': `bytes ${from}-${end}/${SOUND.length}` }) }, SOUND.subarray(from, end + 1))
    }
    if (p === '/sound') return doc(page('<h1>Sound</h1><audio id="play" src="/sound.wav" controls></audio>'))
    if (p === '/list.csv') return give(res, 200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="stalls.csv"' }, 'name\nStall 1\n')
    if (p === '/links') {
      const back = `http://127.0.0.1:${portOf(site)}/back?word=yes`
      return doc(page(`<h1>Links</h1>${[['own', '/row/7', ''], ['outside', `http://127.0.0.1:${portOf(other)}/plain`, ''], ['window', `http://127.0.0.1:${portOf(other)}/plain`, 'target="_blank"'], ['file', '/list.csv', ''], ['mail', 'mailto:sam@example.com', ''], ['call', 'tel:+15550100', ''],
        ['signin', `http://127.0.0.1:${portOf(other)}/ask?back=${encodeURIComponent(back)}`, ''], ['strict', `http://127.0.0.1:${portOf(other)}/strict?back=${encodeURIComponent(back)}`, '']].map(([id, href, more]) => `<p><a id="${id}" href="${href}" ${more}>${id}</a></p>`).join('')}
<p><button id="made">Save what I made</button></p><script>made.onclick=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['made here']));a.download='made.txt';a.click()}</script>`))
    }
    // A page without the relay's script, as the hub's own are.
    if (p === '/silent') return give(res, 200, html, '<!doctype html><h1>Another place</h1>')
    if (p === '/back') return doc('', { 'set-cookie': 'who=Sam; Path=/; Max-Age=86400; HttpOnly; SameSite=Lax', location: '/me' }, 302)
    if (p === '/login') return doc('', { 'set-cookie': `who=Sam; Path=/; Max-Age=86400; HttpOnly${to.searchParams.has('open') ? '; SameSite=None; Secure' : '; SameSite=Lax'}`, location: '/me' }, 302)
    if (p === '/me') return doc(page(`<h1 id="who">${known ? `You are ${known}` : 'Nobody is signed in'}</h1><form method="post" action="/login"><label>Name <input name="user" autocomplete="username"></label><label>Password <input name="word" type="password" autocomplete="current-password"></label><label>Code <input name="code" inputmode="numeric" autocomplete="one-time-code"></label><button>Sign in</button></form>`))
    return doc(page())
  })
  return {
    url: `http://127.0.0.1:${portOf(site)}`, other: `http://127.0.0.1:${portOf(other)}`, port: portOf(site), asked, state,
    /** The line to it: 2 Mbit/s and 150 ms is a phone in a poor place. */
    weak: (on: boolean) => Object.assign(line, on ? { latency: 150, bytesPerSecond: 250_000 } : { latency: 0, bytesPerSecond: Infinity }),
    stop: () => { for (const s of [site, other]) { s.closeAllConnections(); s.close() } },
  }
}
