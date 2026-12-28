// The iPhone app's photo bridge, run in the iOS Simulator on a Mac reached over SSH.
//
//   node --import tsx tests/apps-e2e/ios-sim.ts [--mac mac] [--app '~/vocorum-staging.noindex/ios-sim/Vocorum.app'] [--keep]
//
// A throwaway hub runs here; its two ports are forwarded to the Mac's loopback, which the
// Simulator shares. On the Mac a simulator made for this run gets three known files in its photo
// library (a PNG, a HEIC, a video) and the app, built for the Simulator. The Simulator has no
// WebDriver, so the app is launched with a script that the page runs (a hook that exists only in
// Simulator builds, see apps/desktop/src-tauri/src/lib.rs) and that posts what it saw. The
// simulator is deleted afterwards. Nothing opens on the Mac's screen.

import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { throwawayHub } from './hub.ts'
import { matchesHomeIcons } from './ios-icons.ts'
import { frameProbe, judgeProbe, publishProbe } from './workspace-probe.ts'
import { SIM_INSTALL } from './sim-install.ts'

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1]! : fallback
}
const mac = arg('mac', 'mac')
const app = arg('app', '~/vocorum-staging.noindex/ios-sim/Vocorum.app')
// Before a hub takes a folder of its own, which goes with the run (tests/run-tmp.ts).
const reportFile = arg('report', path.join(os.tmpdir(), 'vocorum-ios-sim-report.json'))
const keep = process.argv.includes('--keep')
const BUNDLE = 'dev.xipz.vocorum'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const ssh = (script: string) => execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', mac, '/bin/bash', '-s'], { input: `set -euo pipefail\n${SIM_INSTALL}\n${script}\n`, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const sha = (data: Buffer) => crypto.createHash('sha256').update(data).digest('hex')

let failed = 0
function check(name: string, ok: boolean, detail = '') {
  if (!ok) failed++
  console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`)
}

// The muted preview of a library video (feature photos-video, GET|HEAD /app/photos/video/<id>), as
// the page would use it: fetch, byte ranges, and a <video muted> that plays and seeks.
const videoProbe = `async (recent) => {
  const ov = {}
  try {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    const small = recent.find((i) => i.name === 'vocorum-test-video.mp4'), wide = recent.find((i) => i.name === 'preview-source.mp4'), photo = recent.find((i) => i.name === 'vocorum-test-png.png')
    const V = (id) => '/app/photos/video/' + encodeURIComponent(id)
    const ask = (url, init = {}) => fetch(url, { cache: 'no-store', ...init })
    ov.ids = { small: small?.id, wide: wide?.id }
    ov.headFirst = (await ask(V(wide.id), { method: 'HEAD' })).status
    const waiting = ask(V(wide.id)).then((r) => r.status, (e) => String(e))
    await wait(50)
    ov.headOther = (await ask(V(small.id), { method: 'HEAD' })).status
    ov.stoppedWait = await waiting
    const both = await Promise.all([ask(V(small.id)), ask(V(small.id))])
    ov.shared = await Promise.all(both.map(async (r) => ({ status: r.status, bytes: (await r.arrayBuffer()).byteLength, total: Number((r.headers.get('content-range') ?? '/').split('/')[1]) || null })))
    const head = await ask(V(small.id), { method: 'HEAD' })
    ov.headReady = { status: head.status, length: head.headers.get('content-length') }
    const mp4 = (b) => {
      const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
      const text = (at) => String.fromCharCode(...b.slice(at, at + 4))
      const boxes = (from, to) => { const out = []; let at = from; while (at + 8 <= to) { let size = dv.getUint32(at), head = 8; if (size === 1) { size = Number(dv.getBigUint64(at + 8)); head = 16 } else if (size === 0) size = to - at; if (size < head) break; out.push({ type: text(at + 4), at, start: at + head, end: at + size }); at += size } return out }
      const child = (box, type) => boxes(box.start, box.end).find((x) => x.type === type)
      const top = boxes(0, b.length), moov = top.find((x) => x.type === 'moov')
      if (!moov) return { top: top.map((x) => x.type).join(','), tracks: [] }
      const tracks = boxes(moov.start, moov.end).filter((x) => x.type === 'trak').map((trak) => {
        const tkhd = child(trak, 'tkhd'), mdia = child(trak, 'mdia'), hdlr = child(mdia, 'hdlr'), stsd = child(child(child(mdia, 'minf'), 'stbl'), 'stsd')
        return { handler: text(hdlr.start + 8), codec: text(stsd.start + 12), width: dv.getUint32(tkhd.end - 8) / 65536, height: dv.getUint32(tkhd.end - 4) / 65536 }
      })
      return { top: top.map((x) => x.type).join(','), tracks }
    }
    ov.files = {}
    for (const item of [small, wide]) {
      const r = await ask(V(item.id))
      const parts = [new Uint8Array(await r.arrayBuffer())]
      const total = r.status === 206 ? Number(r.headers.get('content-range').split('/')[1]) : parts[0].length
      for (let at = parts[0].length; at < total; ) { const p = new Uint8Array(await (await ask(V(item.id), { headers: { range: 'bytes=' + at + '-' } })).arrayBuffer()); if (!p.length) break; parts.push(p); at += p.length }
      const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { all.set(p, at); at += p.length }
      ov.files[item.name] = { status: r.status, type: r.headers.get('content-type'), accept: r.headers.get('accept-ranges'), cache: r.headers.get('cache-control'), total, bytes: all.length, ...mp4(all) }
      if (item === wide) {
        const sameAs = async (range, from, to) => { const p = await ask(V(item.id), { headers: { range } }); const b = new Uint8Array(await p.arrayBuffer()); return { status: p.status, range: p.headers.get('content-range'), same: b.length === to - from && b.every((x, n) => x === all[from + n]) } }
        ov.ranges = [await sameAs('bytes=100-1099', 100, 1100), await sameAs('bytes=-500', all.length - 500, all.length), await sameAs('bytes=' + (all.length - 10) + '-', all.length - 10, all.length)]
        ov.past = (await ask(V(item.id), { headers: { range: 'bytes=' + all.length + '-' } })).status
      }
    }
    const v = document.createElement('video')
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.style.cssText = 'position:fixed;left:0;top:0;width:160px;height:90px;z-index:99999'
    const until = (names, ms) => new Promise((res) => { const t = setTimeout(() => res('timeout'), ms); for (const n of names) v.addEventListener(n, () => { clearTimeout(t); res(n) }, { once: true }) })
    const meta = until(['loadedmetadata', 'error'], 60000)
    v.src = V(wide.id); document.body.appendChild(v)
    const el = (ov.element = {})
    el.meta = await meta
    el.width = v.videoWidth; el.height = v.videoHeight; el.duration = v.duration; el.audioTracks = v.audioTracks ? v.audioTracks.length : null
    el.play = await v.play().then(() => 'ok', (e) => String(e))
    const t0 = v.currentTime; await wait(1000); el.advanced = v.currentTime > t0
    v.pause()
    const seeked = until(['seeked', 'error'], 20000)
    el.target = v.duration / 2; v.currentTime = el.target
    el.seeked = await seeked; el.at = v.currentTime; el.readyState = v.readyState; el.error = v.error ? v.error.code : null
    v.remove()
    ov.photo = (await ask(V(photo.id))).status
    ov.gone = (await ask(V('bm90LWFuLWlk'))).status
    ov.bad = [(await ask(V('../etc passwd'))).status, (await ask(V('pick-1234'))).status, (await ask('/app/photos/video/')).status]
    ov.post = (await ask(V(small.id), { method: 'POST', headers: { 'x-vocorum-input': 'a:b' }, body: 'x' })).status
    // The id the page sends is the one photos_recent gives (URL-safe base64 of the library's own
    // identifier, which has slashes); the library's raw identifier is not an id here.
    const local = atob(small.id.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - small.id.length % 4) % 4))
    ov.idForm = { id: small.id, url: V(small.id), sameAsPhotosTs: V(small.id) === '/app/photos/video/' + encodeURIComponent(small.id), local, raw: (await ask(V(local))).status, rawUrl: V(local) }
    // Closing a preview while it is made, as the page does (Composer.tsx FilePreview: pause, drop
    // src, load()). A dropped request goes on and its preview is kept; the next video asked for stops it.
    const longer = recent.find((i) => i.name === 'preview-long.mp4'), shorter = recent.find((i) => i.name === 'preview-long-2.mp4')
    const c = (ov.close = { ids: { long: longer.id, long2: shorter.id }, durations: { long: longer.durationSecs, long2: shorter.durationSecs } })
    const open = (id) => { const v = document.createElement('video'); v.muted = true; v.playsInline = true; document.body.appendChild(v); v.src = V(id); return v }
    const close = (v) => { v.pause(); v.removeAttribute('src'); v.load(); v.remove() }
    let el2 = open(shorter.id)
    await wait(400)
    close(el2)
    el2 = open(longer.id)
    const opened = performance.now()
    await wait(400)
    close(el2)
    const closed = performance.now()
    out.mid = true
    await post()
    c.heads = []
    for (let i = 0; i < 480; i++) { const h = await ask(V(longer.id), { method: 'HEAD' }); c.heads.push(h.status); if (h.status !== 202) { c.length = Number(h.headers.get('content-length')); break } await wait(250) }
    c.readyAfterOpenMs = Math.round(performance.now() - opened)
    c.readyAfterCloseMs = Math.round(performance.now() - closed)
    let t = performance.now()
    const got = await ask(V(longer.id), { headers: { range: 'bytes=0-99' } })
    c.later = { status: got.status, range: got.headers.get('content-range'), bytes: (await got.arrayBuffer()).byteLength, ms: Math.round(performance.now() - t) }
    c.long2Head = (await ask(V(shorter.id), { method: 'HEAD' })).status
    t = performance.now()
    const again = await ask(V(shorter.id), { headers: { range: 'bytes=0-99' } })
    c.long2Later = { status: again.status, range: again.headers.get('content-range'), bytes: (await again.arrayBuffer()).byteLength, ms: Math.round(performance.now() - t) }
    c.long2Length = Number((await ask(V(shorter.id), { method: 'HEAD' })).headers.get('content-length'))
  } catch (e) {
    ov.error = String(e && e.stack || e)
  }
  return ov
}`

// What the page does once it is signed in. It may only use what a page has.
// fixture: a test fixture's thread (src/fixtures.ts), in no list; the test opens it with the deep
// link vocorum://open/c/<id> and the page says where it went.
const pageScript = (bigVideoName: string, probeUrl: string, fixture: { id: string; name: string }) => `
  const out = { errors: [], moved: 0 }
  const ask = window.fetch.bind(window)
  const post = () => ask('/app/e2e/report', { method: 'POST', body: JSON.stringify({ ...out, open: [...open].map((s) => s.name + ' for ' + Math.round((performance.now() - s.since) / 1000) + ' s') }) })
  // How far the page is: the test waits for as long as something moves, and else says what is open.
  const open = new Set()
  const step = (name, answer) => { const s = { name, since: performance.now() }; open.add(s); return answer.finally(() => { open.delete(s); out.moved++ }) }
  // Only what this script asks: the app's own page asks for something all the time.
  const fetch = (url, init) => step((init?.method ?? 'GET') + ' ' + String(url?.url ?? url).split('?')[0], ask(url, init))
  const inv = (c, a) => step(a?.token ? c + ' ' + a.token : c, window.__TAURI_INTERNALS__.invoke(c, a))
  const channel = (events) => '__CHANNEL__:' + window.__TAURI_INTERNALS__.transformCallback((m) => { out.moved++; events.push(m && m.message !== undefined ? m.message : m) })
  let telling
  const head = async (url) => { const r = await fetch(url); const b = new Uint8Array(await r.arrayBuffer()); const d = await crypto.subtle.digest('SHA-256', b); return { status: r.status, size: b.length, magic: [...b.slice(0, 12)].map((x) => x.toString(16).padStart(2, '0')).join(''), sha: [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('') } }
  try {
    for (let i = 0; i < 90; i++) {
      const s = await fetch('/client/auth/status').then((r) => r.json()).catch(() => ({}))
      if (s.signedIn) { out.signedIn = true; break }
      await new Promise((r) => setTimeout(r, 1000))
    }
    // Log Out loads the page anew, and it begins again here: signed out it tells nothing over the last report.
    if (out.signedIn) telling = setInterval(() => post().catch(() => {}), 2000)
    out.info = await fetch('/app/info').then((r) => r.json())
    out.screen = { inner: innerHeight, visual: Math.round(visualViewport.height), screen: screen.height, kb: document.documentElement.dataset.kb ?? null }
    // The app's one announcement of the page's size (feature viewport): it must match the page's own.
    const css = (n) => document.documentElement.style.getPropertyValue(n).trim()
    out.viewport = { width: css('--app-width'), height: css('--app-height'), kb: css('--kb-height'), cover: css('--kb-cover'), inner: innerWidth + 'x' + innerHeight }
    // A script cannot raise the keyboard on iOS (that needs a tap), so this only shows whether it came.
    const box = document.querySelector('textarea, [contenteditable=true]')
    if (box) { box.focus(); await new Promise((r) => setTimeout(r, 1500)); out.focused = { inner: innerHeight, visual: Math.round(visualViewport.height), kb: document.documentElement.dataset.kb ?? null, duration: getComputedStyle(document.documentElement).getPropertyValue('--kb-duration'), curve: getComputedStyle(document.documentElement).getPropertyValue('--kb-curve') }; box.blur(); await new Promise((r) => setTimeout(r, 1000)) }
    out.haptics = []
    for (const kind of ['selection', 'light', 'medium', 'heavy', 'soft', 'rigid', 'success', 'warning', 'error']) {
      const t = performance.now()
      out.haptics.push(await inv('haptic', { kind }).then(() => ({ kind, ms: performance.now() - t }), (e) => ({ kind, error: String(e) })))
    }
    out.hapticIntensity = await inv('haptic', { kind: 'medium', intensity: 0.4 }).then(() => 'ok', (e) => String(e))
    out.hapticPrepare = await inv('haptic_prepare', { kind: 'selection' }).then(() => 'ok', (e) => String(e))
    out.hapticBad = await inv('haptic', { kind: 'thump' }).then(() => 'played', (e) => String(e))
    out.status = await inv('photos_status')
    out.requested = await inv('photos_request')
    out.recent = await inv('photos_recent', { limit: 100 })
    out.page = out.recent.length > 2 ? await inv('photos_recent', { limit: 3, before: out.recent[0].created }) : []
    out.get = await inv('photos_get', { ids: [out.recent[0]?.id, 'bm90LWFuLWlk', out.recent[1]?.id].filter(Boolean) })
    out.thumbs = []
    for (const item of out.recent.slice(0, 12)) {
      for (const w of [256, 512]) {
        const r = await fetch('/app/photos/thumb/' + item.id + '?w=' + w)
        const blob = await r.blob()
        const bitmap = r.ok ? await createImageBitmap(blob) : null
        out.thumbs.push({ name: item.name, w, status: r.status, type: r.headers.get('content-type'), cache: r.headers.get('cache-control'), bytes: blob.size, width: bitmap?.width, height: bitmap?.height, itemWidth: item.width, itemHeight: item.height })
      }
    }
    out.missingThumb = (await fetch('/app/photos/thumb/bm90LWFuLWlk?w=256')).status
    out.video = await (${videoProbe})(out.recent)
    out.edits = []
    for (const item of out.recent.filter((i) => i.name?.startsWith('vocorum-test'))) {
      const r = await fetch('/app/photos/thumb/' + item.id + '?edit=1&w=4096')
      const blob = await r.blob()
      const bitmap = r.ok ? await createImageBitmap(blob) : null
      out.edits.push({ name: item.name, kind: item.kind, status: r.status, type: r.headers.get('content-type'), width: bitmap?.width, height: bitmap?.height, itemWidth: item.width, itemHeight: item.height })
    }
    out.uploads = []
    for (const item of out.recent.filter((i) => /^vocorum-test/.test(i.name))) {
      const events = []
      const started = performance.now()
      let firstAt = null
      const watch = setInterval(() => { if (firstAt === null && events.length) firstAt = performance.now() }, 20)
      try {
        const att = await inv('photos_upload', { id: item.id, token: 't-' + item.id, progress: channel(events) }).finally(() => clearInterval(watch))
        out.uploads.push({ name: item.name, kind: item.kind, att, ms: Math.round(performance.now() - started), readMs: Math.round((firstAt ?? performance.now()) - started), events: events.length, first: events[0], last: events[events.length - 1], stored: await head(att.url) })
      } catch (e) {
        out.uploads.push({ name: item.name, error: String(e) })
      }
    }
    const sameSize = out.uploads.find((u) => u.kind === 'video' && u.att)?.att.size
    if (sameSize) {
      const started = performance.now()
      const begin = await fetch('/app/upload', { method: 'POST', headers: { 'content-type': 'video/mp4', 'x-filename': 'baseline.mp4' } }).then((r) => r.json())
      const piece = new Uint8Array(8 * 1024 * 1024)
      for (let at = 0; at < sameSize; at += piece.length) await fetch('/app/upload/' + begin.id, { method: 'PUT', body: piece.buffer.slice(0, Math.min(piece.length, sameSize - at)) })
      const done = await fetch('/app/upload/' + begin.id + '/done', { method: 'POST' })
      out.baseline = { status: done.status, ms: Math.round(performance.now() - started) }
    }
    const renamed = out.recent.find((i) => /^vocorum-test/.test(i.name) && i.kind === 'image')
    if (renamed) out.renamed = await inv('photos_upload', { id: renamed.id, filename: 'my own name.jpg', token: 't-renamed', progress: channel([]) }).catch((e) => ({ error: String(e) }))
    // Three at once, as the page starts them at Send: all arrive, never more than two at a time.
    const items = out.recent.filter((i) => /^vocorum-test/.test(i.name))
    const live = { now: 0, most: 0 }
    const started = performance.now()
    // A refused upload comes with the hub's status and the words (photos.rs UploadFailure).
    const reason = (e) => String(e?.message ?? e)
    out.together = await Promise.all(items.map((item, n) => {
      const events = []
      const watch = setInterval(() => { if (events.length && !events.done) { events.done = true; live.now++; live.most = Math.max(live.most, live.now) } }, 5)
      return inv('photos_upload', { id: item.id, token: 'tt-' + n, progress: channel(events) }).then((att) => att.size, (e) => String(e)).finally(() => { clearInterval(watch); if (events.done) live.now-- })
    }))
    out.togetherMost = live.most
    out.togetherMs = Math.round(performance.now() - started)
    const big = out.recent.find((i) => i.name === ${JSON.stringify(bigVideoName)})
    if (big) {
      const events = []
      const upload = inv('photos_upload', { id: big.id, token: 't-cancel', progress: channel(events) }).then((att) => ({ att }), (e) => ({ error: reason(e) }))
      for (let i = 0; i < 400 && !events.some((e) => e.sent > 0); i++) await new Promise((r) => setTimeout(r, 5))
      await inv('photos_upload_cancel', { token: 't-cancel' })
      out.cancel = { ...(await upload), events: events.length, last: events[events.length - 1] }
    }
    // In parts, the line cut in the middle for some seconds (the test ends every connection): the upload ends as a hub
    // not reached, and the next try goes on where it stopped (parts.rs).
    const film = out.recent.find((i) => i.name === 'vocorum-test-video.mp4')
    if (film) {
      const go = (token, parts) => { const events = []; return inv('photos_upload', { id: film.id, token, parts, progress: channel(events) }).then((att) => ({ att }), (e) => ({ status: e?.status, error: reason(e) })).then((r) => ({ ...r, sent: events.map((e) => e.sent) })) }
      out.parts = [await go('t-parts-1', 'sim-film-1')]
      for (let n = 2; n < 12 && !out.parts.at(-1).att; n++) { await new Promise((r) => setTimeout(r, 2000)); out.parts.push(await go('t-parts-' + n, 'sim-film-1')) }
      out.partsOther = await go('t-parts-other', 'sim-film-2')
    }
    out.goneUpload = await inv('photos_upload', { id: 'bm90LWFuLWlk', token: 't-gone', progress: channel([]) }).then(() => 'uploaded', reason)
    // Last: an agent's Workspace page in a frame tries to unpair the phone (workspace-probe.ts).
    out.workspace = { features: out.info.features, ...(await ${frameProbe(probeUrl)}), paired: (await fetch('/app/info').then((r) => r.json())).paired }
    // The Home Screen icon's choices. Changing it is not tried here: iOS puts up its own notice ("You have
    // changed the icon") and answers only once a person taps OK, which no script in the page can do.
    const soon = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r({ error: 'no answer in 10 s' }), 10000))]).catch((e) => ({ error: String(e) }))
    out.icons = await soon(inv('app_icons'))
    out.iconBad = await soon(inv('set_app_icon', { id: 'no-such-icon' }).then(() => ({ error: 'it was set' })))
    // The deep link: the test opens it once it reads linkWait, and the page waits to be moved there.
    const want = '#/c/' + ${JSON.stringify(fixture.id)}
    out.linkFrom = location.hash
    out.linkWait = true
    await post()
    const chatBox = () => document.querySelector('.chat:not(.split) .composer textarea')
    for (let i = 0; i < 120 && !(location.hash === want && (chatBox()?.placeholder ?? '').includes(${JSON.stringify(fixture.name)})); i++) await new Promise((r) => setTimeout(r, 500))
    out.link = { hash: location.hash, box: chatBox()?.placeholder ?? null, listed: (document.querySelector('.sidebar')?.textContent ?? '').includes(${JSON.stringify(fixture.name)}) }
  } catch (e) {
    out.errors.push(String(e && e.stack || e))
  }
  clearInterval(telling)
  delete out.linkWait
  out.ended = true
  await post()
  // After the report: Log Out, as the profile sheet does. The test checks from the hub's side that the
  // device was revoked there, not only forgotten by the app.
  try {
    out.logout = await fetch('/client/auth/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then((r) => r.status)
  } catch (e) {
    out.logout = String(e)
  }
`

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-ios-sim-'))
const hub = await throwawayHub()
const listener = hub.hub.privateListener!
const forward = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-N', '-R', `${listener.port}:127.0.0.1:${listener.port}`, '-R', `${listener.httpPort}:127.0.0.1:${listener.httpPort}`, mac], { stdio: 'ignore' })
const device = `Vocorum test ${process.pid}`
// The upload in parts: once its third part has come, every connection is ended and none is taken for twelve seconds.
const parts = hub.hub.attachments.parts, take = parts.part.bind(parts)
const came: number[] = []
let cutAfter = 0
parts.part = async (id, by, at, req) => {
  if (came.length === 2) {
    const line = listener as unknown as { open: Set<{ destroy(): void }>; allowed?: () => boolean }
    line.allowed = () => false
    for (const socket of line.open) socket.destroy()
    setTimeout(() => { delete line.allowed }, 12_000)
  }
  came.push(at)
  const took = await take(id, by, at, req)
  if (came.length === 3) cutAfter = took.have
  return took
}
try {
  // Three files whose bytes are known: a PNG and a video are sent as they are, a HEIC as JPEG.
  const png = await sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 0, g: 210, b: 255 } } }).png().toBuffer()
  fs.writeFileSync(path.join(work, 'vocorum-test-png.png'), png)
  const wide = await sharp({ create: { width: 1600, height: 900, channels: 3, background: { r: 200, g: 60, b: 40 } } }).png().toBuffer()
  fs.writeFileSync(path.join(work, 'heic-source.png'), wide)
  // Noise does not compress, so two seconds are a few megabytes: enough to see progress and to cancel.
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'nullsrc=s=640x360:r=30,geq=random(1)*255:128:128', '-t', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '40M', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path.join(work, 'vocorum-test-video.mp4')])
  const video = fs.readFileSync(path.join(work, 'vocorum-test-video.mp4'))
  // For the muted preview: larger than its bound (960 px) and with a sound track it must leave out.
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', path.join(work, 'preview-source.mp4')])
  // For closing a preview while it is made: long enough that making it takes seconds.
  for (const [name, secs] of [['preview-long.mp4', 90], ['preview-long-2.mp4', 30]] as const) {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', String(secs), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '38', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', path.join(work, name)])
  }
  const sourceStreams = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', path.join(work, 'preview-source.mp4')], { encoding: 'utf8' }).trim().split('\n')
  const link = await hub.pairLink('iPhone simulator')
  const probeUrl = await publishProbe(hub, 'forget_hub', {})
  // A test fixture, as the device rigs make one: a category of
  // its own, marked, with a channel and a thread in it.
  const owner = { userId: hub.ownerId, device: { id: 'ios-sim', name: 'ios-sim', userId: null, kind: 'web' as const, createdAt: 0, lastSeenAt: null, revokedAt: null, local: false } }
  const guildId = hub.hub.options.config.guildId
  const category = await hub.hub.twin.simulateChannelCreate({ guildId, name: 'Test fixtures', type: 4 })
  const parent = await hub.hub.twin.simulateChannelCreate({ guildId, name: 'devices-fixtures', type: 0, parentId: category.id })
  // Made here as the hub's create path makes them (settings.ts): only what the hub made can be a fixture.
  for (const id of [category.id, parent.id]) await hub.hub.store.db.execute({ sql: 'INSERT INTO hub_made (channel_id, at) VALUES (?, ?)', args: [id, Date.now()] })
  const starter = await hub.hub.api.postMessage(owner, parent.id, { content: 'Test thread for device tests' })
  const fixture = { id: (await hub.hub.api.startThread(owner, parent.id, starter.id, { name: 'devices-fixture-7f3a91' })).id, name: 'devices-fixture-7f3a91' }
  await hub.hub.api.postMessage(owner, fixture.id, { content: 'A synthetic line in the fixture.' })
  await hub.hub.fixtures.set(category.id, true)
  const tarball = execFileSync('tar', ['-czf', '-', '-C', work, 'vocorum-test-png.png', 'heic-source.png', 'vocorum-test-video.mp4', 'preview-source.mp4', 'preview-long.mp4', 'preview-long-2.mp4'], { maxBuffer: 256 * 1024 * 1024 })
  execFileSync('ssh', ['-o', 'BatchMode=yes', mac, 'rm -rf /tmp/vocorum-ios-sim && mkdir -p /tmp/vocorum-ios-sim && tar xzf - -C /tmp/vocorum-ios-sim'], { input: tarball })
  execFileSync('ssh', ['-o', 'BatchMode=yes', mac, 'cat > /tmp/vocorum-ios-sim/script.js'], { input: pageScript('vocorum-test-video.mp4', probeUrl, fixture) })
  execFileSync('ssh', ['-o', 'BatchMode=yes', mac, 'umask 077; cat > /tmp/vocorum-ios-sim/link'], { input: link })
  const booted = ssh(`
    cd /tmp/vocorum-ios-sim
    sips -s format heic heic-source.png --out vocorum-test-heic.heic >/dev/null
    runtime=$(xcrun simctl list runtimes -j | /usr/bin/python3 -c "import json, sys; r = [x for x in json.load(sys.stdin)['runtimes'] if x['isAvailable'] and x['platform'] == 'iOS']; print(sorted(r, key=lambda x: x['version'])[-1]['identifier'])")
    udid=$(xcrun simctl create ${JSON.stringify(device)} com.apple.CoreSimulator.SimDeviceType.iPhone-17 "$runtime")
    echo "$udid" > udid
    xcrun simctl boot "$udid"
    xcrun simctl bootstatus "$udid" -b >/dev/null
    xcrun simctl addmedia "$udid" vocorum-test-png.png vocorum-test-heic.heic vocorum-test-video.mp4 preview-source.mp4 preview-long.mp4 preview-long-2.mp4
    sim_app_install "$udid" ${app} ${BUNDLE}
    xcrun simctl privacy "$udid" grant photos ${BUNDLE}
    SIMCTL_CHILD_VOCORUM_E2E_EVAL="$(cat script.js)" xcrun simctl launch --stderr=/tmp/vocorum-ios-sim/stderr.log "$udid" ${BUNDLE} --pair "$(cat link)" >/dev/null
    rm -f link
    echo "$runtime"
  `).trim()
  console.log(`Simulator: iPhone 17, ${booted.split('.').pop()}`)

  // Not a limit for the whole: most of it is a film that goes to the hub and back seven times, and how fast the line to the
  // Mac is differs from day to day. The page hears of a film from the hub only once all of it is there, so what the hub
  // sends counts too (an answer to a ping is less). What it is sent does not: a part it never answers comes again and again.
  const STANDS = 120_000
  const sentByHub = () => [...(listener as unknown as { open: Set<{ bytesWritten: number }> }).open].reduce((n, socket) => n + socket.bytesWritten, 0)
  // The previews' folder on the phone: "<name> <bytes>" per file.
  const previews = () => ssh(`udid=$(cat /tmp/vocorum-ios-sim/udid); dir="$(xcrun simctl get_app_container "$udid" ${BUNDLE} data)/Library/Caches/video-previews"; cd "$dir" 2>/dev/null && for f in *; do [ -e "$f" ] && echo "$f $(stat -f %z "$f")"; done; true`).trim().split('\n').filter(Boolean).map((l) => { const [name, size] = l.split(' '); return { name: name!, size: Number(size) } })
  let report: any = null
  let midFiles: { name: string; size: number }[] | null = null
  let linked = ''
  let answered = -1, carried = 0, since = Date.now()
  while (!report?.ended) {
    await sleep(midFiles === null ? 3000 : 1500)
    const text = ssh(`udid=$(cat /tmp/vocorum-ios-sim/udid); data=$(xcrun simctl get_app_container "$udid" ${BUNDLE} data 2>/dev/null) && cat "$data/tmp/e2e-report.json" 2>/dev/null || true`)
    // Read while the app writes it, it is not whole.
    try { report = JSON.parse(text) } catch {}
    const bytes = sentByHub()
    if (Math.abs(bytes - carried) > 64 * 1024 || (report && report.moved !== answered)) [answered, carried, since] = [report?.moved, bytes, Date.now()]
    if (Date.now() - since > STANDS) throw new Error(report ? `nothing moved in the app for two minutes; open: ${report.open.join(', ') || 'nothing'}` : 'the app never reported')
    // Midway through the close test (both previews closed, the longer one still being made).
    if (report?.mid && midFiles === null) midFiles = previews()
    // The page waits for the deep link: the system opens it once, as a test rig's XCUIDevice.system.open does.
    if (report?.linkWait && !linked) {
      ssh(`xcrun simctl openurl "$(cat /tmp/vocorum-ios-sim/udid)" ${JSON.stringify(`vocorum://open/c/${fixture.id}`)}`)
      await sleep(2000)
      linked = ssh(`xcrun simctl spawn "$(cat /tmp/vocorum-ios-sim/udid)" log show --last 30s --style compact --predicate 'eventMessage CONTAINS "url scheme: vocorum" OR eventMessage CONTAINS "Open in"' 2>/dev/null | grep -oE 'handle url scheme: vocorum|title: Open in [^;]*' | sort -u || true`).trim()
    }
  }
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2))

  const tries = report.parts ?? [], last = tries.at(-1)
  check('an upload in parts that is cut says the hub is not reached', tries.length > 1 && tries[0].status === 0, JSON.stringify(tries[0]))
  check('the next try goes on where it stopped', cutAfter > 0 && last?.sent.find((n: number) => n > 0) >= cutAfter && came.filter((at) => at === 0).length === 2, JSON.stringify({ tries: tries.length, cutAfter, came }))
  check('all of it arrives, byte for byte', last?.att?.size === video.length && video.equals(fs.readFileSync(hub.hub.attachments.fileOf((await hub.hub.attachments.known(last.att.id))!))), JSON.stringify(last))
  check('the same video in another message is a file of its own', report.partsOther?.att?.size === video.length && report.partsOther.att.id !== last?.att?.id, JSON.stringify(report.partsOther))
  const names = (report.recent ?? []).map((i: any) => i.name)
  const item = (name: string) => (report.recent ?? []).find((i: any) => i.name === name)
  const upload = (name: string) => (report.uploads ?? []).find((u: any) => u.name === name)
  check('iOS hands vocorum:// links to the app', linked.includes('handle url scheme: vocorum'), linked.replace(/\n/g, '; ') || 'no app takes the scheme')
  // A link from outside the app asks the person first ("Open in Vocorum?"), and a headless Simulator has
  // no one to say yes: the page moving is then shown, not judged. A rig on a device taps Open (Pad.swift).
  const moved = report.link?.hash === `#/c/${fixture.id}` && (report.link?.box ?? '').includes(fixture.name) && report.link?.listed === false && report.linkFrom !== report.link?.hash
  if (moved || !/Open in/.test(linked)) check('vocorum://open/c/<id> moves the page to a test fixture no list shows', moved, JSON.stringify({ from: report.linkFrom, ...report.link }))
  else console.log(`      not judged here: iOS asked "${linked.match(/Open in [^\n]*/)?.[0]}" and nobody can answer it headless; the page stayed at ${JSON.stringify(report.link)}`)
  check('the page ran without an error', (report.errors ?? []).length === 0, (report.errors ?? []).join(' | ').slice(0, 300))
  // What the app said while pairing from --pair ("[vocorum] pairing failed: ...").
  const said = report.signedIn === true ? '' : ssh('grep -a "\\[vocorum\\]" /tmp/vocorum-ios-sim/stderr.log 2>/dev/null | tail -3 || true').trim()
  check('signs in to the hub', report.signedIn === true, said.slice(0, 300))
  check('lists pairing by code and by the camera', ['pair-code', 'pair-advanced', 'scan'].every((f) => (report.info?.features ?? []).includes(f)), JSON.stringify(report.info?.features))
  check('says it has the photo bridge', (report.info?.features ?? []).includes('photos') && report.info?.platform === 'ios', JSON.stringify(report.info?.features))
  check('the app says its build number', typeof report.info?.build === 'string' && report.info.build.length > 0, String(report.info?.build))
  check(
    'the app tells the page its size and the keyboard (viewport)',
    (report.info?.features ?? []).includes('viewport') && report.viewport?.inner === `${parseInt(report.viewport?.width)}x${parseInt(report.viewport?.height)}` && report.viewport?.kb === '0px' && report.viewport?.cover === '0px',
    JSON.stringify(report.viewport),
  )
  check('the page fills the screen with the keyboard down', report.screen?.inner === report.screen?.screen && report.screen?.visual === report.screen?.inner, JSON.stringify(report.screen))
  console.log(`      after focusing the message box from a script: ${JSON.stringify(report.focused)}`)
  const played = (report.haptics ?? []).filter((h: any) => !h.error)
  check('every haptic kind plays, prepared ahead', played.length === 9 && report.hapticIntensity === 'ok' && report.hapticPrepare === 'ok', `${played.length} of 9, slowest call ${Math.round(Math.max(...played.map((h: any) => h.ms)))} ms${(report.haptics ?? []).filter((h: any) => h.error).map((h: any) => `; ${h.kind}: ${h.error}`).join('')}`)
  check('an unknown haptic plays nothing and is no error', report.hapticBad === 'played', report.hapticBad)
  check('access is granted', report.status === 'granted' && report.requested === 'granted', `${report.status}, ${report.requested}`)
  check('lists the library newest first', names.length >= 3 && report.recent.every((i: any, n: number) => n === 0 || report.recent[n - 1].created >= i.created), `${names.length} items: ${names.slice(0, 6).join(', ')}`)
  check('ids are safe in an address', (report.recent ?? []).every((i: any) => /^[A-Za-z0-9_-]+$/.test(i.id)))
  check('a HEIC is named .jpg, a PNG and a video keep their names', Boolean(item('vocorum-test-heic.jpg') && item('vocorum-test-png.png') && item('vocorum-test-video.mp4')), names.filter((n: string) => n.startsWith('vocorum-test')).join(', '))
  const v = item('vocorum-test-video.mp4')
  check('a video has its size and length', v?.kind === 'video' && v.width === 640 && v.height === 360 && Math.abs(v.durationSecs - 4) < 0.2, JSON.stringify(v && { w: v.width, h: v.height, s: v.durationSecs }))
  const first = report.recent?.[0]
  check('the next page holds the rest, from the boundary millisecond on', (report.page ?? []).length > 0 && report.page.every((i: any) => i.created <= first.created) && report.page.some((i: any) => i.id === report.recent[1].id) && Number.isInteger(first.created), `after ${first?.name} at ${first?.created}: ${(report.page ?? []).map((i: any) => `${i.name} at ${i.created}`).join(', ')}`)
  check('asked for kept ids, it returns those that exist', (report.get ?? []).length === 2 && report.get[0].id === report.recent[0].id && report.get[1].id === report.recent[1].id)
  const thumbs: any[] = report.thumbs ?? []
  const badThumb = thumbs.find((t) => t.status !== 200 || t.type !== 'image/jpeg' || Math.min(t.width, t.height) < Math.min(t.w, Math.min(t.itemWidth, t.itemHeight)) - 1 || Math.min(t.width, t.height) > t.w + 1)
  check('thumbnails are JPEGs with the shorter side asked for', thumbs.length >= 6 && !badThumb, badThumb ? JSON.stringify(badThumb) : `${thumbs.length} thumbnails, ${Math.round(thumbs.reduce((n, t) => n + t.bytes, 0) / thumbs.length / 1024)} KB on average`)
  check('a thumbnail may be kept by the page', thumbs.every((t) => /max-age=\d+/.test(t.cache ?? '')), thumbs[0]?.cache)
  check('a photo that is gone answers 404', report.missingThumb === 404, String(report.missingThumb))
  const pv = report.video ?? {}
  check('the preview page ran without an error', !pv.error, String(pv.error ?? '').slice(0, 300))
  check('says it has video previews (photos-video)', (report.info?.features ?? []).includes('photos-video'), JSON.stringify(report.info?.features))
  check(
    'a HEAD answers 202 at once while a preview is made, and asking for another video stops it (its waiting GET gets 503)',
    pv.headFirst === 202 && pv.headOther === 202 && pv.stoppedWait === 503,
    `HEAD ${pv.headFirst}, other HEAD ${pv.headOther}, the stopped GET ${pv.stoppedWait}`,
  )
  // Without a Range: 200 with the whole preview up to 4 MB, else 206 with its first 4 MB.
  const whole = (r: any) => (r.status === 200 && r.bytes <= 4194304 && !r.total) || (r.status === 206 && r.bytes === 4194304 && r.total > r.bytes)
  check('two GETs at once wait for one preview and both get it', pv.shared?.length === 2 && pv.shared.every((r: any) => whole(r) && r.bytes === pv.shared[0].bytes), JSON.stringify(pv.shared))
  check('a HEAD once it is made: 200 with its length', pv.headReady?.status === 200 && Number(pv.headReady.length) === (pv.shared?.[0]?.total ?? pv.shared?.[0]?.bytes), JSON.stringify(pv.headReady))
  const files = Object.entries(pv.files ?? {}) as [string, any][]
  const badFile = files.find(([, f]) => ![200, 206].includes(f.status) || f.type !== 'video/mp4' || f.accept !== 'bytes' || f.cache !== 'private, max-age=3600' || f.bytes !== f.total || !f.tracks?.length || f.tracks.some((t: any) => t.handler !== 'vide' || t.codec !== 'avc1' || Math.max(t.width, t.height) > 960))
  check(
    'a preview is H.264 in MP4, picture only (the source has sound), the longer side at most 960 px',
    sourceStreams.includes('audio') && files.length === 2 && !badFile && Math.max(pv.files['preview-source.mp4']?.tracks?.[0]?.width, pv.files['preview-source.mp4']?.tracks?.[0]?.height) === 960,
    `source streams ${sourceStreams.join('+')}; ` + files.map(([n, f]) => `${n}: ${f.status} ${f.type}, ${f.bytes} bytes, tracks ${(f.tracks ?? []).map((t: any) => `${t.handler}/${t.codec} ${t.width}x${t.height}`).join(' ')}`).join('; '),
  )
  check(
    'a byte range gives 206 with exactly those bytes, past the end 416',
    (pv.ranges ?? []).length === 3 && pv.ranges.every((r: any) => r.status === 206 && r.same && /^bytes \d+-\d+\/\d+$/.test(r.range)) && pv.past === 416,
    JSON.stringify(pv.ranges) + ` past ${pv.past}`,
  )
  const el = pv.element ?? {}
  check(
    'a <video muted> plays the preview and seeks to the middle',
    el.meta === 'loadedmetadata' && el.play === 'ok' && el.advanced === true && el.seeked === 'seeked' && el.readyState >= 2 && Math.abs(el.at - el.target) < 0.5 && Math.max(el.width, el.height) <= 960 && el.audioTracks !== 1,
    JSON.stringify(el),
  )
  const idf = pv.idForm ?? {}
  check(
    "the page's own URL for an id (encodeURIComponent of photos_recent's id) finds the video; the library's raw identifier is not an id",
    idf.sameAsPhotosTs === true && /^[A-Za-z0-9_-]+$/.test(idf.id) && /\/L0\/001$/.test(idf.local) && idf.rawUrl?.includes('%2F') && idf.raw === 400 && pv.files?.['vocorum-test-video.mp4']?.tracks?.[0]?.width === 640 && pv.files?.['preview-source.mp4']?.tracks?.[0]?.width === 960 && pv.ranges?.[0]?.same === true,
    `id ${idf.id} (library ${idf.local}) -> ${idf.url}: 640x360 preview of the 640x360 video, 960x540 of the 1920x1080 one, range ok; raw ${idf.rawUrl} -> ${idf.raw}`,
  )
  const cl = pv.close ?? {}
  const of = (files: { name: string; size: number }[] | null, id: string) => (files ?? []).filter((f) => id && f.name.startsWith(id + '-'))
  const endFiles = previews()
  check(
    'a preview closed while it is made: the one after it stops the first (nothing of it left), the closed one is finished and kept, never half a file',
    midFiles !== null && of(midFiles, cl.ids?.long2).length === 0 && !endFiles.some((f) => f.name.includes('.part')) && of(endFiles, cl.ids?.long).some((f) => f.name.endsWith('.mp4') && f.size === cl.length),
    `midway: long ${JSON.stringify(of(midFiles, cl.ids?.long))}, long-2 ${JSON.stringify(of(midFiles, cl.ids?.long2))}; at the end ${endFiles.map((f) => `${f.name.slice(-16)} ${f.size}`).join(', ')}; long ${cl.length} bytes`,
  )
  check(
    'after closing, asking again joins the same preparation or gets the kept file; the stopped one is made again on request',
    cl.heads?.[0] !== undefined && cl.heads.at(-1) === 200 && cl.heads.slice(0, -1).every((s: number) => s === 202) && cl.later?.status === 206 && cl.later.bytes === 100 && cl.long2Head === 202 && cl.long2Later?.status === 206 && cl.long2Later.bytes === 100,
    `long (${cl.durations?.long} s): ${cl.heads?.length} HEADs (${cl.heads?.filter((s: number) => s === 202).length} x 202), ready ${cl.readyAfterOpenMs} ms after it was opened, ${cl.readyAfterCloseMs} ms after it was closed, then a range in ${cl.later?.ms} ms; long-2 (${cl.durations?.long2} s): HEAD ${cl.long2Head}, made again and a range in ${cl.long2Later?.ms} ms, ${cl.long2Length} bytes`,
  )
  check('a photo or a gone id answers 404, a bad id 400, another method 405', pv.photo === 404 && pv.gone === 404 && (pv.bad ?? []).every((s: number) => s === 400) && pv.bad?.length === 3 && pv.post === 405, `photo ${pv.photo}, gone ${pv.gone}, bad ${JSON.stringify(pv.bad)}, POST ${pv.post}`)
  const edits: any[] = report.edits ?? []
  const editPics = edits.filter((e) => e.kind !== 'video')
  const badEdit = editPics.find((e) => e.status !== 200 || e.type !== 'image/jpeg' || Math.max(e.width, e.height) !== Math.min(4096, Math.max(e.itemWidth, e.itemHeight)))
  check('a picture for the editor comes whole, up to 4096 px, and a video does not', (report.info?.features ?? []).includes('photos-edit') && editPics.length >= 2 && !badEdit && edits.filter((e) => e.kind === 'video').every((e) => e.status === 404), badEdit ? JSON.stringify(badEdit) : edits.map((e) => `${e.name} ${e.status} ${e.width ?? ''}x${e.height ?? ''}`).join(', '))
  const p = upload('vocorum-test-png.png')
  check('a PNG uploads as it is', p?.att?.filename === 'vocorum-test-png.png' && p.att.content_type === 'image/png' && p.stored.sha === sha(png), p?.error ?? `${p?.att?.filename}, ${p?.att?.content_type}, ${p?.stored?.size} bytes${p?.stored?.sha === sha(png) ? ', same bytes' : `, bytes differ (source ${png.length})`}`)
  const h = upload('vocorum-test-heic.jpg')
  check('a HEIC uploads as a JPEG', h?.att?.filename === 'vocorum-test-heic.jpg' && h.att.content_type === 'image/jpeg' && h.stored.magic.startsWith('ffd8ff'), h?.error ?? `${h?.att?.filename}, ${h?.att?.content_type}, ${h?.stored?.size} bytes, starts ${h?.stored?.magic?.slice(0, 6)}`)
  const u = upload('vocorum-test-video.mp4')
  check('a video uploads as stored', u?.att?.filename === 'vocorum-test-video.mp4' && u.att.content_type === 'video/mp4' && u.stored.sha === sha(video), u?.error ?? `${u?.att?.filename}, ${u?.att?.content_type}, ${u?.stored?.size} of ${video.length} bytes${u?.stored?.sha === sha(video) ? ', same bytes' : ', bytes differ'}, ${u?.ms} ms`)
  console.log(`      the video: ${u?.readMs} ms to read it from the library, ${u ? u.ms - u.readMs : '?'} ms to send it; the same number of bytes sent by the page in pieces took ${report.baseline?.ms} ms (${report.baseline?.status})`)
  check('progress runs from nothing to the whole file', u?.first?.sent === 0 && u.last?.sent === u.last?.total && u.last?.total === video.length && u.events > 3, JSON.stringify(u && { events: u.events, first: u.first, last: u.last }))
  check('the page may give the upload its own name', report.renamed?.filename === 'my own name.jpg', JSON.stringify(report.renamed).slice(0, 160))
  check('three started at once all arrive, at most two at a time', (report.together ?? []).length === 3 && report.together.every((r: any) => typeof r === 'number') && report.togetherMost <= 2, `${JSON.stringify(report.together)}, at most ${report.togetherMost} at once, ${report.togetherMs} ms`)
  check('a cancelled upload is rejected as cancelled', /cancelled/.test(report.cancel?.error ?? ''), JSON.stringify(report.cancel).slice(0, 200))
  check('uploading a photo that is gone says so', /no longer in your library/.test(report.goneUpload ?? ''), String(report.goneUpload).slice(0, 120))
  // The phone has no "Update automatically" to witness with, so the page tries to unpair it.
  let workspace = ''
  try {
    if (!report.workspace) throw new Error('the page did not get that far')
    workspace = judgeProbe(report.workspace, report.workspace.paired === true ? null : 'unpaired the phone', false)
  } catch (error) {
    workspace = `FAILED ${(error as Error).message}`
  }
  check("an agent's Workspace page loads in a frame and cannot use the app", !workspace.startsWith('FAILED'), workspace.replace(/^FAILED /, ''))
  // Log Out (the page's last step) leaves the hub: no app device of this test stays active there.
  let active: string[] = []
  for (let i = 0; i < 20; i++) {
    active = (await hub.hub.store.listDevices()).filter((d) => d.kind === 'app' && !d.revokedAt).map((d) => d.name)
    if (!active.length) break
    await sleep(1000)
  }
  check('Log Out revokes this device on the hub', active.length === 0, active.length ? `still active: ${active.join(', ')}` : 'revoked')
  check(
    'a fresh install offers the exact Home Screen catalogue, selects its default and refuses an unknown icon',
    matchesHomeIcons(report, 'fresh'),
    JSON.stringify([report.icons, report.iconBad]).slice(0, 300),
  )
  const leftover = ssh(`udid=$(cat /tmp/vocorum-ios-sim/udid); data=$(xcrun simctl get_app_container "$udid" ${BUNDLE} data); ls "$data/tmp/photo-uploads" 2>/dev/null | wc -l`).trim()
  check('no temporary file is left on the phone', leftover === '0', `${leftover} left`)
  // Last: photo access taken away, the app launched again; the preview route refuses with 403.
  if (pv.ids?.small) {
    const denied = `(async () => { const out = { phase: 'denied' }; try { const u = '/app/photos/video/' + ${JSON.stringify(pv.ids.small)}; out.status = await window.__TAURI_INTERNALS__.invoke('photos_status'); out.get = (await fetch(u, { cache: 'no-store' })).status; out.head = (await fetch(u, { method: 'HEAD', cache: 'no-store' })).status } catch (e) { out.error = String(e) } await fetch('/app/e2e/report', { method: 'POST', body: JSON.stringify(out) }) })()`
    execFileSync('ssh', ['-o', 'BatchMode=yes', mac, 'cat > /tmp/vocorum-ios-sim/denied.js'], { input: denied })
    ssh(`
      udid=$(cat /tmp/vocorum-ios-sim/udid)
      xcrun simctl terminate "$udid" ${BUNDLE} 2>/dev/null || true
      data=$(xcrun simctl get_app_container "$udid" ${BUNDLE} data); rm -f "$data/tmp/e2e-report.json"
      xcrun simctl privacy "$udid" revoke photos ${BUNDLE}
      SIMCTL_CHILD_VOCORUM_E2E_EVAL="$(cat /tmp/vocorum-ios-sim/denied.js)" xcrun simctl launch "$udid" ${BUNDLE} >/dev/null
    `)
    let second: any = null
    for (let i = 0; i < 40 && !second; i++) {
      await sleep(3000)
      const text = ssh(`udid=$(cat /tmp/vocorum-ios-sim/udid); data=$(xcrun simctl get_app_container "$udid" ${BUNDLE} data 2>/dev/null) && cat "$data/tmp/e2e-report.json" 2>/dev/null || true`)
      if (text.trim()) second = JSON.parse(text)
    }
    check('with photo access denied the preview answers 403', second?.status === 'denied' && second.get === 403 && second.head === 403, JSON.stringify(second))
  } else {
    check('with photo access denied the preview answers 403', false, 'no video id from the first run')
  }
} finally {
  if (!keep) {
    try {
      ssh(`udid=$(cat /tmp/vocorum-ios-sim/udid 2>/dev/null || true); if [ -n "$udid" ]; then xcrun simctl shutdown "$udid" 2>/dev/null || true; xcrun simctl delete "$udid" 2>/dev/null || true; fi; rm -rf /tmp/vocorum-ios-sim`)
    } catch {}
  }
  forward.kill()
  await hub.stop()
  fs.rmSync(work, { recursive: true, force: true })
}
console.log(failed ? `iOS Simulator: ${failed} check(s) failed` : 'iOS Simulator: all checks passed')
process.exit(failed ? 1 : 0)
