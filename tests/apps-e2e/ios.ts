// The iPhone app in a Simulator of its own on a Mac reached over SSH, asked through the files of e2e.rs. A Simulator uses
// the Mac's own network, so the hubs' ports are forwarded to the Mac's loopback, as for the Mac app (mac.ts).

import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import readline from 'node:readline'
import { promisify } from 'node:util'
import { SIM_INSTALL } from './sim-install.ts'

const host = process.env['VOCORUM_E2E_MAC'] ?? 'mac'
const BUNDLE = 'dev.xipz.vocorum', T = process.env['VOCORUM_E2E_FOLDER'] ?? '/tmp/vocorum-ios-homes' // A walk of its own beside another: that one's start would take this one's Simulator away.
const options = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10']
const bash = (script: string) => execFileSync('ssh', [...options, host, '/bin/bash', '-s'], { input: `set -euo pipefail\n${SIM_INSTALL}\nT=${T}; udid=$(cat $T/udid 2>/dev/null || true)\n${script}\n`, encoding: 'utf8' }).trim()
const DATA = `data=$(xcrun simctl get_app_container "$udid" ${BUNDLE} data)`
/** What the app wrote in its log, its times with it: Tauri sends that to the system's log, not to where simctl looks for it. */
export const IOS_SAID = (since: string) => `xcrun simctl spawn "$udid" log show ${since} --style compact --predicate 'subsystem == "${BUNDLE}" AND eventMessage CONTAINS "[stderr]"' 2>/dev/null`
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The app a test was given, before it cleans or starts anything: one that is on the Mac. */
export function appOnMac(app: string | undefined) {
  if (!app?.endsWith('.app') || bash(`[ -d ${app} ] && echo there || true`) !== 'there') throw new Error(`Not an app on the Mac: ${app}`)
  return app
}

let forward: ChildProcess | null = null

/// `link` empty: started again as it is there. Alerts are allowed quietly, which shows no banner; with VOCORUM_E2E_ALERTS empty the app has to ask.
export async function launchIos({ app, link, ports, env = {}, device = process.env['VOCORUM_E2E_DEVICE'] ?? 'iPhone-17' }: { app: string; link: string; ports: (number | [there: number, here: number])[]; env?: Record<string, string>; device?: string }) {
  if (link) {
    cleanIos()
    execFileSync('ssh', [...options, host, `umask 077; mkdir -p ${T}; cat > ${T}/link`], { input: link })
    forward = spawn('ssh', [...options, '-o', 'ExitOnForwardFailure=yes', '-N', ...ports.map((p) => (typeof p === 'number' ? [p, p] : p)).flatMap(([there, here]) => ['-R', `127.0.0.1:${there}:127.0.0.1:${here}`]), host], { stdio: 'ignore' })
    await sleep(2500)
    if (forward.exitCode !== null) throw new Error('the SSH forward to the Mac did not start')
    bash(`
      runtime=$(xcrun simctl list runtimes -j | /usr/bin/python3 -c "import json, sys; r = [x for x in json.load(sys.stdin)['runtimes'] if x['isAvailable'] and x['platform'] == 'iOS']; print(sorted(r, key=lambda x: x['version'])[-1]['identifier'])")
      # A name the next run clears away, should this one be ended before it can (Max's Simulator scripts).
      udid=$(xcrun simctl create "Vocorum test homes" com.apple.CoreSimulator.SimDeviceType.${device} "$runtime"); echo "$udid" > $T/udid
      xcrun simctl boot "$udid"; xcrun simctl bootstatus "$udid" -b >/dev/null
      sim_app_install "$udid" ${app} ${BUNDLE}`)
  }
  const door = bash(`${DATA}; mkdir -p "$data/tmp/door"; rm -f "$data"/tmp/door/*; SIMCTL_CHILD_VOCORUM_E2E_DOOR="$data/tmp/door" ${Object.entries({ VOCORUM_E2E_ALERTS: '1', ...env }).filter(([, v]) => v).map(([k, v]) => `SIMCTL_CHILD_${k}=${v}`).join(' ')} xcrun simctl launch "$udid" ${BUNDLE} ${link ? '--pair "$(cat $T/link)"' : ''} >/dev/null; rm -f $T/link; echo "$data/tmp/door"`)
  // One connection for all that is asked: a line in, a line out.
  const line = spawn('ssh', [...options, host, `/bin/bash -c 'cd ${door} && while read -r n ask; do rm -f answer-*; echo "$ask" | base64 -D > new && mv new ask-$n.js; i=0; while [ ! -f answer-$n.json ] && [ $i -lt 160 ]; do sleep 0.05; i=$((i+1)); done; echo "$n $(base64 < answer-$n.json 2>/dev/null | tr -d "\\n")"; done'`], { stdio: ['pipe', 'pipe', 'ignore'] })
  const waiting = new Map<number, (answer: string | null) => void>()
  readline.createInterface({ input: line.stdout! }).on('line', (text) => {
    const [n, answer] = text.split(' ')
    waiting.get(Number(n))?.(answer ? Buffer.from(answer, 'base64').toString('utf8') : null)
  })
  return {
    ask: (n: number, script: string) => new Promise<string | null>((resolve) => {
      waiting.set(n, resolve)
      line.stdin!.write(`${n} ${Buffer.from(script).toString('base64')}\n`)
    }),
    // From the folder that holds the app's own as "config".
    sh: (script: string) => bash(`${DATA}; cd $T; ln -sfn "$data/Library/Application Support/${BUNDLE}" config; ${script}`),
    open: (url: string) => bash(`xcrun simctl openurl "$udid" ${JSON.stringify(url)}`),
    picture: (to: string) => bash(`xcrun simctl io "$udid" screenshot --type=png $T/shot.png >/dev/null 2>&1; cp $T/shot.png ${to}`),
    log: () => bash(`${IOS_SAID('--last 10m')} | tail -60`),
    async stop() {
      line.kill()
      bash(`xcrun simctl terminate "$udid" ${BUNDLE} >/dev/null 2>&1 || true`)
    },
  }
}

/** Hands on the Simulator that runs: one test of ios-strokes/Strokes.swift at a time, and what it says. */
export async function handsIos() {
  // Without holding this process up: the hub is in it, and the app is on its line.
  const later = (script: string) => {
    const all = promisify(execFile)('ssh', [...options, host, '/bin/bash', '-s'], { encoding: 'utf8', maxBuffer: 64 << 20 })
    all.child.stdin!.end(`set -euo pipefail\nexport PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin\ncd ${T}; udid=$(cat udid); cd strokes\n${script}\n`)
    return all.then((r) => r.stdout.trim())
  }
  const files = execFileSync('tar', ['-cf', '-', '-C', path.join(import.meta.dirname, 'ios-strokes'), '.'])
  execFileSync('ssh', [...options, host, `rm -rf ${T}/strokes; mkdir -p ${T}/strokes; tar -xf - -C ${T}/strokes`], { input: files })
  await later(`xcodegen generate -q </dev/null
    /usr/bin/lockf -k "$HOME/vocorum-staging.noindex/heavy.lock" xcodebuild build-for-testing -project Strokes.xcodeproj -scheme Strokes -destination 'generic/platform=iOS Simulator' -derivedDataPath dd CODE_SIGNING_ALLOWED=NO </dev/null >build.log 2>&1 || { grep error: build.log | head -5 >&2; exit 1; }`)
  return (test: string, env = '') => later(`${env} xcodebuild test-without-building -project Strokes.xcodeproj -scheme Strokes -destination "id=$udid" -derivedDataPath dd -only-testing:Strokes/Strokes/${test} </dev/null >test.log 2>&1 || { grep -E 'error:' test.log | head -5 >&2; exit 1; }
    grep -oE '^PRESSED .*' test.log || true`)
}

/// The Simulator is this test's own and goes with it. A made-up hub's certificate that it trusts goes first, whatever comes after.
export function cleanIos() {
  forward?.kill()
  forward = null
  bash(`if [ -n "$udid" ]; then xcrun simctl keychain "$udid" reset >/dev/null 2>&1 || true; ${process.env['VOCORUM_E2E_KEEP'] ? `${IOS_SAID('--last 2h')} > /tmp/vocorum-ios-homes.log || true; ` : ''}xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true; xcrun simctl delete "$udid" >/dev/null 2>&1 || true; fi; rm -rf $T`)
}
