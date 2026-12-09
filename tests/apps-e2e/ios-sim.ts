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
import { frameProbe, judgeProbe, publishProbe } from './workspace-probe.ts'

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1]! : fallback
}
const mac = arg('mac', 'mac')
const app = arg('app', '~/vocorum-staging.noindex/ios-sim/Vocorum.app')
const keep = process.argv.includes('--keep')
const BUNDLE = 'dev.xipz.vocorum'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const ssh = (script: string) => execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', mac, '/bin/bash', '-s'], { input: `set -euo pipefail\n${script}\n`, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const sha = (data: Buffer) => crypto.createHash('sha256').update(data).digest('hex')

let failed = 0
function check(name: string, ok: boolean, detail = '') {
  if (!ok) failed++
  console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`)
}

// What the page does once it is signed in. It may only use what a page has.
const pageScript = (bigVideoName: string, probeUrl: string) => `
  const out = { errors: [] }
  const post = () => fetch('/app/e2e/report', { method: 'POST', body: JSON.stringify(out) })
  const inv = (c, a) => window.__TAURI_INTERNALS__.invoke(c, a)
  const channel = (events) => '__CHANNEL__:' + window.__TAURI_INTERNALS__.transformCallback((m) => events.push(m && m.message !== undefined ? m.message : m))
  const head = async (url) => { const r = await fetch(url); const b = new Uint8Array(await r.arrayBuffer()); const d = await crypto.subtle.digest('SHA-256', b); return { status: r.status, size: b.length, magic: [...b.slice(0, 12)].map((x) => x.toString(16).padStart(2, '0')).join(''), sha: [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('') } }
  try {
    for (let i = 0; i < 90; i++) {
      const s = await fetch('/client/auth/status').then((r) => r.json()).catch(() => ({}))
      if (s.signedIn) { out.signedIn = true; break }
      await new Promise((r) => setTimeout(r, 1000))
    }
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
      const upload = inv('photos_upload', { id: big.id, token: 't-cancel', progress: channel(events) }).then((att) => ({ att }), (e) => ({ error: String(e) }))
      for (let i = 0; i < 400 && !events.some((e) => e.sent > 0); i++) await new Promise((r) => setTimeout(r, 5))
      await inv('photos_upload_cancel', { token: 't-cancel' })
      out.cancel = { ...(await upload), events: events.length, last: events[events.length - 1] }
    }
    out.goneUpload = await inv('photos_upload', { id: 'bm90LWFuLWlk', token: 't-gone', progress: channel([]) }).then(() => 'uploaded', (e) => String(e))
    // Last: an agent's Workspace page in a frame tries to unpair the phone (workspace-probe.ts).
    out.workspace = { features: out.info.features, ...(await ${frameProbe(probeUrl)}), paired: (await fetch('/app/info').then((r) => r.json())).paired }
  } catch (e) {
    out.errors.push(String(e && e.stack || e))
  }
  await post()
  // After the report: Log Out, as the profile sheet does. The test checks from the hub's side that the
  // device was revoked there, not only forgotten by the app.
  try {
    out.logout = await fetch('/client/auth/logout', { method: 'POST' }).then((r) => r.status)
  } catch (e) {
    out.logout = String(e)
  }
`

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-ios-sim-'))
const hub = await throwawayHub()
const listener = hub.hub.privateListener!
const forward = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-N', '-R', `${listener.port}:127.0.0.1:${listener.port}`, '-R', `${listener.httpPort}:127.0.0.1:${listener.httpPort}`, mac], { stdio: 'ignore' })
const device = `Vocorum test ${process.pid}`
try {
  // Three files whose bytes are known: a PNG and a video are sent as they are, a HEIC as JPEG.
  const png = await sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 0, g: 210, b: 255 } } }).png().toBuffer()
  fs.writeFileSync(path.join(work, 'vocorum-test-png.png'), png)
  const wide = await sharp({ create: { width: 1600, height: 900, channels: 3, background: { r: 200, g: 60, b: 40 } } }).png().toBuffer()
  fs.writeFileSync(path.join(work, 'heic-source.png'), wide)
  // Noise does not compress, so two seconds are a few megabytes: enough to see progress and to cancel.
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'nullsrc=s=640x360:r=30,geq=random(1)*255:128:128', '-t', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '40M', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path.join(work, 'vocorum-test-video.mp4')])
  const video = fs.readFileSync(path.join(work, 'vocorum-test-video.mp4'))
  const link = await hub.pairLink('iPhone simulator')
  const probeUrl = await publishProbe(hub, 'forget_hub', {})
  const tarball = execFileSync('tar', ['-czf', '-', '-C', work, 'vocorum-test-png.png', 'heic-source.png', 'vocorum-test-video.mp4'], { maxBuffer: 256 * 1024 * 1024 })
  execFileSync('ssh', ['-o', 'BatchMode=yes', mac, 'rm -rf /tmp/vocorum-ios-sim && mkdir -p /tmp/vocorum-ios-sim && tar xzf - -C /tmp/vocorum-ios-sim'], { input: tarball })
  execFileSync('ssh', ['-o', 'BatchMode=yes', mac, 'cat > /tmp/vocorum-ios-sim/script.js'], { input: pageScript('vocorum-test-video.mp4', probeUrl) })
  execFileSync('ssh', ['-o', 'BatchMode=yes', mac, 'umask 077; cat > /tmp/vocorum-ios-sim/link'], { input: link })
  const booted = ssh(`
    cd /tmp/vocorum-ios-sim
    sips -s format heic heic-source.png --out vocorum-test-heic.heic >/dev/null
    runtime=$(xcrun simctl list runtimes -j | /usr/bin/python3 -c "import json, sys; r = [x for x in json.load(sys.stdin)['runtimes'] if x['isAvailable'] and x['platform'] == 'iOS']; print(sorted(r, key=lambda x: x['version'])[-1]['identifier'])")
    udid=$(xcrun simctl create ${JSON.stringify(device)} com.apple.CoreSimulator.SimDeviceType.iPhone-17 "$runtime")
    echo "$udid" > udid
    xcrun simctl boot "$udid"
    xcrun simctl bootstatus "$udid" -b >/dev/null
    xcrun simctl addmedia "$udid" vocorum-test-png.png vocorum-test-heic.heic vocorum-test-video.mp4
    xcrun simctl install "$udid" ${app}
    xcrun simctl privacy "$udid" grant photos ${BUNDLE}
    SIMCTL_CHILD_VOCORUM_E2E_EVAL="$(cat script.js)" xcrun simctl launch --stderr=/tmp/vocorum-ios-sim/stderr.log "$udid" ${BUNDLE} --pair "$(cat link)" >/dev/null
    rm -f link
    echo "$runtime"
  `).trim()
  console.log(`Simulator: iPhone 17, ${booted.split('.').pop()}`)

  let report: any = null
  for (let i = 0; i < 100 && !report; i++) {
    await sleep(3000)
    const text = ssh(`udid=$(cat /tmp/vocorum-ios-sim/udid); data=$(xcrun simctl get_app_container "$udid" ${BUNDLE} data 2>/dev/null) && cat "$data/tmp/e2e-report.json" 2>/dev/null || true`)
    if (text.trim()) report = JSON.parse(text)
  }
  if (!report) throw new Error('the app never reported (five minutes)')
  fs.writeFileSync(arg('report', path.join(os.tmpdir(), 'vocorum-ios-sim-report.json')), JSON.stringify(report, null, 2))

  const names = (report.recent ?? []).map((i: any) => i.name)
  const item = (name: string) => (report.recent ?? []).find((i: any) => i.name === name)
  const upload = (name: string) => (report.uploads ?? []).find((u: any) => u.name === name)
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
  const leftover = ssh(`udid=$(cat /tmp/vocorum-ios-sim/udid); data=$(xcrun simctl get_app_container "$udid" ${BUNDLE} data); ls "$data/tmp/photo-uploads" 2>/dev/null | wc -l`).trim()
  check('no temporary file is left on the phone', leftover === '0', `${leftover} left`)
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
