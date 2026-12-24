// A trackpad's strokes on an iPad: up and down scroll a list, and arrive as up and down, however it is held.
// Up to 0.2.97 the app's window was made before iPadOS had connected its scene (Info.ios.plist), and held sideways up
// and down arrived as left and right: no list moved. Real strokes through XCTest, in an iPad Simulator on a Mac over SSH:
//
//   node --import tsx tests/apps-e2e/ios-strokes.ts [--mac mac] [--app '~/vocorum-staging.noindex/ios-sim/VocorumSimulator.app']
//
// And what the app tells its page arrives while a finger scrolls: the voice in a talk stood still with every stroke
// (Xipz, 24 Dec), as nothing the app says was handed over while iOS followed the finger (crates/tao/UPSTREAM.md).
//
// No hub is needed: a long list is laid over the sign-in screen, in the app's own web view.

import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { SIM_INSTALL } from './sim-install.ts'

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1]! : fallback
}
const mac = arg('mac', 'mac')
const app = arg('app', '~/vocorum-staging.noindex/ios-sim/VocorumSimulator.app')
const BUNDLE = 'dev.xipz.vocorum'
const DIR = '/tmp/vocorum-ios-strokes'
const HEAVY = '/usr/bin/lockf -k "$HOME/vocorum-staging.noindex/heavy.lock"'
const ssh = (script: string) => execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', mac, '/bin/bash', '-s'], { input: `set -euo pipefail\nexport PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin\n${SIM_INSTALL}\n${script}\n`, encoding: 'utf8', maxBuffer: 64 << 20 })

let failed = 0
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`)
}

type Row = { at: number; x: number; y: number; top: number }
// 400 rows, open in the middle; every wheel event with its time, its two ways and where the list stands.
const page = `
  const list = document.createElement('div')
  list.style.cssText = 'position:fixed;inset:0;overflow-y:auto;background:#111;color:#aaa;z-index:99999'
  list.innerHTML = Array.from({ length: 400 }, (_, i) => '<p style="margin:0;padding:10px">Row ' + i + '<br>second line</p>').join('')
  document.body.append(list)
  list.scrollTop = 11000
  const rows = []
  window.told = []
  const add = (x, y) => rows.push({ at: Date.now(), x, y, top: Math.round(list.scrollTop) })
  addEventListener('wheel', (e) => add(e.deltaX, e.deltaY), { capture: true, passive: true })
  list.addEventListener('scroll', () => add(0, 0))
  setInterval(() => fetch('/app/e2e/report', { method: 'POST', body: JSON.stringify(window.andTold ? { rows, told } : rows) }).catch(() => {}), 500)
`

const run = (test: string, env = '') => ssh(`
  cd ${DIR}; udid=$(cat udid)
  ${env} xcodebuild test-without-building -project Strokes.xcodeproj -scheme Strokes -destination "id=$udid" -derivedDataPath dd -only-testing:Strokes/Strokes/${test} </dev/null >test.log 2>&1 || { grep -E 'error:' test.log | head -5 >&2; exit 1; }
  grep -oE '(FRAME|STROKE) .*' test.log || true
`)

function held(from: string, then = '') {
  const name = then ? `turned from ${from} to ${then} while open` : `held ${from}`
  ssh(`xcrun simctl terminate "$(cat ${DIR}/udid)" ${BUNDLE} 2>/dev/null || true`)
  run('testHold', `TEST_RUNNER_HOLD=${from}`)
  ssh(`
    udid=$(cat ${DIR}/udid); data=$(xcrun simctl get_app_container "$udid" ${BUNDLE} data)
    rm -f "$data/tmp/e2e-report.json"
    SIMCTL_CHILD_VOCORUM_E2E_EVAL="$(cat ${DIR}/page.js)" xcrun simctl launch --terminate-running-process "$udid" ${BUNDLE} >/dev/null
    for i in $(seq 60); do [ -s "$data/tmp/e2e-report.json" ] && exit 0; sleep 0.5; done; echo 'the page never reported' >&2; exit 1
  `)
  const said = run('testStrokes', `TEST_RUNNER_THEN=${then}`)
  const rows = JSON.parse(ssh(`sleep 1; cat "$(xcrun simctl get_app_container "$(cat ${DIR}/udid)" ${BUNDLE} data)/tmp/e2e-report.json"`)) as Row[]
  const [, wide, high] = (said.match(/FRAME (\d+)x(\d+)/) ?? []).map(Number)
  const upright = (then || from) === 'upright'
  check(`${name}: the app is turned so`, upright ? wide! < high! : wide! > high!, `${wide}x${high}`)
  const strokes = [...said.matchAll(/STROKE (\w+) (\d+)/g)].map((m) => ({ way: m[1]!, at: Number(m[2]) }))
  for (const way of ['start', 'end', 'side']) {
    const mine = strokes.flatMap((s, i) => (s.way === way ? [rows.filter((r) => r.at >= s.at && r.at < (strokes[i + 1]?.at ?? Infinity))] : []))
    const sum = (key: 'x' | 'y') => mine.map((r) => Math.round(r.reduce((n, e) => n + e[key], 0)))
    const moved = mine.map((r) => (r.length ? r.at(-1)!.top - r[0]!.top : 0))
    const [x, y] = [sum('x'), sum('y')], detail = `x ${x} y ${y}, list moved ${moved}`
    if (way === 'side') check(`${name}: a stroke to the side stays one`, y.every((n) => n === 0) && x.some((n) => n !== 0) && moved.every((n) => n === 0), detail)
    else check(`${name}: a stroke towards the ${way} scrolls the list there`, x.every((n) => n === 0) && y.every((n) => (way === 'start' ? n <= 0 : n >= 0)) && moved.some((n) => (way === 'start' ? n < -100 : n > 100)), detail)
  }
}

// The app hands the page a word ten times a second; how long the page waited for one while the list moved.
function heard() {
  ssh(`
    udid=$(cat ${DIR}/udid); data=$(xcrun simctl get_app_container "$udid" ${BUNDLE} data); door="$data/tmp/door"
    rm -rf "$data/tmp/e2e-report.json" "$door"; mkdir -p "$door"
    SIMCTL_CHILD_VOCORUM_E2E_DOOR="$door" SIMCTL_CHILD_VOCORUM_E2E_EVAL="window.andTold = true; $(cat ${DIR}/page.js)" xcrun simctl launch --terminate-running-process "$udid" ${BUNDLE} >/dev/null
    for i in $(seq 60); do [ -s "$data/tmp/e2e-report.json" ] && break; sleep 0.5; done
    (for i in $(seq 1200); do [ -d "$door" ] || break; printf 'own\nwindow.told?.push(Date.now())' > "$door/new"; mv "$door/new" "$door/ask-$i.js"; sleep 0.1; done) >/dev/null 2>&1 &
  `)
  const strokes = run('testFinger').split('\n').filter((l) => l.startsWith('STROKE')).map((l) => ({ name: l.split(' ')[1]!, at: Number(l.split(' ')[2]) }))
  const { rows, told } = JSON.parse(ssh(`sleep 1; data=$(xcrun simctl get_app_container "$(cat ${DIR}/udid)" ${BUNDLE} data); cat "$data/tmp/e2e-report.json"; rm -rf "$data/tmp/door"`)) as { rows: Row[]; told: number[] }
  for (const [i, { name, at }] of strokes.entries()) {
    const moved = rows.filter((r) => r.at >= at && r.at < (strokes[i + 1]?.at ?? Infinity))
    const from = moved[0]?.at ?? 0, to = moved.at(-1)?.at ?? 0
    const words = [from, ...told.filter((t) => t > from && t < to), to]
    const longest = Math.max(...words.slice(1).map((t, k) => t - words[k]!))
    check(`a finger scrolls (${name}): what the app says still arrives`, to - from > 700 && longest < 600, `moved for ${to - from} ms, ${words.length - 2} words, longest wait ${longest} ms`)
  }
}

try {
  ssh(`rm -rf ${DIR}; mkdir -p ${DIR}`)
  const files = execFileSync('tar', ['-cf', '-', '-C', path.join(import.meta.dirname, 'ios-strokes'), '.'])
  execFileSync('ssh', ['-o', 'BatchMode=yes', mac, `tar -xf - -C ${DIR}`], { input: files })
  execFileSync('ssh', ['-o', 'BatchMode=yes', mac, `cat > ${DIR}/page.js`], { input: page })
  ssh(`
    cd ${DIR}
    xcodegen generate -q </dev/null
    ${HEAVY} xcodebuild build-for-testing -project Strokes.xcodeproj -scheme Strokes -destination 'generic/platform=iOS Simulator' -derivedDataPath dd CODE_SIGNING_ALLOWED=NO </dev/null >build.log 2>&1 || { grep error: build.log | head -5 >&2; exit 1; }
    runtime=$(xcrun simctl list runtimes -j | /usr/bin/python3 -c "import json, sys; r = [x for x in json.load(sys.stdin)['runtimes'] if x['isAvailable'] and x['platform'] == 'iOS']; print(sorted(r, key=lambda x: x['version'])[-1]['identifier'])")
    udid=$(xcrun simctl create "Vocorum strokes $$" com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M4-16GB "$runtime")
    echo "$udid" > udid
    ${HEAVY} xcrun simctl bootstatus "$udid" -b >/dev/null
    sim_app_install "$udid" ${app} ${BUNDLE}
  `)
  held('upright')
  held('left')
  held('right')
  held('left', 'upright')
  heard()
} finally {
  try {
    ssh(`udid=$(cat ${DIR}/udid 2>/dev/null || true); if [ -n "$udid" ]; then xcrun simctl shutdown "$udid" 2>/dev/null || true; xcrun simctl delete "$udid" 2>/dev/null || true; fi; rm -rf ${DIR}`)
  } catch {}
}
console.log(failed ? `iPad strokes: ${failed} check(s) failed` : 'iPad strokes: all checks passed')
process.exit(failed ? 1 : 0)
