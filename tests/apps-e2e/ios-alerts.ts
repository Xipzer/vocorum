// Alerts through Apple, the app's side, on the iPhone app in the iOS Simulator (apps/desktop/src-tauri/alerts/ios,
// photos/ios/Sources/Push.swift, src/events.rs), against a throwaway hub and a stand-in for Apple's service.
//
//   node --import tsx tests/apps-e2e/ios-alerts.ts --app <Vocorum.app on the Mac>
//
// The Simulator gets a real address from Apple, but a push put in with `simctl push` does not start the
// extension, so the words opened on a phone are not shown here: tests/locked-alerts.test.ts has the lock,
// and the rest needs a phone and a key. Nor does it take a push with nothing to show, as the red number's is ("no user visible
// content"). The app is started in the back instead, as iOS does for one (sim-back.m), and handed the hub's own push as it
// left for Apple. That iOS wakes it for one, and how soon, needs the phone too.
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http2 from 'node:http2'
import net from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'
import { keepAppleKey, lock } from '../../src/apple-push.ts'
import { pairedDevice } from '../helpers.ts'
import { throwawayHub } from './hub.ts'
import { HAND, startHand } from './ios-hand.ts'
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
// The red number, as the home screen keeps it. Null: it keeps none for the app.
const icon = () => JSON.parse(ssh(`
  /usr/bin/python3 - "$HOME/Library/Developer/CoreSimulator/Devices/$udid/data/Library/FrontBoard/applicationState.db" <<'PY'
import json, plistlib, sqlite3, sys
db = sqlite3.connect("file:" + sys.argv[1] + "?mode=ro", uri=True)
row = db.execute("SELECT kvs.value FROM kvs JOIN key_tab k ON k.id = kvs.key JOIN application_identifier_tab a ON a.id = kvs.application_identifier WHERE k.key = 'SBApplicationBadgeKey' AND a.application_identifier = '${BUNDLE}'").fetchone()
value = row and row[0]
print(json.dumps(plistlib.loads(value) if isinstance(value, bytes) else value))
PY`)) as number | null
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
  check("the app's device key is not in the group the extension reads", Number(own[0]?.[1]) > 0 && Number(shared[0]?.[1]) === 3 && groups.length === 2, groups.map(([g, n]) => `${g.replace(/^[^.]*\./, '')} ${n}`).join(', '))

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

  // The red number, asleep: the hub's own push, taken from Apple's stand-in and brought to the app.
  const numbers = hub.hub.iconNumbers, told: Array<[number, number]> = []
  Object.assign(numbers.times, { gather: 1500, apart: 0 })
  const here = numbers.here.bind(numbers)
  // Whatever the hub hears of the app while it should be silent.
  let heard: string[] | null = null
  numbers.here = (c, shows, set) => { if (Array.isArray(set)) told.push(...set as typeof told); if (c.deviceId === device) heard?.push('hello'); return here(c, shows, set) }
  const page = numbers.page.bind(numbers), emit = net.Server.prototype.emit
  numbers.page = (c, waits) => { if (c.deviceId === device) heard?.push(`focus, visible ${c.visible}`); return page(c, waits) }
  net.Server.prototype.emit = function (this: net.Server, event: string | symbol, ...more: unknown[]) {
    if (event === 'connection' && [listener.port, listener.httpPort].includes((this.address() as net.AddressInfo | null)?.port ?? 0)) heard?.push('a connection')
    return (emit as (...a: unknown[]) => boolean).call(this, event, ...more)
  } as typeof emit
  const truth = async () => (await numbers.of(hub.ownerId)).get(device!)!.badge
  const other = await pairedDevice(hub.hub)
  const read = (channel: string, message: string) => other.fetch('/client/read', { method: 'PUT', json: { read: { [channel]: message } } })
  const quiet = () => taken.filter((t) => JSON.parse(t.text).aps['content-available'] === 1)
  put('sim-back.m', fs.readFileSync(new URL('./sim-back.m', import.meta.url), 'utf8'))
  ssh(`cd ${D} && xcrun clang -fobjc-arc -framework Foundation sim-back.m -o sim-back`)
  // Started in the back for one push, and what is there of it, every quarter of a second for ten. A page has a process of its own, and the app says so in the log as it makes one.
  const bring = async (text: string) => {
    const [stood, from] = [icon(), Date.now()]
    ssh(`xcrun simctl terminate "$udid" ${BUNDLE} 2>/dev/null || true`)
    await until(() => !hub.hub.events.connections().some((c) => c.deviceId === device))
    await sleep(1500)
    heard = []
    put('push.json', text)
    const { stdout } = await promisify(execFile)('ssh', ['-o', 'BatchMode=yes', 'mac', `udid=$(cat ${D}/udid); see() { ps -axo pid=,rss=,cputime=,stat=,command= | grep -E "$udid.*[.]app/Vocorum|simruntime.*WebKit.WebContent" | grep -v grep | sed "s/^/$1 /"; }; see 0; ${D}/sim-back "$udid" ${BUNDLE} VOCORUM_E2E_ALERTS=1 VOCORUM_E2E_PUSH="$(cat ${D}/push.json)" >/dev/null || exit 1; for i in $(seq 40); do see $i; sleep 0.25; done`], { maxBuffer: 1 << 24 })
    const rows = (page: boolean) => stdout.trim().split('\n').filter((l) => l && l.includes('WebKit.WebContent') === page).map((l) => l.trim().split(/\s+/))
    const app_ = rows(false), stoodThere = new Set(rows(true).filter((r) => r[0] === '0').map((r) => r[1]))
    const was = heard; heard = null
    const line = ssh(`xcrun simctl spawn "$udid" log show --start "$(date -r ${Math.floor(from / 1000)} '+%Y-%m-%d %H:%M:%S')" --style compact --predicate 'process == "Vocorum" AND eventMessage CONTAINS "[vocorum]"' 2>/dev/null || true`)
    return {
      stood, started: !app_.some((r) => r[0] === '0') && app_.length > 0 && new Set(app_.map((r) => r[1])).size === 1, seenTo: line.includes('the push was seen to'), line,
      pages: line.split('\n').filter((l) => l.includes('page drawing limit')).length + new Set(rows(true).map((r) => r[1]).filter((id) => !stoodThere.has(id))).size, heard: was,
      cost: `${Math.round(Math.max(0, ...app_.map((r) => Number(r[2]))) / 1024)} MB at most, ${app_.at(-1)?.[3]} of the processor, there in ${new Set(app_.map((r) => r[0])).size} of 40 looks, at the end ${app_.at(-1)?.[4]}`,
    }
  }
  const made = async (words: object) => JSON.stringify({ aps: { 'content-available': 1 }, w: lock(words as Record<string, unknown>, (await address())!).toString('base64') })
  const [site, chat] = [hub.demo.website, hub.demo.kimaki]
  launch(`location.hash = '#/c/${chat.id}'`)
  await said()
  await inFront()
  const later = (await site.send(`${you} read elsewhere later`)).id
  await until(() => count('read elsewhere later') === 1)
  hub.hub.events.notifyApps({ ...again, alert_id: 'e2e-two', body: 'about no message' }, { devices: new Set([device!]) }, new Set())
  await until(() => count('about no message') === 1)
  const front = await truth()
  check('in front the icon has the number that waits', front > 0 && Boolean(await until(() => icon() === front)), `${icon()} of ${front}`)

  const asleep = async () => {
    ssh('xcrun simctl launch "$udid" com.apple.Preferences >/dev/null')
    await until(() => !hub.hub.events.inFront(device!))
    await sleep(8000)
  }
  // The next push that is only a number, once `what` was done.
  const next = async (what: () => Promise<unknown>) => {
    const had = quiet().length
    await what()
    const push = await until(() => quiet()[had], 60_000)
    if (!push) throw new Error('the hub sent no number alone')
    return push.text
  }
  await asleep()
  const one = await next(() => read(site.id, later))
  check('Apple can read nothing of the number', JSON.stringify(Object.keys(JSON.parse(one)).sort()) === '["aps","w"]' && JSON.stringify(JSON.parse(one).aps) === '{"content-available":1}')
  const first_ = await truth(), a = await bring(one)
  check('started in the back for a number alone, the app sets it', a.started && a.seenTo && a.stood !== first_ && Boolean(await until(() => icon() === first_)), `${a.stood}, then ${icon()} of ${first_}`)
  check('it loads no page', a.started && a.pages === 0, `${a.pages}`)
  check('and the hub hears nothing of it: no connection, no focus', a.started && a.heard?.length === 0, a.heard?.join(', '))
  console.log(`note  ${a.cost}`)
  if (!a.seenTo || a.pages || a.heard?.length) console.log(a.line.split('\n').slice(-25).join('\n'))
  check('the alert of what was read elsewhere is gone, one about no message stays', count('read elsewhere later') === 0 && count('about no message') === 1, `${count('read elsewhere later')} and ${count('about no message')}`)
  const b = await bring(await made({ badge: 77, order: 5 }))
  check('an older number that comes late is left', b.seenTo && icon() === first_, `${icon()}`)
  // One more waits, which Apple is told with its alert; then another comes and is read elsewhere.
  const two = await next(async () => {
    const before = taken.length
    await chat.send(`${you} while it is ended`)
    const last = (await site.send(`${you} while it is ended`)).id
    await until(() => taken.length >= before + 2)
    await sleep(3000)
    await read(site.id, last)
  })
  const second_ = await truth(), c = await bring(two)
  check('and the next one is set again', c.seenTo && c.stood !== second_ && Boolean(await until(() => icon() === second_)), `${c.stood}, then ${icon()} of ${second_}`)
  const zero = await bring(await made({ badge: 0, order: Date.now() + 60_000 }))
  check('a 0 waits while an alert stands there, and takes none away', zero.seenTo && icon() === second_ && count('about no message') === 1, `${icon()}, ${count('about no message')} there`)

  // Started in the back and then opened, it is an app like any other: the same process, with its page and its line.
  const behind = pid()
  const opened = Date.now()
  ssh('xcrun simctl launch "$udid" ' + BUNDLE + ' >/dev/null')
  check('opened after that, it makes its page and its line', Boolean(behind && await inFront()) && pid() === behind, `${behind} then ${pid()}, after ${((Date.now() - opened) / 1000).toFixed(1)} s`)

  launch(`location.hash = '#/c/${chat.id}'`)
  await said()
  await until(() => told.length)
  check('back, the app tells the hub when it set each', told.length === 3 && told.every(([order, ms]) => Math.abs(ms - Date.now()) < 600_000 && order > 1e12), JSON.stringify(told))
  // The page reads the chat it opens, so the hub is asked again with each look: a number from before that would be waited for in vain.
  await until(() => hub.hub.events.connections().some((c) => c.deviceId === device && c.visible && c.channelId === chat.id))
  await sleep(3000)
  let back = [0, 0]
  const right = await until(async () => { back = [await truth(), icon() ?? 0]; return back[0]! > 0 && back[0] === back[1] })
  check('and the icon has what waits, also after an order from later', Boolean(right), `${back[1]} of ${back[0]}`)

  // In front the app's own 0 holds at once, with an alert about no chat still there. The number held back before is over too.
  hub.hub.events.notifyApps({ ...again, alert_id: 'e2e-three', body: 'about no chat', tag: 'e2e', channel_id: null }, { devices: new Set([device!]) }, new Set())
  await until(() => count('about no chat') === 1)
  // The demo's agent asks something in its thread: that waits too, until it is answered.
  await hub.hub.twin.simulateUserMessage({ channelId: hub.demo.thread.id, userId: hub.ownerId, content: 'go on' })
  for (const where of [site, chat]) await read(where.id, (await where.send(`${you} the last of it`)).id)
  const none = await until(async () => (await truth()) === 0) && await until(() => !icon())
  check('in front a 0 is set at once, and the alert about no chat stays', Boolean(none) && count('about no chat') === 1, `${icon()} of ${await truth()}, ${count('about no chat')} there`)

  // He starts it himself, with an alert or a link, and the last page was another one: once ended, once started in the back
  // before that. What iOS hands over then waits with the app's scene until it is in front.
  startHand(ssh, 'mac')
  if (!(await until(() => ssh(`ls ${HAND}/asks`).includes('ready'), 180_000))) throw new Error('the hand did not start')
  const thread = hub.demo.thread, running = () => Number(pid()) || 0
  const shows = (channel: string) => hub.hub.events.connections().some((c) => c.deviceId === device && c.visible && c.channelId === channel)
  for (const how of ['ended', 'started in the back']) for (const by of ['an alert', 'a link']) {
    const words = `${by} opens it, ${how}`
    launch(`location.hash = '#/c/${site.id}'`)
    await said()
    await until(() => shows(site.id))
    if (by === 'an alert') {
      await thread.send(`${you} ${words}`)
      await until(() => count(words) === 1)
    }
    // Long enough for the page to have kept where he is.
    await sleep(3000)
    if (how === 'ended') ssh(`xcrun simctl terminate "$udid" ${BUNDLE}`)
    else await bring(await made({ badge: 7, order: Date.now() + 120_000 }))
    await until(() => !hub.hub.events.connections().some((c) => c.deviceId === device))
    const stood = running(), from = Date.now()
    if (by === 'an alert') ssh(`printf '%s' '${words}' > ${HAND}/alert.new; mv ${HAND}/alert.new ${HAND}/asks/alert`)
    else ssh(`touch ${HAND}/asks/open; xcrun simctl openurl "$udid" 'vocorum://open/c/${thread.id}'`)
    const right = Boolean(await until(() => shows(thread.id), 60_000)), now = running()
    check(`${by} opens its thread, the app ${how}`, right && now > 0 && (how === 'ended' ? !stood : now === stood), `${stood || 'none'} then ${now || 'none'}, after ${((Date.now() - from) / 1000).toFixed(1)} s`)
    // What the hand saw, when it did not come to that.
    if (!right) console.log(ssh(`saw=/tmp/vocorum-ios-hand-saw; rm -rf $saw; mkdir -p $saw; cp ${HAND}/asks/*.txt ${HAND}/asks/*.png $saw 2>/dev/null || true; echo "$saw"; head -c 1500 $saw/*.txt 2>/dev/null || true`))
    ssh(`rm -f ${HAND}/asks/*.txt ${HAND}/asks/*.png`)
  }
  ssh(`rm -rf ${HAND}`)

  // Off on this device: the hub has no address any more. On again: a new key.
  launch(`await window.__TAURI_INTERNALS__.invoke('set_alerts', { on: false })`)
  await said()
  check('alerts turned off here: the hub forgets the address', Boolean(await until(async () => !(await address()))))
  check('and the icon has no number', Boolean(await until(() => !icon())), `${icon()}`)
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
  if (process.env.KEEP_SIM !== '1') try { ssh(`[ -n "$udid" ] && { xcrun simctl shutdown "$udid" || true; xcrun simctl delete "$udid" || true; }; rm -rf ${D} ${HAND}`) } catch {}
  forward?.kill()
  apple.close()
  await hub.stop()
}
console.log(failed ? `alerts: ${failed} failed` : 'alerts: all passed')
process.exit(failed ? 1 : 0)
