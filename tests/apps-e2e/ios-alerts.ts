// Alerts through Apple, the app's side, on the iPhone app in the iOS Simulator (apps/desktop/src-tauri/alerts/ios,
// photos/ios/Sources/Push.swift, src/events.rs), against a throwaway hub and a stand-in for Apple's service.
//
//   node --import tsx tests/apps-e2e/ios-alerts.ts --app <Vocorum.app on the Mac>
//
// The Simulator gets a real address from Apple, but a push put in with `simctl push` does not start the
// extension, so the words opened on a phone are not shown here: tests/locked-alerts.test.ts has the lock,
// and the rest needs a phone and a key.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http2 from 'node:http2'
import type net from 'node:net'
import path from 'node:path'
import { keepAppleKey } from '../../src/apple-push.ts'
import { throwawayHub } from './hub.ts'
import { SIM_INSTALL } from './sim-install.ts'

const at = process.argv.indexOf('--app')
const app = at > 0 ? process.argv[at + 1] : undefined
if (!app) throw new Error('usage: ios-alerts.ts --app <Vocorum.app on the Mac>')
const BUNDLE = 'dev.xipz.vocorum', D = '/tmp/vocorum-ios-alerts'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const ssh = (script: string) => execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', 'mac', '/bin/bash', '-s'], { input: `set -euo pipefail\n${SIM_INSTALL}\nudid=$(cat ${D}/udid 2>/dev/null || true)\n${script}\n`, encoding: 'utf8' })
const put = (name: string, input: string) => execFileSync('ssh', ['-o', 'BatchMode=yes', 'mac', `umask 077; mkdir -p ${D}; cat > ${D}/${name}`], { input })
let failed = 0
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`)
}
const until = async <T>(what: () => T | Promise<T>, ms = 30_000): Promise<T | null> => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
    const got = await what()
    if (got) return got
  }
  return null
}

// Apple's stand-in keeps what it is given.
const taken: Array<{ path: string; text: string }> = []
const apple = http2.createServer()
apple.on('stream', (stream, headers) => {
  let text = ''
  stream.on('error', () => {})
  stream.setEncoding('utf8')
  stream.on('data', (chunk: string) => { text += chunk })
  stream.on('end', () => {
    taken.push({ path: String(headers[':path']), text })
    stream.respond({ ':status': 200 })
    stream.end()
  })
})
await new Promise<void>((resolve) => apple.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${(apple.address() as net.AddressInfo).port}`
const hub = await throwawayHub({ appleHosts: { sandbox: base, production: `${base}0` }, answerMs: 3000 })
const key = path.join(hub.paths.root, 'AuthKey_ABC123DEFG.p8')
fs.writeFileSync(key, crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string)
keepAppleKey(hub.paths.applePush, 'sandbox', key, { team: 'TEAM123456' })

const listener = hub.hub.privateListener!
let forward: ChildProcess | undefined
const address = async () => (await hub.hub.store.pushSubscriptions())[0] ?? null
const owed = async () => (await hub.hub.store.db.execute('SELECT id FROM owed_alerts')).rows.length
// What stands in Notification Centre: the system's own list on the simulator's disk, as text.
const standing = () => ssh(`
  /usr/bin/python3 - "$HOME/Library/Developer/CoreSimulator/Devices/$udid/data/Library/UserNotifications" <<'PY'
import plistlib, sys
from pathlib import Path
for f in Path(sys.argv[1]).glob("*/DeliveredNotifications.plist"):
    all = plistlib.loads(f.read_bytes())["$objects"]
    for o in all:
        if isinstance(o, dict) and "NS.keys" in o:
            for k, v in zip(o["NS.keys"], o["NS.objects"]):
                if all[k.data] == "AppNotificationMessage": print(all[v.data])
PY`)
const count = (words: string) => standing().split('\n').filter((l) => l.includes(words)).length
const pid = () => ssh(`xcrun simctl spawn "$udid" launchctl list | awk '/UIKitApplication:${BUNDLE}/ {print $1}'`).trim()
const launch = (script: string, more = '') => {
  put('page.js', `(async () => { const out = {}; try { for (let i = 0; i < 90; i++) { const s = await fetch('/client/auth/status').then((r) => r.json()).catch(() => ({})); if (s.signedIn) break; await new Promise((r) => setTimeout(r, 1000)) }; await new Promise((r) => setTimeout(r, 2500)); ${script}; out.done = true } catch (e) { out.error = String(e) } await fetch('/app/e2e/report', { method: 'POST', body: JSON.stringify(out) }) })()`)
  ssh(`data=$(xcrun simctl get_app_container "$udid" ${BUNDLE} data 2>/dev/null || true); [ -n "$data" ] && rm -f "$data/tmp/e2e-report.json"
    SIMCTL_CHILD_VOCORUM_E2E_ALERTS=1 SIMCTL_CHILD_VOCORUM_E2E_EVAL="$(cat ${D}/page.js)" xcrun simctl launch --terminate-running-process "$udid" ${BUNDLE} ${more} >/dev/null`)
}
const said = () => until(() => {
  const text = ssh(`data=$(xcrun simctl get_app_container "$udid" ${BUNDLE} data) && cat "$data/tmp/e2e-report.json" 2>/dev/null || true`)
  return text.trim() ? (JSON.parse(text) as { done?: boolean; error?: string }) : null
}, 120_000)
const inFront = () => until(async () => { const d = (await hub.hub.store.listDevices()).find((x) => x.kind === 'app'); return d && hub.hub.events.inFront(d.id) ? d.id : null })
const you = `<@${hub.ownerId}>`

try {
  forward = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-N', '-R', `${listener.port}:127.0.0.1:${listener.port}`, '-R', `${listener.httpPort}:127.0.0.1:${listener.httpPort}`, 'mac'], { stdio: 'ignore' })
  await sleep(2500)
  put('link', await hub.pairLink('iPhone alerts'))
  ssh(`runtime=$(xcrun simctl list runtimes -j | /usr/bin/python3 -c "import json, sys; r = [x for x in json.load(sys.stdin)['runtimes'] if x['isAvailable'] and x['platform'] == 'iOS']; print(sorted(r, key=lambda x: x['version'])[-1]['identifier'])")
    udid=$(xcrun simctl create "Vocorum test alerts $$" com.apple.CoreSimulator.SimDeviceType.iPhone-17 "$runtime"); echo "$udid" > ${D}/udid
    xcrun simctl boot "$udid"; xcrun simctl bootstatus "$udid" -b >/dev/null
    sim_app_install "$udid" ${app} ${BUNDLE}`)
  launch(`location.hash = '#/c/${hub.demo.kimaki.id}'`, `--pair "$(cat ${D}/link)"; rm -f ${D}/link`)
  await said()

  const first = await until(address, 150_000)
  check('the app tells the hub where Apple reaches it', Boolean(first && /\/3\/device\/[0-9a-f]{64,}$/.test(first.endpoint) && Buffer.from(first.p256dh, 'base64url').length === 65 && Buffer.from(first.auth, 'base64url').length === 16), first ? `${first.endpoint.split('/').at(-1)!.length} characters` : 'no address')
  const device = await inFront()
  check('the app is in front', Boolean(device))

  // In front: the open connection brings it, Apple is not asked, and the app's answer clears it.
  await hub.demo.website.send(`${you} the first alert`)
  check('an alert is shown by the app itself', Boolean(await until(() => count('the first alert') === 1)), `${count('the first alert')}`)
  check('Apple is not asked, and nothing stays owed', taken.length === 0 && Boolean(await until(async () => (await owed()) === 0)), `${taken.length} pushes, ${await owed()} owed`)

  // The same alert once more, as when the answer was lost.
  const again = { alert_id: 'e2e-one', kind: 'mention', title: 'website', body: 'the same alert', tag: hub.demo.website.id, url: '/', channel_id: hub.demo.website.id, guild_id: null, message_id: null }
  const tell = () => hub.hub.events.notifyApps(again, { devices: new Set([device!]) }, new Set())
  tell()
  await until(() => count('the same alert') === 1)
  tell()
  await sleep(4000)
  check('an alert that comes twice is shown once', count('the same alert') === 1, `${count('the same alert')}`)

  // A push while the app is in front: it stays running.
  const before = pid()
  put('push.json', JSON.stringify({ aps: { alert: 'New message', 'mutable-content': 1, sound: 'default' }, w: 'bm90IGFuIGFsZXJ0' }))
  ssh(`xcrun simctl push "$udid" ${BUNDLE} ${D}/push.json >/dev/null`)
  await sleep(4000)
  check('an alert through Apple while the app is in front does not end it', Boolean(before) && pid() === before, `${before} then ${pid()}`)

  // Started afresh, the app still knows what it has shown: the Keychain holds it.
  launch(`location.hash = '#/c/${hub.demo.kimaki.id}'`)
  await said()
  await inFront()
  tell()
  await sleep(4000)
  check('after a new start the same alert is still not shown again', count('the same alert') === 1, `${count('the same alert')}`)
  const second = await address()
  check('and the address and key are the ones it had', second?.p256dh === first?.p256dh && second?.endpoint === first?.endpoint)

  // Two groups in the Keychain: the extension may read the alerts' one, and nothing else of the app's is in it.
  const groups = ssh(`sqlite3 "file:$HOME/Library/Developer/CoreSimulator/Devices/$udid/data/Library/Keychains/keychain-2-debug.db?mode=ro" "SELECT agrp, count(*) FROM genp WHERE agrp LIKE '%dev.xipz.vocorum%' GROUP BY agrp"`).trim().split('\n').map((l) => l.split('|') as [string, string])
  const [own, shared] = [groups.filter(([g]) => g.endsWith(BUNDLE)), groups.filter(([g]) => g.endsWith(`${BUNDLE}.alerts`))]
  check("the app's device key is not in the group the extension reads", Number(own[0]?.[1]) > 0 && Number(shared[0]?.[1]) === 2 && groups.length === 2, groups.map(([g, n]) => `${g.replace(/^[^.]*\./, '')} ${n}`).join(', '))

  // Behind another app: Apple brings it, in words it cannot read.
  ssh('xcrun simctl launch "$udid" com.apple.Preferences >/dev/null')
  await until(() => !hub.hub.events.inFront(device!))
  await hub.demo.website.send(`${you} the gate code is 4711`)
  const push = await until(() => taken[0])
  check('with the app behind another one the alert goes through Apple', Boolean(push && first?.endpoint.endsWith(push.path)), `${taken.length} pushes`)
  check('and Apple can read none of it', Boolean(push && !/4711|gate|website/.test(push.text) && Buffer.from(JSON.parse(push.text).w, 'base64').length === 2151))

  // Back in the app: what Apple never showed is told now. Opening its chat clears its alerts.
  launch(`location.hash = '#/c/${hub.demo.kimaki.id}'`)
  await said()
  check('back in the app, an alert that never arrived is told', Boolean(await until(() => count('the gate code is 4711') === 1)), `${count('the gate code is 4711')}`)
  launch(`location.hash = '#/c/${hub.demo.website.id}'; await new Promise((r) => setTimeout(r, 4000))`)
  await said()
  check('opening the chat takes its alerts away', Boolean(await until(() => count('the gate code is 4711') + count('the first alert') === 0)), `${count('the gate code is 4711')} left`)

  // Off on this device: the hub has no address any more. On again: a new key.
  launch(`await window.__TAURI_INTERNALS__.invoke('set_alerts', { on: false })`)
  await said()
  check('alerts turned off here: the hub forgets the address', Boolean(await until(async () => !(await address()))))
  launch('')
  await said()
  await sleep(5000)
  check('and it stays forgotten at the next start', !(await address()))
  launch(`await window.__TAURI_INTERNALS__.invoke('set_alerts', { on: true })`)
  await said()
  const third = await until(address, 40_000)
  check('turned on again: an address with a new key', Boolean(third && third.p256dh !== first?.p256dh))
} catch (error) {
  failed++
  console.log('STOPPED', String(error).slice(0, 900))
} finally {
  if (process.env.KEEP_SIM !== '1') try { ssh(`[ -n "$udid" ] && { xcrun simctl shutdown "$udid" || true; xcrun simctl delete "$udid" || true; }; rm -rf ${D}`) } catch {}
  forward?.kill()
  apple.close()
  await hub.stop()
}
console.log(failed ? `alerts: ${failed} failed` : 'alerts: all passed')
process.exit(failed ? 1 : 0)
