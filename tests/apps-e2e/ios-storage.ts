// The iPhone app keeps the page's own storage (drafts and the outbox live there) through a force-quit,
// a phone restart and an app reinstall, and tells the page when he comes back to it (vocorum:resumed).
// Runs in an iOS Simulator on a Mac over SSH, with the app built for the Simulator (ios-sim-test.sh):
//
//   node --import tsx tests/apps-e2e/ios-storage.ts [--mac mac] [--app '~/vocorum-staging.noindex/ios-sim/VocorumSimulator.app']
//
// No hub is needed: the page loads its sign-in screen, which has the same origin and storage.

import { execFileSync } from 'node:child_process'
import { SIM_INSTALL } from './sim-install.ts'

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1]! : fallback
}
const mac = arg('mac', 'mac')
const app = arg('app', '~/vocorum-staging.noindex/ios-sim/VocorumSimulator.app')
const BUNDLE = 'dev.xipz.vocorum'
const token = `kept-${Date.now()}`
const ssh = (script: string) => execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', mac, '/bin/bash', '-s'], { input: `set -euo pipefail\n${SIM_INSTALL}\n${script}\n`, encoding: 'utf8' })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let failed = 0
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`)
}

// Writes the token (phase "write") or reads it back, and reports every vocorum:resumed it sees.
const script = (phase: string) => `
  const out = { phase: ${JSON.stringify(phase)}, resumed: [] }
  const post = () => fetch('/app/e2e/report', { method: 'POST', body: JSON.stringify(out) })
  const db = () => new Promise((ok, no) => { const r = indexedDB.open('vocorum-e2e', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
  const tx = async (mode, fn) => { const d = await db(); return new Promise((ok, no) => { const t = d.transaction('kv', mode); const q = fn(t.objectStore('kv')); t.oncomplete = () => ok(q && q.result); t.onerror = () => no(t.error) }) }
  try {
    if (out.phase === 'write') {
      localStorage.setItem('vocorum-e2e', ${JSON.stringify(token)})
      await tx('readwrite', (s) => s.put(${JSON.stringify(token)}, 'token'))
    }
    out.local = localStorage.getItem('vocorum-e2e')
    out.indexed = await tx('readonly', (s) => s.get('token'))
    out.features = (await fetch('/app/info').then((r) => r.json())).features
  } catch (e) { out.error = String(e) }
  addEventListener('vocorum:resumed', (e) => { out.resumed.push(e.detail); void post() })
  await post()
`

async function run(phase: string, before = '') {
  ssh(`
    udid=$(cat /tmp/vocorum-ios-storage/udid)
    ${before}
    data=$(xcrun simctl get_app_container "$udid" ${BUNDLE} data 2>/dev/null || true)
    [ -n "$data" ] && rm -f "$data/tmp/e2e-report.json"
    SIMCTL_CHILD_VOCORUM_E2E_EVAL="$(cat /tmp/vocorum-ios-storage/${phase}.js)" xcrun simctl launch --terminate-running-process "$udid" ${BUNDLE} >/dev/null
  `)
  return read(phase)
}

async function read(phase: string, want = (r: any) => r.phase === phase) {
  for (let i = 0; i < 40; i++) {
    await sleep(1500)
    const text = ssh(`udid=$(cat /tmp/vocorum-ios-storage/udid); data=$(xcrun simctl get_app_container "$udid" ${BUNDLE} data 2>/dev/null) && cat "$data/tmp/e2e-report.json" 2>/dev/null || true`)
    if (text.trim()) {
      const report = JSON.parse(text)
      if (want(report)) return report
    }
  }
  return null
}

try {
  execFileSync('ssh', ['-o', 'BatchMode=yes', mac, 'rm -rf /tmp/vocorum-ios-storage && mkdir -p /tmp/vocorum-ios-storage && cat > /tmp/vocorum-ios-storage/write.js'], { input: script('write') })
  execFileSync('ssh', ['-o', 'BatchMode=yes', mac, 'cat > /tmp/vocorum-ios-storage/read.js'], { input: script('read') })
  ssh(`
    runtime=$(xcrun simctl list runtimes -j | /usr/bin/python3 -c "import json, sys; r = [x for x in json.load(sys.stdin)['runtimes'] if x['isAvailable'] and x['platform'] == 'iOS']; print(sorted(r, key=lambda x: x['version'])[-1]['identifier'])")
    udid=$(xcrun simctl create "Vocorum storage $$" com.apple.CoreSimulator.SimDeviceType.iPhone-17 "$runtime")
    echo "$udid" > /tmp/vocorum-ios-storage/udid
    xcrun simctl boot "$udid"; xcrun simctl bootstatus "$udid" -b >/dev/null
    sim_app_install "$udid" ${app} ${BUNDLE}
  `)
  const written = await run('write')
  check('the page stores a draft', written?.local === token && written?.indexed === token, JSON.stringify(written).slice(0, 200))
  check('the app says it sends vocorum:resumed', (written?.features ?? []).includes('resumed'), JSON.stringify(written?.features))

  // To the background (Settings in front), then back to the app after 8 s (launched again, which brings
  // the running app to the front: a vocorum:// link from outside the app now stops at iOS's "Open in
  // Vocorum?" question, which nobody answers in a headless Simulator). Settings
  // starts cold in a new Simulator, so the app leaves the front only some seconds into the wait:
  // "away" is real but shorter than 8 s (1.7 s measured on 2 Dec).
  ssh(`udid=$(cat /tmp/vocorum-ios-storage/udid); xcrun simctl launch "$udid" com.apple.Preferences >/dev/null; sleep 8; xcrun simctl launch "$udid" ${BUNDLE} >/dev/null`)
  const back = await read('write', (r) => r.phase === 'write' && r.resumed.length > 0)
  const away = back?.resumed?.[0]?.hiddenMs
  check('coming back from the background fires vocorum:resumed with how long it was away', typeof away === 'number' && away > 0 && away <= 8500, JSON.stringify(back?.resumed))

  const quit = await run('read')
  check('kept after a force-quit', quit?.local === token && quit?.indexed === token, JSON.stringify(quit).slice(0, 160))
  const restarted = await run('read', 'xcrun simctl shutdown "$udid"; xcrun simctl boot "$udid"; xcrun simctl bootstatus "$udid" -b >/dev/null')
  check('kept after the phone restarts', restarted?.local === token && restarted?.indexed === token, JSON.stringify(restarted).slice(0, 160))
  const reinstalled = await run('read', `sim_app_install "$udid" ${app} ${BUNDLE}`)
  check('kept after the app is installed again (an update)', reinstalled?.local === token && reinstalled?.indexed === token, JSON.stringify(reinstalled).slice(0, 160))
} finally {
  try {
    ssh(`udid=$(cat /tmp/vocorum-ios-storage/udid 2>/dev/null || true); if [ -n "$udid" ]; then xcrun simctl shutdown "$udid" 2>/dev/null || true; xcrun simctl delete "$udid" 2>/dev/null || true; fi; rm -rf /tmp/vocorum-ios-storage`)
  } catch {}
}
console.log(failed ? `iOS storage: ${failed} check(s) failed` : 'iOS storage: all checks passed')
process.exit(failed ? 1 : 0)
