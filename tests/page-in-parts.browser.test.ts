// A page an agent published, on a weak line (R227): it was one file with ten films in it, 33 MB that had to be there to its
// last byte before the first word showed, and a line busy with it was taken for a page that is not there. Now it is shown
// from its first words on, its films are asked for when they are played, the chat beside it reads on, a break is waited
// out, and what was opened once is there at once.
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Frame, Page, Request } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { IOS_APP_FEATURES, behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'
import { slowLine, type SlowLine } from './slow-line.ts'

const IPAD = { width: 1180, height: 820 }
const WEAK = { rate: 250_000, delay: 300, loss: 0.01 }
let f: Fold, work: ThreadChannel, photo: string, own: string
const table = `<!doctype html><title>Table</title><body><h1>All rows</h1><table>${Array.from({ length: 12_000 }, (_, i) => `<tr><td>Row ${i}</td><td>${(i * 7919) % 10_007} messages in ${(i * 31) % 97} threads</td></tr>`).join('')}</table><h2>No more rows</h2>`
const film = Buffer.concat([Buffer.from([0, 0, 0, 32]), Buffer.from('ftypisom'), crypto.randomBytes(3_000_000)])
const plays = (() => {
  try {
    return execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=15,noise=alls=60:allf=t', '-t', '3', '-c:v', 'libvpx', '-b:v', '1500k', '-f', 'webm', '-'], { maxBuffer: 1 << 25 })
  } catch { return null }
})()

// As agents write them: pictures as text in a script, films as text in blocks of their own at the end, made a Blob of.
const clips = (title: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="background:#1b2430;color:#fff"><h1>${title}</h1><div id="covers"></div><video id="v" playsinline></video><p id="told"></p>
<script type="module">
const COVERS = { one: "${photo}", two: "${photo}" }
for (const [n, src] of Object.entries(COVERS)) { const i = new Image(); i.alt = n; i.src = src; i.width = 300; i.onclick = () => play(n); covers.append(i) }
async function play(n) {
  const b = atob(document.querySelector('script[data-m="' + n + '"]').textContent), a = new Uint8Array(b.length)
  for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i)
  const u = URL.createObjectURL(new Blob([a], { type: 'video/mp4' }))
  v.src = u
  told.textContent = u
}
</script>
<script type="text/plain" data-m="one">${film.toString('base64')}</script>
<script type="text/plain" data-m="two">${Buffer.concat([film, film, film]).toString('base64')}</script></body>`

const put = async (id: string, body: string) => {
  const r = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': id }, body })
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
}
beforeAll(async () => {
  if (!ready || !behaviour) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Ten clips' })
  for (let i = 0; i < 200; i++) await work.send(`Take ${i}. ${'Words. '.repeat(20)}`)
  await waitFor(() => f.hub.sessions.summaryOf(work.id)?.machine)
  const { default: sharp } = await import('sharp')
  // Noise, so that it is as large as a photo is.
  const noise = await sharp(crypto.randomBytes(400 * 300 * 3), { raw: { width: 400, height: 300, channels: 3 } }).jpeg({ quality: 60 }).toBuffer()
  photo = `data:image/jpeg;base64,${noise.toString('base64')}`
  await put('clips', clips('Clips'))
  const long = (lines: number) => `<!doctype html><title>Long</title><body><h1>Its first words</h1>${Array.from({ length: lines }, () => `<p>${crypto.randomBytes(3000).toString('hex')}</p>`).join('')}<h2>Its last words</h2>`
  own = long(200)
  await put('long', own)
  await put('longer', long(600))
  await put('table', table)
  if (plays) await put('films', `<!doctype html><title>Films</title><body><h1>Films</h1><button onclick="go()">Play the first</button><video id="a" width="200"></video><video id="b" width="200" controls src="data:video/webm;base64,${plays.toString('base64')}"></video><p id="told"></p>
<script>async function go() { const u = URL.createObjectURL(new Blob([Uint8Array.from(atob(document.getElementById('f').textContent), (c) => c.charCodeAt(0))], { type: 'video/webm' })); a.src = u; a.play().then(() => { told.textContent = 'plays' }, (e) => { told.textContent = e.name }) }</script>
<script type="text/plain" id="f">${Buffer.concat([plays, Buffer.from([0xec, 0x81, 0])]).toString('base64')}</script>`)
}, 120_000)
afterAll(async () => { await f?.stop() })

/** An iPad on `line`: everything it asks, also what its frames ask, goes over the one weak line. */
async function onLine(line: SlowLine, item?: string) {
  const origin = `http://localhost:${line.port}`
  f.hub.options.config.publicUrl = origin
  const p = await f.page(IPAD, {}, { touch: true })
  await p.goto(`${origin}/#/c/${work.id}`)
  await p.locator('.message', { hasText: 'Take 199' }).waitFor()
  line.weak()
  if (item) await open(p, item)
  return p
}
const open = (p: Page, item: string) => p.evaluate((to) => { location.hash = to }, `#/c/${work.id}?w=${item}`)
const page = (p: Page) => p.frameLocator('.wsp-frame')
const inside = async (p: Page) => (await (await p.waitForSelector('.wsp-frame')).contentFrame()) as Frame

test.skipIf(!behaviour)('on a weak line its first words and pictures are there in two seconds, and the chat beside it reads on', async () => {
  const line = await slowLine(f.hub.port, WEAK)
  const p = await onLine(line)
  try {
    // The clock also counts how busy this computer is. What the line does is counted: how many times the way there and back
    // one after another, and how much is carried.
    const before = line.sent(), ended: number[] = [], began = new Map<Request, number>()
    let nth = 0
    const mine = (r: Request) => /\/workspace$|clips\.html/.test(new URL(r.url()).pathname)
    p.on('request', (r) => { if (mine(r)) began.set(r, 1 + Math.max(0, ...ended)) })
    p.on('requestfinished', (r) => { if (mine(r)) ended.push(began.get(r)!) })
    p.on('request', (r) => { if (/clips\.html\/\d+$/.test(new URL(r.url()).pathname)) nth ||= began.get(r)! })
    await open(p, 'clips')
    await page(p).getByRole('heading', { name: 'Clips' }).waitFor()
    await expect.poll(async () => (await inside(p)).evaluate(() => [...document.images].filter((i) => i.naturalWidth).length), { interval: 30, timeout: 10_000 }).toBeGreaterThan(0)
    const carried = line.sent() - before
    expect(nth, 'the list, the words, the picture').toBe(3)
    expect(nth * WEAK.delay + carried / WEAK.rate * 1000, 'first picture, ms on the line').toBeLessThan(1700)
    // WebKit on this machine ends a page that asks for a film.
    if (engine === 'webkit') return
    // A film is asked for when it is played, by the page's own link, and only then.
    const asked = p.waitForRequest((r) => /\/w\/\d+\/clips\.html\/\d+\?/.test(r.url()) && r.resourceType() === 'media')
    await page(p).getByAltText('one').click()
    await asked
    // Older messages come while the film is on its way.
    const top = Date.now()
    await expect.poll(async () => {
      await p.locator('.app > .chat .messages').evaluate((el) => { el.scrollTop = 0 })
      return p.locator('.message', { hasText: 'Take 0.' }).count()
    }, { interval: 100, timeout: 15_000 }).toBe(1)
    expect(Date.now() - top, 'the whole history, page by page').toBeLessThan(8000)
    expect(await p.locator('.wsp-frame').evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
  } finally { await p.context().close(); await line.stop() }
}, 60_000)

test.skipIf(!behaviour)('the next part of a page lets a small question go first, and one never answered does not stop it', async () => {
  const line = await slowLine(f.hub.port, WEAK)
  const p = await onLine(line, 'longer')
  const parts: number[] = []
  try {
    await p.locator('.wsp-coming').getByText(/Loading the page, \d+%/).waitFor()
    p.on('request', (r) => { if (r.url().includes('page=1')) parts.push(Date.now()) })
    // A message he sends. Older ones may all be here before the line gets weak: then nothing asks for them.
    let sent = 0
    await p.route(/\/messages$/, (r) => { if (r.request().method() === 'POST') sent ||= Date.now(); else void r.continue() })
    await p.locator('.app > .chat .composer textarea').fill('Goes first')
    await p.keyboard.press('Enter')
    await expect.poll(() => sent, { timeout: 15_000 }).toBeGreaterThan(0)
    await page(p).getByText('Its last words').waitFor({ timeout: 40_000 })
    // What was on its way comes in; no more is asked for as long as the question may still be answered.
    const after = parts.filter((at) => at > sent)
    expect(after[0]! - sent).toBeGreaterThan(2200)
    // It has had its turn: the parts after those do not wait for it again.
    const gaps = after.slice(1).map((at, i) => at - after[i]!)
    expect(gaps.length).toBeGreaterThan(1)
    expect(Math.max(...gaps), `ms between the parts: ${gaps}`).toBeLessThan(2600)
  } finally { await p.context().close(); await line.stop() }
}, 60_000)

test.skipIf(!behaviour)('a long page shows its beginning, says how far it is, and goes on after a break where it was', async () => {
  const line = await slowLine(f.hub.port, WEAK)
  const p = await onLine(line, 'long')
  const asked: string[] = []
  p.on('request', (r) => { if (r.url().includes('page=1')) asked.push(/packed=(\d+-\d+)/.exec(r.url())![1]!) })
  const coming = p.locator('.wsp-coming')
  try {
    await page(p).getByText('Its first words').waitFor()
    await coming.getByText(/Loading the page, \d+%/).waitFor()
    line.cut()
    await coming.getByText(/Waiting for connection, \d+%/).waitFor()
    // What is here stays in sight, and nothing is called lost.
    expect(await page(p).getByText('Its first words').isVisible()).toBe(true)
    expect(await p.locator('.workspace-pop').getByRole('alert').count()).toBe(0)
    const here = Number(/(\d+)%/.exec(await coming.innerText())![1])
    expect(here).toBeGreaterThan(0)
    asked.length = 0
    line.mend()
    await page(p).getByText('Its last words').waitFor({ timeout: 20_000 })
    await coming.waitFor({ state: 'detached' })
    // No part is more than the line carries in about a second, so what else is asked has its turn. (Its digits go packed, in half their size.)
    for (const range of asked) {
      const [from, to] = /(\d+)-(\d+)/.exec(range)!.slice(1).map(Number) as [number, number]
      expect(to - from, range).toBeLessThan(WEAK.rate * 2.2)
    }
    const first = Math.min(...asked.map((range) => Number(range.split('-')[0])))
    expect(first / own.length * 100, 'goes on where it was').toBeGreaterThan(here - 1)
    expect(await (await inside(p)).evaluate(() => document.body.textContent!.length)).toBe(own.replace(/^.*?<body>/s, '').replace(/<[^>]*>/g, '').length)
  } finally { await p.context().close(); await line.stop() }
}, 60_000)

test.skipIf(!behaviour)('the words of a long page cross the line packed', async () => {
  const line = await slowLine(f.hub.port, WEAK)
  const p = await onLine(line)
  const came: Array<Promise<number>> = []
  p.on('response', (r) => { if (r.url().includes('page=1')) came.push(r.headerValue('content-length').then(Number)) })
  try {
    await open(p, 'table')
    await page(p).getByText('No more rows').waitFor({ timeout: 20_000 })
    expect(await (await inside(p)).evaluate(() => document.querySelectorAll('tr').length)).toBe(12_000)
    const bytes = (await Promise.all(came)).reduce((a, b) => a + b, 0)
    expect(bytes).toBeGreaterThan(0)
    expect(bytes).toBeLessThan(table.length / 4)
  } finally { await p.context().close(); await line.stop() }
}, 60_000)

// A browser cuts a range that is asked for out of the answer it kept, and what it had kept of a text is packed: from the second
// look on, the text was not one.
for (const app of [false, true]) test.skipIf(!behaviour)(`a text is the same on the second look, when the browser has kept it${app ? ', in the app' : ''}`, async () => {
  const last = 'The last boat goes at ten.', sent = await work.send({ files: [{ name: 'kept.md', attachment: Buffer.from(`# Kept\n\n${'The harbour opens at six. '.repeat(5000)}\n\n${last}`) }] })
  const p = await f.page(IPAD, {}, { touch: true, ios: app })
  try {
    const words: string[] = []
    for (let look = 0; look < 2; look++) {
      await f.go(p, `#/c/${work.id}`)
      await p.locator('.message').last().waitFor()
      await p.evaluate((attachment) => { window.dispatchEvent(new CustomEvent('vocorum:workspace-open', { detail: { attachment } })) }, sent.attachments.first()!.id)
      await p.locator('.workspace-pop .look-doc').getByText(last).waitFor()
      words.push(await p.locator('.workspace-pop .look-doc').innerText())
      await p.reload()
    }
    expect(words[1]).toBe(words[0])
  } finally { await p.context().close() }
}, 60_000)

// In the iPhone, iPad and Mac app a film cannot be played from its address: the app fetches it and hands it over,
// until it is a version that answers for a page's films itself.
for (const [where, app, able] of [['in a browser', false, false], ['in the iPad app', true, false], ['in an iPad app that answers for films', true, true]] as const) {
  test.skipIf(!behaviour || !plays || engine === 'webkit')(`${where} a film of the page plays, by the page's own button and by its address`, async () => {
    const line = await slowLine(f.hub.port, WEAK)
    f.hub.options.config.publicUrl = `http://localhost:${line.port}`
    const p = await f.page(IPAD, {}, { touch: true, ios: able ? [...IOS_APP_FEATURES, 'workspace-films'] : app })
    // The app's own scheme, which this browser does not have, is the hub's address here.
    if (app) await p.addInitScript(() => {
      const own = Element.prototype.setAttribute
      Element.prototype.setAttribute = function (name, value) { own.call(this, name, this instanceof HTMLIFrameElement && name === 'src' ? value.replace('hubws://localhost', location.origin) : value) }
    })
    const direct: string[] = []
    p.on('request', (r) => { if (r.resourceType() === 'media' && !r.url().startsWith('blob:')) direct.push(r.url()) })
    try {
      await p.goto(`http://localhost:${line.port}/#/c/${work.id}`)
      await p.locator('.message', { hasText: 'Take 199' }).waitFor()
      line.weak()
      await open(p, 'films')
      await page(p).getByRole('button', { name: 'Play the first' }).click()
      if (app && !able) await p.locator('.wsp-coming', { hasText: /Loading the film/ }).waitFor()
      const state = () => inside(p).then((frame) => frame.evaluate(() => [...document.querySelectorAll('video')].map((v) => [v.currentSrc.startsWith('blob:'), v.videoWidth, v.currentTime > 0])))
      await expect.poll(state, { timeout: 25_000 }).toEqual([[app && !able, 320, true], [app && !able, 320, false]])
      expect(await page(p).locator('#told').innerText()).toBe('plays')
      expect(direct.length > 0).toBe(!app || able)
      await p.locator('.wsp-coming').waitFor({ state: 'detached' })
    } finally { await p.context().close(); await line.stop() }
  }, 60_000)
}

test.skipIf(!behaviour || !plays || engine === 'webkit')('a film that a break stopped goes on where it was, by itself', async () => {
  const line = await slowLine(f.hub.port, { ...WEAK, rate: 100_000 })
  const p = await onLine(line, 'films')
  try {
    await page(p).getByRole('button', { name: 'Play the first' }).click()
    const film = () => inside(p).then((frame) => frame.evaluate(() => { const v = document.querySelector('video')!; return { at: v.currentTime, broke: !!v.error, ended: v.ended } }))
    await expect.poll(async () => (await film()).at, { timeout: 20_000 }).toBeGreaterThan(0.3)
    // The browser asks again by itself, and gives the film up at a wrong answer.
    let down = true
    await p.route(/\/w\/\d+\/films\.html\/\d+\?/, (r) => (down ? r.fulfill({ status: 503 }) : r.fallback()))
    line.cut()
    line.mend()
    await expect.poll(async () => (await film()).broke, { interval: 30, timeout: 20_000 }).toBe(true)
    down = false
    await expect.poll(async () => (await film()).ended, { timeout: 30_000 }).toBe(true)
  } finally { await p.context().close(); await line.stop() }
}, 90_000)

test.skipIf(!behaviour)('a page seen once is there at once the next time, also after the app was started anew', async () => {
  const line = await slowLine(f.hub.port, WEAK)
  const p = await onLine(line, 'long')
  try {
    await page(p).getByText('Its last words').waitFor({ timeout: 20_000 })
    await p.waitForTimeout(500)
    let asked = 0
    p.on('request', (r) => { if (r.url().includes('page=1')) asked++ })
    // Its own files the app reads anew; the page it does not.
    line.good()
    await p.goto('about:blank')
    await p.goto(`http://localhost:${line.port}/#/c/${work.id}?w=long`)
    await page(p).getByText('Its last words').waitFor()
    expect(asked).toBe(0)
  } finally { await p.context().close(); await line.stop() }
}, 60_000)

// Four pages written by hand, each behind 400 KB of its own that is drawn nowhere.
function pdf() {
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n')], at: number[] = []
  const add = (n: number, body: Buffer | string) => { at[n] = parts.reduce((sum, b) => sum + b.length, 0); parts.push(Buffer.from(`${n} 0 obj\n`), Buffer.from(body), Buffer.from('\nendobj\n')) }
  add(1, '<< /Type /Catalog /Pages 2 0 R >>')
  add(2, '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R 6 0 R] /Count 4 >>')
  for (let n = 3; n < 7; n++) {
    add(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents ${n + 4} 0 R >>`)
    const words = Buffer.concat([Buffer.from('1 0 0 rg 40 40 200 300 re f\n%'), Buffer.from(crypto.randomBytes(200_000).toString('hex'))])
    add(n + 4, Buffer.concat([Buffer.from(`<< /Length ${words.length} >>\nstream\n`), words, Buffer.from('\nendstream')]))
  }
  const end = parts.reduce((sum, b) => sum + b.length, 0)
  return Buffer.concat([...parts, Buffer.from(`xref\n0 11\n0000000000 65535 f \n${at.slice(1).map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 11 /Root 1 0 R >>\nstartxref\n${end}\n%%EOF\n`)])
}
const noise = () => {
  try { return execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=900x600,noise=alls=100:allf=t', '-frames:v', '1', '-f', 'image2', '-c:v', 'png', '-'], { maxBuffer: 1 << 25 }) } catch { return null }
}
test.skipIf(!behaviour)('a picture, a text and a PDF go on after a break, each by itself, and none is called lost', async () => {
  const line = await slowLine(f.hub.port, WEAK)
  f.hub.options.config.publicUrl = `http://localhost:${line.port}`
  const picture = noise(), long = `# Long\n\n${'Words and words. '.repeat(60_000)}`
  const sent = await work.send({ files: [...(picture ? [{ name: 'noise.png', attachment: picture }] : []), { name: 'long.md', attachment: Buffer.from(long) }, { name: 'pages.pdf', attachment: pdf() }] })
  const id = (name: string) => sent.attachments.find((a) => a.name === name)!.id
  const p = await onLine(line)
  const pop = p.locator('.workspace-pop')
  const look = async (name: string, there: string) => {
    line.good()
    if (await pop.count()) { await p.keyboard.press('Escape'); await pop.waitFor({ state: 'detached' }) }
    line.weak()
    // What reads a PDF is on the device already, as his is: only the file is on the line.
    const middle = name.endsWith('.pdf') ? p.waitForRequest((r) => /pages\.pdf/.test(r.url()) && !/=0-/.test(r.headers()['range'] ?? ''), { timeout: 30_000 }) : p.waitForTimeout(1200)
    await p.evaluate((attachment) => { window.dispatchEvent(new CustomEvent('vocorum:workspace-open', { detail: { attachment } })) }, id(name))
    await middle
    line.cut()
    await pop.locator('.wsp-coming', { hasText: 'Waiting for connection' }).waitFor({ timeout: 40_000 })
    expect(await pop.getByRole('alert').count(), name).toBe(0)
    line.mend()
    await pop.locator(there).first().waitFor({ timeout: 25_000 })
    await pop.locator('.wsp-coming').waitFor({ state: 'detached' })
  }
  try {
    if (picture) await look('noise.png', 'img.look-image:not([data-arriving])')
    await look('long.md', '.look-doc h1')
    await look('pages.pdf', '.pdf-pages img')
  } finally { await p.context().close(); await line.stop() }
}, 170_000)
