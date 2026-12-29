// UI over the air on the iPhone app, in the iOS Simulator on a Mac reached over SSH: an app built
// with a UI key (apps/desktop/src-tauri/ui-pubkey.txt) takes a signed bundle from a throwaway hub,
// runs it from its next start, tells the hub, and moves to a newer one when the page chooses to.
// Then, with that app still paired and a bundle running: the page's process ended by the system, and
// a memory warning (ios-page-lost.ts); and before that a page fetched while the app is not used (ios-night.ts). Exits 1 when a check fails.
//
//   node --import tsx tests/apps-e2e/ios-ota.ts --key <the matching ed25519 private key, PEM> --dist <the built web app> \
//        [--mac mac] [--app '~/vocorum-staging.noindex/ios-sim/VocorumSimulator.app'] [--keep]
//
// The bundles are the given web app with one marker added, so the page shows which one runs. The
// Simulator has no WebDriver: each start is given a script the page runs (see ios-sim.ts).

import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { HUB_API } from '../../src/ui-bundles.ts'
import { nightFetch } from './ios-night.ts'
import { pageLost } from './ios-page-lost.ts'
import { SIM_INSTALL } from './sim-install.ts'

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1]! : fallback
}
const mac = arg('mac', 'mac')
const app = arg('app', '~/vocorum-staging.noindex/ios-sim/VocorumSimulator.app')
const keep = process.argv.includes('--keep')
if (!arg('key', '') || !arg('dist', '')) throw new Error('--key <private key PEM> --dist <web app folder>')
const key = crypto.createPrivateKey(fs.readFileSync(arg('key', '')))
const dist = arg('dist', '')
const BUNDLE = 'dev.xipz.vocorum'
const T = '/tmp/vocorum-ios-ota'

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-ios-ota-'))
fs.mkdirSync(path.join(folder, 'manifests'), { recursive: true })
fs.mkdirSync(path.join(folder, 'bundles'), { recursive: true })
fs.mkdirSync(path.join(folder, 'files'), { recursive: true })
process.env['VOCORUM_UI_BUNDLES'] = folder
const { throwawayHub } = await import('./hub.ts')

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const ssh = (script: string) => execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', mac, '/bin/bash', '-s'], { input: `set -euo pipefail\n${SIM_INSTALL}\n${script}\n`, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex')
const files = (dir: string, base = dir): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name))]))

let failed = 0
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`)
}

// A bundle of the web app whose page writes `marker` on <html>.
// `single`: the one file that is new lies by itself too, as the publisher leaves it. Else the hub has the archive alone.
function publish(seq: number, marker: string, single = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-ui-src-'))
  fs.cpSync(dist, dir, { recursive: true })
  const index = path.join(dir, 'index.html')
  fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace('<html', `<html data-ui-marker="${marker}"`))
  const list = files(dir).sort()
  const hashes = Object.fromEntries(list.map((f) => [f, sha(fs.readFileSync(path.join(dir, f)))]))
  const archive = path.join(folder, 'tmp.tgz')
  const names = path.join(folder, 'tmp.list')
  fs.writeFileSync(names, list.join('\n') + '\n')
  execFileSync('tar', ['-czf', archive, '--owner=0', '--group=0', '-C', dir, '-T', names])
  const bundleSha = sha(fs.readFileSync(archive))
  fs.renameSync(archive, path.join(folder, 'bundles', bundleSha))
  if (single) fs.writeFileSync(path.join(folder, 'files', `${hashes['index.html']}.br`), zlib.brotliCompressSync(fs.readFileSync(index)))
  const manifest = Buffer.from(JSON.stringify({ seq, commit: marker, built_at: new Date().toISOString(), shell: { min: '0.0.0', max: '99.0.0' }, hub_api: HUB_API, bundle_sha256: bundleSha, files: hashes }))
  fs.writeFileSync(path.join(folder, 'manifests', `${seq}.sig`), crypto.sign(null, manifest, key).toString('base64'))
  fs.writeFileSync(path.join(folder, 'manifests', `${seq}.json`), manifest)
  fs.rmSync(dir, { recursive: true, force: true })
}

// What the page does at each start: signed in, it waits until the app has bundle `want` ready or
// running, says what it sees, and with `move` does what the page does when it chooses to move.
const pageScript = (want: number, move: boolean) => `
  const out = {}
  const info = () => fetch('/app/info').then((r) => r.json())
  try {
    for (let i = 0; i < 90; i++) {
      const s = await fetch('/client/auth/status').then((r) => r.json()).catch(() => ({}))
      if (s.signedIn) { out.signedIn = true; break }
      await new Promise((r) => setTimeout(r, 1000))
    }
    let ui = (await info()).ui
    for (let i = 0; i < 120 && ui.ready !== ${want} && ui.running !== ${want}; i++) {
      await new Promise((r) => setTimeout(r, 1000))
      ui = (await info()).ui
    }
    out.ui = ui
    out.marker = document.documentElement.dataset.uiMarker ?? null
    out.drawn = document.getElementById('root')?.childElementCount ?? 0
  } catch (e) {
    out.error = String(e)
  }
  await fetch('/app/e2e/report', { method: 'POST', body: JSON.stringify(out) })
  if (${move} && out.ui && out.ui.ready === ${want}) window.__TAURI_INTERNALS__.invoke('ui_apply').then(() => location.reload())
`

type Report = { signedIn?: boolean; ui?: { running: number | null; ready: number | null; builtin: number }; marker?: string | null; drawn?: number; error?: string }
// One start of the app with a page script; the report that satisfies `done`, or the last one seen.
async function start(want: number, move: boolean, done: (r: Report) => boolean, link?: string): Promise<Report | null> {
  launch(pageScript(want, move), link)
  let last: Report | null = null
  for (let i = 0; i < 70; i++) {
    await sleep(3000)
    last = posted<Report>() ?? last
    if (last && done(last)) return last
  }
  return last
}

// Starts the app afresh with a script its page runs each time it loads.
function launch(script: string, link?: string, env = '') {
  execFileSync('ssh', ['-o', 'BatchMode=yes', mac, `cat > ${T}/script.js`], { input: script })
  if (link) execFileSync('ssh', ['-o', 'BatchMode=yes', mac, `umask 077; cat > ${T}/link`], { input: link })
  ssh(`
    cd ${T}; udid=$(cat udid)
    xcrun simctl terminate "$udid" ${BUNDLE} 2>/dev/null || true
    data=$(xcrun simctl get_app_container "$udid" ${BUNDLE} data 2>/dev/null) && rm -f "$data/tmp/e2e-report.json"
    ${env} SIMCTL_CHILD_VOCORUM_E2E_EVAL="$(cat script.js)" xcrun simctl launch --stderr=${T}/stderr.log "$udid" ${BUNDLE} ${link ? '--pair "$(cat link)"' : ''} >/dev/null
    rm -f link
  `)
}

// What the page's script last posted (POST /app/e2e/report), or null when it has not yet.
function posted<R>(): R | null {
  const text = ssh(`udid=$(cat ${T}/udid); data=$(xcrun simctl get_app_container "$udid" ${BUNDLE} data 2>/dev/null) && cat "$data/tmp/e2e-report.json" 2>/dev/null || true`)
  return text.trim() ? (JSON.parse(text) as R) : null
}

const hub = await throwawayHub()
const listener = hub.hub.privateListener!
const forward = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-N', '-R', `${listener.port}:127.0.0.1:${listener.port}`, '-R', `${listener.httpPort}:127.0.0.1:${listener.httpPort}`, mac], { stdio: 'ignore' })
const reports = () => hub.hub.uiBundles.kept()
try {
  // The first bundle waits before the app starts, so its first check (15 s after the start) finds it.
  publish(1, 'one', false)
  const runtime = ssh(`
    rm -rf ${T} && mkdir -p ${T} && cd ${T}
    runtime=$(xcrun simctl list runtimes -j | /usr/bin/python3 -c "import json, sys; r = [x for x in json.load(sys.stdin)['runtimes'] if x['isAvailable'] and x['platform'] == 'iOS']; print(sorted(r, key=lambda x: x['version'])[-1]['identifier'])")
    udid=$(xcrun simctl create ${JSON.stringify(`Vocorum test ota ${process.pid}`)} com.apple.CoreSimulator.SimDeviceType.iPhone-17 "$runtime")
    echo "$udid" > udid
    xcrun simctl boot "$udid"
    xcrun simctl bootstatus "$udid" -b >/dev/null
    sim_app_install "$udid" ${app} ${BUNDLE}
    echo "$runtime"
  `).trim()
  console.log(`Simulator: iPhone 17, ${runtime.split('.').pop()}`)

  const first = await start(1, false, (r) => r.ui?.ready === 1 || Boolean(r.error), await hub.pairLink('iPhone simulator'))
  const said = first?.signedIn === true ? '' : ssh(`grep -a "\\[vocorum\\]" ${T}/stderr.log 2>/dev/null | tail -3 || true`).trim()
  check('signs in to the hub', first?.signedIn === true, said.slice(0, 300))
  check('the app takes a signed bundle from the hub and keeps it waiting', first?.ui?.ready === 1 && first.ui.running === null && first.marker === null, JSON.stringify(first))

  const second = await start(1, false, (r) => r.ui?.running === 1 || Boolean(r.error))
  check('its next start runs the waiting interface, and the page draws', second?.ui?.running === 1 && second.ui.ready === null && second.marker === 'one' && (second.drawn ?? 0) > 0, JSON.stringify(second))
  let heard = false
  for (let i = 0; i < 30 && !heard; i++) {
    heard = reports().some((r) => r.seq === 1 && r.status === 'loaded')
    if (!heard) await sleep(1000)
  }
  check('the hub hears that it loaded', heard, JSON.stringify(reports()))

  // A newer one while the app runs: the hub announces it, the page moves, the new page says so.
  publish(2, 'two')
  const third = await start(2, true, (r) => (r.ui?.running === 2 && r.marker === 'two') || Boolean(r.error))
  check('a newer bundle is taken while the app runs, and the page moves to it', third?.ui?.running === 2 && third.marker === 'two' && (third.drawn ?? 0) > 0, JSON.stringify(third))
  await sleep(4000)
  const fourth = await start(2, false, (r) => r.ui?.running === 2 || Boolean(r.error))
  check('it is kept over a restart', fourth?.ui?.running === 2 && fourth.marker === 'two', JSON.stringify(fourth))

  await nightFetch({ hub: hub.hub, owner: hub.ownerId, publish, ssh, launch: (script, env) => launch(script, undefined, env), said: posted, check, sleep, udidFile: `${T}/udid`, bundle: BUNDLE })

  // With the Simulator, the paired app and a running bundle at hand: the page's process ended by the system.
  await pageLost({ ssh, launch, said: posted, reports, check, sleep, udidFile: `${T}/udid`, bundle: BUNDLE })
} finally {
  if (!keep) {
    try {
      ssh(`udid=$(cat ${T}/udid 2>/dev/null || true); if [ -n "$udid" ]; then xcrun simctl shutdown "$udid" 2>/dev/null || true; xcrun simctl delete "$udid" 2>/dev/null || true; fi; rm -rf ${T}`)
    } catch {}
  }
  forward.kill()
  await hub.stop()
  fs.rmSync(folder, { recursive: true, force: true })
}
console.log(failed ? `iOS UI over the air: ${failed} check(s) failed` : 'iOS UI over the air: all checks passed')
process.exit(failed ? 1 : 0)
