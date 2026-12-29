// Two hubs in one app (R158, two-hubs-contract.md): the second one is a copy of the first, with a certificate of its own, so
// every id of a server, chat, person and message is the same at both. His own hub stays signed in and as it was
// whatever happens with the other; nothing of one shows, is stored or alerts at the other; a page he left draws nothing.
// The app is a debug build with `--features two-hubs`: the pages are asked through e2e.rs, which only such a build has.
//
//   node --import tsx tests/apps-e2e/homes.ts --platform linux|windows|mac|ios --app <the app's program; for the Mac and iOS its .app on that Mac> [--older <program>] [--ui: by the buttons he sees, homes-ui.ts] [--window: his window closed and opened, homes-window.ts] [--only <words of its checks>] [--hangs: a page that stands still, homes-hangs.ts] [--over: Linux, alerts whose cause is over, homes-over.ts] [--pages: Linux, each hub's own signed page, homes-pages.ts] [--sign-in: an AI maker's sign-in page, homes-sign-in.ts] [--calls: the page's calls to the app, homes-calls.ts] [--away: iOS, files that go on with the app away, homes-away.ts; with --box only those through the page's own message box] [--left: iOS, he leaves within a second of Send, homes-left.ts] [--sign-in-all: the same by the window he sees, homes-sign-in-all.ts] [--login-alert: iOS, an alert about a login pressed, homes-login-alert.ts]

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { hubPaths, initHub, loadConfig, type HubPaths } from '../../src/config.ts'
import { OWNER_FILE } from '../../src/folder-owner.ts'
import { Hub } from '../../src/hub.ts'
import { appPairLink } from '../../src/private-listener.ts'
import { startTestHub } from '../helpers.ts'
import type { AppRun } from './types.ts'

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? undefined : process.argv[i + 1] }
const platform = arg('platform')!, app = arg('app')!
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
if (platform === 'windows') process.env['VOCORUM_E2E_EXE'] = app
const linux = platform === 'linux' ? await import('./linux.ts') : null
const win = platform === 'windows' ? await import('./windows.ts') : null
const mac = platform === 'mac' ? await import('./mac.ts') : null
const ios = platform === 'ios' ? await import('./ios.ts') : null

type Side = Awaited<ReturnType<typeof serve>>
let beside: { real: number; said: number } | undefined
async function serve(paths: HubPaths, token: string) {
  // Each hub has pages of its own to hand out (homes-pages.ts).
  const pages = path.join(paths.root, 'pages')
  const hub = new Hub({ paths, config: { ...loadConfig(paths)!, uiBundles: pages }, port: 0, webDir: path.join(paths.root, 'web') })
  await hub.start()
  const listener = hub.privateListener!
  // The hub runs on the Mac beside the Simulator: it says the port of the line as its own, or the app would go past the line.
  if (process.env['VOCORUM_E2E_HERE'] && !beside) {
    const [tls] = (listener as unknown as { servers: net.Server[] }).servers, real = tls!.address() as net.AddressInfo
    beside = { real: real.port, said: await new Promise<number>((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)) }) }) }
    tls!.address = () => ({ ...real, port: beside!.said })
  }
  return {
    hub,
    pages,
    token,
    cert: listener.files.cert,
    files: listener.files,
    // Its name in a link (lib.rs open_link).
    short: new X509Certificate(fs.readFileSync(listener.files.caCert)).fingerprint256.replaceAll(':', '').toLowerCase().slice(0, 16),
    ports: [listener.port, listener.httpPort!],
    async link(device: string) { return appPairLink({ ...listener.config, port: listener.port, httpPort: listener.httpPort }, listener.files.caCert, await hub.store.createPairing(device))! },
    async api(method: string, at: string, body: object) {
      const r = await fetch(`${hub.localUrl}/api/v10/${at}`, { method, headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      assert.ok(r.ok, `${at}: ${r.status}`)
      return (await r.json()) as { id: string }
    },
    async post(channel: string, content: string) { return (await this.api('POST', `channels/${channel}/messages`, { content })).id },
    devices: async () => (await hub.store.listDevices()).filter((d) => !d.revokedAt),
  }
}

const t = await startTestHub()
await t.hub.stop()
initHub(t.paths, { privateListener: { address: '127.0.0.1', port: 0, httpPort: 0, names: ['hub.home.arpa'], allowedCidrs: ['127.0.0.0/8'] } })
const made = new Hub({ paths: t.paths, config: loadConfig(t.paths)!, port: 0, webDir: path.join(t.paths.root, 'web') })
await made.start()
const bot = await made.store.addBot('desk')
await made.reload()
const { guildId, ownerUserId } = loadConfig(t.paths)!
const work = (await made.twin.simulateChannelCreate({ guildId, name: 'work', type: 0 })).id
const room = (await made.twin.simulateChannelCreate({ guildId, name: 'room', type: 2 })).id
const caDir = path.dirname(made.privateListener!.files.caCert)
await made.stop()
const second = `${t.paths.root}-second`
fs.cpSync(t.paths.root, second, { recursive: true })
fs.rmSync(path.join(second, OWNER_FILE), { force: true })
fs.rmSync(path.join(second, path.relative(t.paths.root, caDir)), { recursive: true })
const token = `${bot.clientId}:${bot.secret}`
const A = await serve(t.paths, token), B = await serve(hubPaths(second), token)

// What a page is asked with (e2e.rs): `door` is that folder.
// The page says it is hidden when it is not the one in front (web/src/hubs): `seen` is what the web view says.
const KIT = `window.__t ??= (() => { const t = { born: Date.now(), frames: 0 }; const beat = () => { t.frames++; requestAnimationFrame(beat) }; beat(); return t })()`
export type Page = 'own' | 'further'
type Seen = { born: number; frames: number; size: [number, number]; seen: string; text: string }
let run!: Pick<AppRun, 'stop' | 'notified' | 'losePage' | 'press' | 'stands' | 'crash' | 'screenshot' | 'answersDialog' | 'processes'> & { ask(n: number, script: string): Promise<string | null>; sh(script: string): string; listed?(): number | 'locked' }
let asked = 0
async function on<T>(page: Page | 'app' | 'close' | 'link' | 'rested' | 'leave' | 'face' | 'tray' | 'windows' | 'press' | 'keys', expression: string): Promise<T | null> {
  const n = ++asked
  const answer = await run.ask(n, page === 'link' || page === 'face' || page === 'tray' ? `${page}\n${expression}` : `${page}\n${KIT}; (async () => (${expression}))().then((v) => ({ v }), (e) => ({ e: String(e) })).then((out) => fetch('/app/e2e/answer/${n}', { method: 'POST', body: JSON.stringify(out) }))`)
  if (answer === null) throw new Error(`the ${page} page did not answer: ${expression.slice(0, 120)}`)
  const { v, e, none } = JSON.parse(answer) as { v?: T; e?: string; none?: boolean }
  if (e) throw new Error(e)
  return none ? null : (v ?? null)
}
const state = (page: Page) => on<Seen>(page, `({ ...window.__t, size: [innerWidth, innerHeight], seen: Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState').get.call(document), text: document.body.innerText.replace(/\\s+/g, ' ') })`)
async function until<T>(what: string, is: () => Promise<T | false | null | undefined> | T | false | null | undefined, seconds = 25): Promise<T> {
  let last = ''
  for (const end = Date.now() + seconds * 1000; ; await sleep(200)) {
    const got = await Promise.resolve().then(is).catch((e) => ((last = String(e)), null))
    if (got) return got as T
    if (Date.now() > end) throw new Error(`${what}: not within ${seconds} s. ${last}. ${(await Promise.all((['own', 'further'] as const).map((p) => state(p).then((x) => `${p}: ${JSON.stringify(x)?.slice(0, 1200)}`, String)))).join('; ')}`)
  }
}
type Said = { v?: unknown; e?: string }
const invoke = (page: Page, cmd: string, args: object = {}) => on<Said>(page, `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}).then((v) => ({ v }), (e) => ({ e: String(e) }))`)
const get = async (page: Page, at: string) => (await on<{ status: number; text: string }>(page, `fetch(${JSON.stringify(at)}).then(async (r) => ({ status: r.status, text: (await r.text()).slice(0, 4000) }))`))!
const logOut = (page: Page) => on(page, `fetch('/client/auth/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then(() => 1, () => 1)`).catch(() => null)
const join = (page: Page, query: string, leaveOther?: boolean) => on<Said>(page, `window.__TAURI_INTERNALS__.invoke('voice_open', { query: ${JSON.stringify(query)}, leaveOther: ${leaveOther}, channel: '__CHANNEL__:' + window.__TAURI_INTERNALS__.transformCallback((m) => { if (JSON.stringify(m).includes('another hub')) window.__t.why = true }) }).then((v) => ({ v }), (e) => ({ e: String(e) }))`)
type Row = { id: string; name: string; own: boolean; here: boolean; front: boolean; unread: number; call: boolean }
const list = async () => (await invoke('own', 'hubs'))!.v as Row[]
const mine = (page: Page) => on<string>(page, `localStorage.getItem('mine')`)
const seen = async (page: Page) => (await state(page))?.seen

const doorOf = (dir: string) => ({
  async ask(n: number, script: string) {
    const file = path.join(dir, `ask-${n}.js`), answer = path.join(dir, `answer-${n}.json`)
    fs.writeFileSync(`${file}.new`, script); fs.renameSync(`${file}.new`, file)
    for (let i = 0; i < 160; i++) { if (fs.existsSync(answer)) return fs.readFileSync(answer, 'utf8'); await sleep(50) }
    return null
  },
})
let profile: string | undefined
// --away: his hub is far away, a file takes its time.
const slow = process.argv.includes('--away') || process.argv.includes('--left') ? await (await import('./homes-away.ts')).slowed(beside?.real ?? A.ports[0]!, beside?.said) : 0
const makers = process.argv.includes('--sign-in') || process.argv.includes('--sign-in-all') ? await import('./homes-sign-in.ts') : null
const browser = makers && linux ? makers.browserIn(fs.mkdtempSync(path.join(os.tmpdir(), 'browser-'))) : null
const maker = makers && ios ? await makers.makerAt(A.files) : null
const callsOf = process.argv.includes('--calls') ? await import('./homes-calls.ts') : null
const still = callsOf ? await callsOf.silent() : null
const pad = !!ios && !!process.env['VOCORUM_E2E_DEVICE']?.startsWith('iPad')
// The folder of the last start.
let door = ''
async function open(again = false, pressed?: string) {
  const link = again ? '' : await A.link('of A')
  if (mac) { run = { ...(await mac.launchMac({ app, link, ports: [...[A, B].flatMap((side) => side.ports), ...(still ? [still.port] : [])] })), notified: async () => false }; return }
  if (ios) { run = { ...(await ios.launchIos({ app, link, ports: [...(slow ? [[A.ports[0]!, slow] as [number, number], ...A.ports.slice(1)] : A.ports), ...B.ports, ...(maker ? [maker.port] : []), ...(still ? [still.port] : [])], env: maker ? { VOCORUM_E2E_MAKER: String(maker.port) } : process.argv.includes('--login-alert') ? { VOCORUM_E2E_ALERTS: '' } : {} })), notified: async () => false }; return }
  if (win && !again) await win.waitForEnrolment(link, A.cert)
  const dir = fs.mkdtempSync(path.join(win ? win.folder() : os.tmpdir(), 'door-'))
  door = dir
  const env = { VOCORUM_E2E_DOOR: win ? execFileSync('wslpath', ['-w', dir], { encoding: 'utf8' }).trim() : dir, ...(browser ? { PATH: `${browser.bin}:${process.env['PATH']}` } : {}) }
  const app_ = linux ? await linux.launchLinux({ app, link, env, profile, ...(again ? { args: pressed ? [pressed] : [] } : {}) }) : await win!.launchWindows({ link, env, profile })
  profile = app_.profile!
  run = { ...app_, ...doorOf(dir), sh: (script) => execFileSync('sh', ['-c', script], { cwd: profile, encoding: 'utf8' }).trim() }
}
/** The other hub's page, in front. */
const toOther = async () => {
  await invoke('own', 'hub_show', { id: (await list()).find((h) => !h.own)!.id })
  await until('its page', async () => (await state('further'))?.text.includes('work') && (await seen('further')) === 'visible', 40)
}
/** The phone's own ways, which are iOS' (ios-hand). */
const phoneOf = ({ HAND, startHand }: typeof import('./ios-hand.ts')) => {
  const press = () => run.sh(`touch ${HAND}/asks/press`)
  const locked = () => run.sh('xcrun simctl spawn "$udid" notifyutil -g com.apple.springboard.lockstate').endsWith(' 1')
  return {
    does: (what: string, words: string) => run.sh(`printf '%s' '${words}' > ${HAND}/${what}.new; mv ${HAND}/${what}.new ${HAND}/asks/${what}`),
    saw: () => run.sh(`cat ${HAND}/asks/*.txt 2>/dev/null || true`),
    ready: async () => { startHand((script) => run.sh(script), process.env['VOCORUM_E2E_MAC'] ?? 'mac'); await until('the hand', () => run.sh(`ls ${HAND}/asks`).includes('ready'), 180) },
    leaves: async (locks: boolean) => {
      if (!locks) return void run.sh('xcrun simctl launch "$udid" com.apple.Preferences >/dev/null')
      press()
      await until('the phone locked', locked, 10)
    },
    back: async (wasLocked: boolean) => {
      if (wasLocked) { press(); await sleep(1500) }
      run.sh('xcrun simctl launch "$udid" dev.xipz.vocorum >/dev/null')
    },
    touch: () => run.sh(`touch ${HAND}/asks/touch`),
    done: () => run.sh(`rm -rf ${HAND}`),
  }
}
/** On the Mac beside the Simulator, else in the folder VOCORUM_E2E_SHOTS: from an app that cannot be photographed, its page as it stands. */
const picture = async (name: string) => {
  if (ios) return run.sh(`mkdir -p "$HOME/vocorum-staging.noindex/probes/sign-in-shots"; xcrun simctl io "$udid" screenshot --type=png "$HOME/vocorum-staging.noindex/probes/sign-in-shots/${pad ? 'ipad' : 'iphone'}-${name}.png" >/dev/null 2>&1`)
  const to = process.env['VOCORUM_E2E_SHOTS']
  if (!to) return
  fs.mkdirSync(to, { recursive: true })
  if (run.screenshot) fs.writeFileSync(path.join(to, `${name}.png`), await run.screenshot())
  else fs.writeFileSync(path.join(to, `${name}.html`), (await on<string>('own', `(document.querySelectorAll('input').forEach((i) => i.setAttribute('value', i.value)), '<!doctype html>' + document.documentElement.outerHTML)`))!)
}
const signedIn = () => until('his own hub signed in', async () => (await state('own'))?.text.includes('work'), 60)

let failed = 0
// --only <words>: those checks alone whose names have one of them (a regular expression).
const only = process.argv.includes('--only') ? new RegExp(process.argv[process.argv.indexOf('--only') + 1]!) : null
async function check(what: string, does: () => Promise<unknown>) {
  if (only && !only.test(what)) return
  try { const said = await does(); console.log(`pass  ${what}${typeof said === 'string' ? `: ${said}` : ''}`) } catch (e) { failed++; console.log(`FAIL  ${what}: ${(e as Error).message.slice(0, 1200)}`) }
}

const kit = { linux: !!linux, A, B, work, room, ownerUserId, on, until, state, list, seen, sleep, check, open, signedIn, lid: !!mac, stop: () => run.stop(), lose: () => run.losePage?.(), crash: async () => (run.crash ? run.crash() : run.stop()), notified: (text: string) => run.notified(text), stands: (text: string) => run.stands!(text), press: async (text: string) => { const link = await run.press?.(text); if (typeof link === 'string') await on('link', link); return !!link } }
export type Kit = typeof kit

win?.prepareWindows()
let id = ''
try {
  await open()
  await signedIn()
  if (process.argv.includes('--ui')) await (await import('./homes-ui.ts')).buttons(kit)
  else if (process.argv.includes('--window')) await (await import('./homes-window.ts')).windows({ ...kit, kept: (frame) => {
    const file = path.join(profile!, 'config/window.json')
    if (frame) fs.writeFileSync(file, JSON.stringify(frame))
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
  }, installing: (to) => fs.writeFileSync(path.join(profile!, 'config/resume.json'), JSON.stringify({ open: true, focus: false, minimized: false, maximized: false, place: null, to })),
  listed: () => run.listed?.() ?? null, shut: win ? win.isLocked() : run.listed?.() === 'locked',
  locks: (on) => run.sh(on ? 'd=.; [ -d config ] && d=config; printf 0 > "$d/lock"' : 'rm -f lock config/lock') })
  else if (process.argv.includes('--pages')) await (await import('./homes-pages.ts')).pages({ ...kit, again: async () => { await run.stop(); await open(true); await signedIn() } }, { key: arg('key')!, dist: arg('dist')! })
  else if (process.argv.includes('--hangs')) await (await import('./homes-hangs.ts')).hangs(kit, ios ? phoneOf(await import('./ios-hand.ts')) : null, () => run.processes!(), () => run.answersDialog!(), (script) => run.sh(script))
  else if (process.argv.includes('--over')) await (await import('./homes-over.ts')).over(kit)
  else if (callsOf) await callsOf.calls({ at: still!, ask: (expression) => on('own', expression), ready: signedIn, check, until, sleep })
  else if (makers) {
    const browsers = {
      maker,
      opened: () => {
        if (browser) return browser.opened()
        if (maker) return maker.visits
        const file = `${door}/opened`
        return (mac ? run.sh('cat ../door/opened 2>/dev/null || true') : fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').split('\n').map((line) => line.trim()).filter(Boolean)
      },
      curl: ios || mac ? ['ssh', '-o', 'BatchMode=yes', process.env['VOCORUM_E2E_MAC'] ?? 'mac', 'curl'] : win ? ['/mnt/c/Windows/System32/curl.exe'] : ['curl'],
      trust: () => run.sh(`umask 077; printf '%s' '${fs.readFileSync(A.files.caCert, 'utf8')}' > ca.pem; xcrun simctl keychain "$udid" add-root-cert ca.pem`),
      written: () => run.sh(`ls; cat ../driver.log ../app.log 2>/dev/null || true; ${ios ? `${ios.IOS_SAID('--last 20m')} || true; ` : ''}grep -rahoE '${makers.SECRET}' ${ios ? 'config/ "$data/Library/Caches" "$data/tmp"' : '.'} 2>/dev/null || true`),
    }
    if (process.argv.includes('--sign-in-all')) await (await import('./homes-sign-in-all.ts')).signInAll({ ...kit, ...browsers, picture, secret: makers.SECRET, finger: ios ? await ios.handsIos().then((hands) => () => hands('testDone')) : null })
    else await makers.signIn({ ...kit, ...browsers, picture, logOut,
      hands: pad ? await ios!.handsIos() : null,
      phone: ios && !pad ? phoneOf(await import('./ios-hand.ts')) : null })
  } else if (process.argv.includes('--login-alert')) await (await import('./homes-login-alert.ts')).loginAlert({ ...kit, picture, hand: phoneOf(await import('./ios-hand.ts')), sh: (script) => run.sh(script) })
  else if (process.argv.includes('--left')) await (await import('./homes-left.ts')).left(kit, (script) => run.sh(script))
  else if (slow) await (await import('./homes-away.ts')).away(kit, (script) => run.sh(script))
  else {
  await on('own', `(localStorage.setItem('mine', 'of A'), location.hash = '#/c/${work}', 1)`)
  await check('one hub: the page is told of no other', async () => assert.deepEqual((await list()).map((h) => [h.id, h.own, h.front]), [['own', true, true]]))
  const device = (await A.devices())[0]!.id

  await check('a link whose code is wrong: his own hub stays signed in, and the begun one goes again', async () => {
    const link = (await B.link('wrong')).replace(/([?&]c(?:ode)?=)[^&]+/, '$1AAAAAAAA')
    assert.deepEqual(await invoke('own', 'hub_add', { link, name: 'Bob' }), { v: null })
    await until('the further page', () => state('further'))
    await sleep(3000)
    assert.equal((await B.devices()).length, 0)
    assert.deepEqual(await invoke('further', 'hub_add_cancel').catch(() => ({ v: null })), { v: null })
    await until('his own page in front', async () => (await seen('own')) === 'visible' && (await list()).length === 1)
    assert.match((await get('own', '/client/auth/status')).text, new RegExp(device))
  })

  await check('a second hub is added', async () => {
    const link = await B.link('of B')
    assert.deepEqual(await invoke('own', 'hub_known', { link }), { v: null })
    assert.deepEqual(await invoke('own', 'hub_add', { link, name: 'Bob' }), { v: null })
    await until('the further hub signed in', async () => (await state('further'))?.text.includes('work'), 60)
    const rows = await list()
    assert.deepEqual(rows.map((h) => [h.name, h.own, h.front]), [['hub', true, false], ['Bob', false, true]])
    id = rows[1]!.id
    assert.equal((await B.devices()).length, 1)
    assert.equal((await A.devices()).length, 1)
  })

  // His own page asks for that hub's name until it has one ("Name this Vocorum"). With a dialog open there, WebKit's process
  // for the further page ended at every start as that page was shown. It comes back by itself, so only the hubs hear of it.
  if (linux) await check('started with a question open on his own page: the further one is shown and not lost', async () => {
    const began = Date.now()
    for (let i = 0; i < 2; i++) {
      await run.stop(); await open(true); await signedIn()
      await until('the question', () => on('own', `document.querySelector('.hub-name') ? 1 : 0`))
      await toOther(); await sleep(1500)
    }
    const lost = [A, B].flatMap((side) => side.hub.uiBundles.kept()).filter((r) => r.status === 'page-lost' && r.at >= began)
    assert.deepEqual(lost.map((r) => r.reason), [])
  })

  await check('his own hub has a name: no other takes it, and no hub is added twice', async () => {
    assert.deepEqual(await invoke('own', 'hub_name', { name: 'hub' }), { v: null })
    // Without the question, and at the chat he was in.
    if (linux) { await run.stop(); await open(true); await signedIn(); await on('own', `(location.hash = '#/c/${work}', 1)`); await toOther() }
    assert.deepEqual(await invoke('own', 'hub_known', { link: await B.link('x') }), { v: { id, name: 'Bob', changed: false } })
    assert.deepEqual(await invoke('further', 'hub_add', { link: await B.link('x') }), { e: 'ALREADY: Bob' })
    assert.deepEqual(await invoke('further', 'hub_name', { name: ' HUB ' }), { e: 'NAME_TAKEN' })
  })

  await check('a page behind another has no say in the window, and its hub counts him as not looking', async () => {
    assert.deepEqual(await invoke('own', 'hub_show', { id: 'own' }), { e: 'NOT_IN_FRONT' })
    if (!ios) assert.deepEqual(await invoke('own', 'window_control', { action: 'close' }), { e: 'no window' })
    assert.equal(await seen('own'), 'hidden')
  })

  await check('the same chat at both: each page shows its own', async () => {
    await on('further', `(location.hash = '#/c/${work}', 1)`)
    await A.post(work, 'WRITTEN AT A'); await B.post(work, 'WRITTEN AT B')
    await until('the message at the further one', async () => (await state('further'))?.text.includes('WRITTEN AT B'))
    assert.ok(!(await state('further'))!.text.includes('WRITTEN AT A'))
    assert.equal(await mine('further'), null)
    await on('further', `(localStorage.setItem('mine', 'of B'), 1)`)
    assert.equal(await mine('own'), 'of A')
    for (const at of [`/client/channels/${work}/messages`, `/client/channels/${work}/messages?limit=50`]) {
      const got = await get('further', at)
      assert.ok(!got.text.includes('WRITTEN AT A'), at)
    }
  })

  await check('asked across: every address and command of the further page answers for its own hub', async () => {
    const mine = (await B.devices())[0]!.id
    const status = await get('further', '/client/auth/status')
    assert.match(status.text, new RegExp(mine)); assert.doesNotMatch(status.text, new RegExp(device))
    const info = JSON.parse((await get('further', '/app/info')).text) as { place: { id: string; name: string } }
    assert.deepEqual([info.place.id, info.place.name], [id, 'Bob'])
    // What only A has.
    const file = await A.post(work, 'ONLY AT A')
    const got = await get('further', `/client/channels/${work}/messages/${file}`)
    assert.ok(!got.text.includes('ONLY AT A'))
    const both = (await invoke('further', 'workspace_origin')) as { v?: string }, its = (await invoke('own', 'workspace_origin')) as { v?: string }
    if (both.v && its.v) assert.notEqual(both.v, its.v)
  })

  // Voice notes the app recorded and no page took yet (only an app that records by itself has them).
  if (ios && (await get('own', '/app/info')).text.includes('"mic"')) await check('a voice note kept by the app is given to a page of its own hub only', async () => {
    const id = (await list())[1]!.id, dir = 'config/../voice-takes'
    run.sh(`mkdir -p "${dir}"; for n in note-of-his "${id}-note-of-hers"; do echo sound > "${dir}/$n.mp4"; echo "box of $n" > "${dir}/$n.box"; done`)
    const left = async (page: Page) => ((await invoke(page, 'mic_left'))!.v as { takes: { nonce: string }[] }).takes.map((x) => x.nonce)
    assert.deepEqual([await left('own'), await left('further')], [['note-of-his'], ['note-of-hers']])
    const bytes = { v: { bytes: Buffer.from('sound\n').toString('base64') } }
    assert.deepEqual(await invoke('further', 'mic_read', { nonce: 'note-of-hers' }), bytes)
    assert.ok((await invoke('further', 'mic_read', { nonce: 'note-of-his' }))!.e)
    assert.ok((await invoke('own', 'mic_read', { nonce: `${id}-note-of-hers` }))!.e)
    assert.deepEqual(await invoke('further', 'mic_forget'), { v: null })
    assert.deepEqual([await left('own'), await left('further')], [['note-of-his'], []])
    assert.match((await invoke('own', 'mic_start', { nonce: 'note-behind', news: '__CHANNEL__:1' }))!.e!, /behind/)
    assert.deepEqual(await invoke('own', 'mic_forget'), { v: null })
    assert.deepEqual(await left('own'), [])
  })
  await check('an alert says whose it is, and is counted at its hub', async () => {
    await sleep(1500)
    await A.post(work, `<@${ownerUserId}> NEWS OF A`)
    // On iPhone and iPad his own hub leaves it to Apple, since he does not look at its page.
    if (!ios) await until('the count', async () => (await list())[0]!.unread > 0)
    assert.equal((await list())[1]!.unread, 0)
    await B.post(work, `<@${ownerUserId}> SEEN AT B`)
    if (linux) {
      await sleep(1000)
      await until('the alert', () => run.notified('NEWS OF A'))
      assert.ok(await run.notified('(hub)'))
      assert.ok(!(await run.notified('SEEN AT B')), 'he was reading that chat')
    }
  })

  // On a computer the window grows meanwhile.
  await check('a page he left draws nothing; back again it has the size of the window', async () => {
    const small = (await state('further'))!.size, grow = (page: Page) => ios ? null : invoke(page, 'window_control', { action: 'toggle_maximize' })
    await grow('further')
    const before = await until('a larger page', async () => { const r = await state('further'); return r && (ios || r.size[0] > small[0]) ? r.size : null })
    assert.deepEqual(await invoke('further', 'hub_show', { id: 'own' }), { v: null })
    await until('his own page seen, at that size', async () => { const o = await state('own'); return o?.seen === 'visible' && String(o.size) === String(before) })
    await until('the further one hidden', async () => (await seen('further')) === 'hidden')
    const { frames } = (await state('further'))!; await sleep(3000)
    assert.equal((await state('further'))!.frames, frames)
    await grow('own')
    await until('the window as before', async () => (await state('own'))!.size[0] === small[0])
    assert.equal((await state('further'))!.frames, frames)
    await invoke('own', 'hub_show', { id })
    await until('the further one at the size of now', async () => { const r = await state('further'); return r?.seen === 'visible' && String(r.size) === String(small) })
  })

  // Windows' web view asks nobody whether its window can be seen: it is told (crates/wry).
  if (!ios) await check('in a minimised window every page is hidden, and at the return only the one in front is seen', async () => {
    // Linux: the desktop says it to the window, and not every one does (WSLg, and Wayland to GTK 3).
    if (linux && !run.sh('xprop -root _NET_SUPPORTED 2>/dev/null || true').includes('_NET_WM_STATE_HIDDEN')) return 'NOT SHOWN: this desktop does not tell a window that it is minimised'
    for (const front of ['own', 'further'] as const) {
      const behind = front === 'own' ? 'further' : 'own'
      if (await seen(front) !== 'visible') await invoke(behind, 'hub_show', { id: front === 'own' ? 'own' : id })
      await until(`the ${front} page in front`, async () => await seen(front) === 'visible' && await seen(behind) === 'hidden')
      await sleep(500)
      await invoke(front, 'window_control', { action: 'minimize' })
      await until('both hidden', async () => await seen(front) === 'hidden' && await seen(behind) === 'hidden')
      const { frames } = (await state(front))!; await sleep(2000)
      assert.ok((await state(front))!.frames - frames <= 1, 'it draws for nobody')
      await on('app', '0')
      await until(`the ${front} page seen again`, async () => await seen(front) === 'visible' && await seen(behind) === 'hidden')
      const drawn = (await state(front))!.frames
      await until('it draws', async () => (await state(front))!.frames > drawn + 5)
    }
  })

  // What the app tells a page natively (Page.swift): each page has its own.
  if (ios) await check('each page is told its size and the keyboard, and of the way back to the app', async () => {
    const told = (page: Page) => on<string[]>(page, `[...['--app-width', '--app-height', '--kb-height'].map((n) => document.documentElement.style.getPropertyValue(n)), document.documentElement.dataset.kb]`)
    for (const page of ['own', 'further'] as const) {
      await invoke('further', 'hub_show', { id: 'own' }).catch(() => null)
      if (page === 'further') await invoke('own', 'hub_show', { id })
      const { size } = await until(`the ${page} page`, async () => { const p = await state(page); return p?.seen === 'visible' ? p : null })
      await until(`the ${page} page is told`, async () => String(await told(page)) === String([`${size[0]}px`, `${size[1]}px`, '0px', 'closed']), 5)
      const kb = async () => { const [, , height, open] = (await told(page))!; return [open, parseInt(height!)] as const }
      await on(page, `(document.querySelector('[contenteditable=true], textarea').focus(), 1)`)
      await until(`the keyboard at the ${page} page`, async () => (await kb())[0] === 'open' && (await kb())[1] > 200, 8)
      const other = page === 'own' ? 'further' : 'own'
      assert.equal((await told(other))![3], 'closed', 'the page behind hears nothing of it')
      // To the other with the keyboard up, and back: it is down at both.
      await invoke(page, 'hub_show', { id: other === 'own' ? 'own' : id })
      await until('the other one', async () => (await seen(other)) === 'visible' && (await told(other))![3] === 'closed', 8)
      await invoke(other, 'hub_show', { id: page === 'own' ? 'own' : id })
      await until('back, the keyboard down', async () => (await seen(page)) === 'visible' && (await kb())[0] === 'closed', 8)
    }
  })

  // Takes the PC's front window for a moment: only when asked for.
  if (win && process.env['VOCORUM_E2E_FRONT']) await check('back from another window, the page he sees has the keyboard', async () => {
    const has = async (own: boolean, further: boolean) => (await on('own', 'document.hasFocus()')) === own && (await on('further', 'document.hasFocus()')) === further
    // In front first: a window that never was has nothing to leave.
    for (const front of [true, false, true, false, true]) {
      if (!win.inFront(front)) return `left out, Windows did not let the ${front ? 'app' : 'desktop'} come to the front`
      await until(front ? 'the page he sees has it' : 'neither has it', () => has(false, front), 5)
    }
  })

  await check('one that runs something goes on behind his own page, and its hub still alerts for the open chat', async () => {
    await invoke('further', 'hub_stays', { as: 'runs' })
    await invoke('further', 'hub_show', { id: 'own' })
    await until('his own page seen', async () => (await seen('own')) === 'visible')
    await sleep(1000)
    const { frames } = (await state('further'))!; await sleep(2000)
    assert.ok((await state('further'))!.frames > frames + 20, 'it goes on')
    await B.post(work, `<@${ownerUserId}> NEWS OF B`)
    await until('the count', async () => (await list())[1]!.unread > 0)
    if (linux) await until('the alert', () => run.notified('NEWS OF B'))
    await invoke('further', 'hub_stays', { as: null })
    await until('it rests', async () => (await seen('further')) === 'hidden')
  })

  await check('a page that only rests is let go, never with something unsent, and comes back as it was', async () => {
    await invoke('further', 'hub_stays', { as: 'kept' })
    await on('rested', '')
    await sleep(1000)
    assert.ok(await state('further'), 'something unsent stands in it')
    await invoke('further', 'hub_stays', { as: null })
    await on('rested', '')
    await until('it is gone', async () => (await state('further')) === null)
    assert.equal(await seen('own'), 'visible')
    // The hub alerts once for a chat in three seconds.
    await sleep(3200)
    const before = (await list())[1]!.unread
    await B.post(work, `<@${ownerUserId}> WITH NO PAGE`)
    await until('its alert all the same', async () => (await list())[1]!.unread > before)
    await invoke('own', 'hub_show', { id })
    await until('it is there again', async () => { const r = await state('further'); return r?.seen === 'visible' && r.text.includes('work') }, 40)
    assert.equal(await mine('further'), 'of B')
    await invoke('further', 'hub_show', { id: 'own' })
    await until('his own', async () => (await seen('own')) === 'visible')
  })

  await check('a link opens at the hub it names, one without a name at his own', async () => {
    const at = (page: Page) => on<string>(page, 'location.hash')
    await on('link', `vocorum://open/h/${B.short}/c/${room}`)
    await until('the further one there', async () => (await seen('further')) === 'visible' && (await at('further')) === `#/c/${room}`)
    assert.equal(await at('own'), `#/c/${work}`)
    await on('link', `vocorum://open/h/${'0'.repeat(16)}/c/${work}`)
    await sleep(500)
    assert.equal(await at('further'), `#/c/${room}`)
    await on('link', `vocorum://open/c/${work}`)
    await until('his own', async () => (await seen('own')) === 'visible')
    assert.equal(await at('further'), `#/c/${room}`)
  })

  await check('a link to connect with somebody goes to his own hub, brought to the front, and never to the other', async () => {
    const [one, two] = ['01', '02'].map((n) => `vocorum://connect/${'Made-Up_'.repeat(11)}${n}`)
    const waits = async (page: Page) => (JSON.parse((await get(page, '/app/info')).text) as { connectLink: string | null }).connectLink
    await toOther()
    for (const page of ['own', 'further'] as const) await on(page, `(window.__t.told = 0, addEventListener('vocorum-connect-link', () => { window.__t.told++ }), 1)`)
    // His own page takes it as soon as it reads the app's info: that waits here, so that it can be seen where the link lies.
    await on('own', `(() => { const f = window.fetch, held = new Promise((go) => { window.__t.go = () => { window.fetch = f; go() } }); window.fetch = (at, how) => at === '/app/info' && how ? held.then(() => f(at, how)) : f(at, how); return 1 })()`)
    await on('link', one!)
    await until('his own', async () => (await seen('own')) === 'visible' && (await waits('own')) === one)
    assert.equal(await waits('further'), null)
    // The other page cannot take it away.
    assert.deepEqual(await invoke('further', 'connect_taken'), { v: null })
    await on('link', two!)
    await until('the newer one', async () => (await waits('own')) === two)
    assert.deepEqual([await on('own', 'window.__t.told'), await on('further', 'window.__t.told')], [2, 0])
    // And then it takes it, and says to him what this hub, which connects with nobody, makes of it. The other says nothing.
    const says = (page: Page) => on<boolean>(page, `document.body.innerText.includes('Connect is off in your Vocorum')`)
    await on('own', '(window.__t.go(), 1)')
    await until('it says so', () => says('own'))
    assert.deepEqual([await waits('own'), await says('further')], [null, false])
  })

  await check('one call at a time, over both', async () => {
    const query = `channel=${room}`
    assert.deepEqual(await join('own', query), { v: null })
    await until('the call', async () => (await list())[0]!.call)
    assert.deepEqual(await join('further', query), { e: 'OTHER_CALL: hub' })
    await invoke('own', 'hub_show', { id })
    await until('the further one', async () => (await seen('further')) === 'visible')
    assert.equal(await seen('own'), 'visible', 'the page with the call stays in the window')
    assert.deepEqual(await join('further', query, true), { v: null })
    await until('the call at the other', async () => { const [a, b] = await list(); return !a!.call && b!.call })
    assert.equal(await on('own', 'window.__t.why'), true, 'his own page hears why')
    await until('his own page rests', async () => (await seen('own')) === 'hidden')
    await invoke('further', 'voice_close')
    await until('no call', async () => (await list()).every((h) => !h.call))
  })

  if (!ios) await check('closed to the tray with the other in front: it opens on his own, and the other loads anew', async () => {
    assert.equal(await seen('further'), 'visible')
    await invoke('further', 'window_control', { action: 'close' }).catch(() => null)
    await until('no page', async () => (await state('own')) === null && (await state('further')) === null)
    // Opened within half a minute of an alert, the app goes to that alert's hub: here his own.
    await A.post(work, `<@${ownerUserId}> WHILE CLOSED`); await sleep(1500)
    await on('app', '')
    // A Mac with its lid closed says of a window opened anew that it is not seen, with one hub too.
    const there = (p: Seen | null) => (mac || p?.seen === 'visible') && p?.text.includes('work')
    await until('his own page', async () => there(await state('own')), 40)
    assert.deepEqual((await list()).map((h) => h.front), [true, false])
    await invoke('own', 'hub_show', { id })
    await until('the other', async () => there(await state('further')), 40)
    assert.deepEqual([await mine('own'), await mine('further')], ['of A', 'of B'])
  })

  await check('started again: his own hub first, the other signed in, its page only when he opens it', async () => {
    await run.stop(); await open(true); await signedIn()
    const rows = await until('both', async () => { const l = await list(); return l.length === 2 ? l : null })
    assert.deepEqual(rows.map((h) => [h.id, h.name, h.front]), [['own', 'hub', true], [id, 'Bob', false]])
    await sleep(2000)
    assert.equal(await state('further'), null)
    await B.post(work, `<@${ownerUserId}> WHILE NOT LOADED`)
    await until('its alert', async () => (await list())[1]!.unread > 0)
    // Pressed, as an alert is: its page is loaded, at that chat.
    await on('link', `vocorum://open/h/${B.short}/c/${work}`)
    await until('its page', async () => (await state('further'))?.text.includes('WHILE NOT LOADED'), 40)
    assert.equal(await mine('further'), 'of B')
    assert.equal(await mine('own'), 'of A')
    assert.equal((await A.devices()).length + (await B.devices()).length, 2)
  })

  // Its folder beside his own hub's record, as `sh` finds it from the profile.
  const its = `config/hubs/${id}`
  if (linux) await check('started by a link to the other: it opens there, and what a page had put aside at either is gone', async () => {
    await run.stop()
    run.sh(`for d in config/away ${its}/away; do mkdir -p $d; echo half > $d/old.kept; done`)
    await open(true, `vocorum://open/h/${B.short}/c/${room}`)
    await until('the other one there', async () => (await seen('further')) === 'visible' && (await on('further', 'location.hash')) === `#/c/${room}`, 60)
    await signedIn()
    assert.deepEqual([await seen('own'), (await list()).map((h) => h.front)], ['hidden', [false, true]])
    assert.equal(run.sh(`ls config/away ${its}/away | grep kept || true`), '')
  })
  const lockedHere = 'locked, an alert of the other hub opens its page below the cover: not seen, not read there, and without the keys'
  if (ios) await check(lockedHere, async () => {
    // Locked, the question was refused: the cover stands there with its button, and the app is in front.
    const kept = (on: boolean) => run.sh(on
      ? 'xcrun simctl spawn "$udid" defaults write dev.xipz.vocorum vocorum-lock-minutes -int 5; xcrun simctl spawn "$udid" defaults write dev.xipz.vocorum vocorum-lock-said no'
      : 'for k in minutes said; do xcrun simctl spawn "$udid" defaults delete dev.xipz.vocorum vocorum-lock-$k; done')
    await run.stop(); await open(true); await signedIn()
    assert.equal(await on('keys', ''), true, 'without the lock he can type')
    // What each hub was told last: does he look?
    const looks = () => [A, B].map((side) => side.hub.events.connections().some((c) => c.kind === 'app' && c.visible))
    await until('his hub knows that he looks', async () => looks()[0], 10)
    kept(true)
    try {
      await run.stop(); await open(true); await signedIn()
      assert.equal(await on('keys', ''), false)
      await sleep(1500)
      assert.deepEqual(looks(), [false, false])
      await on('link', `vocorum://open/h/${B.short}/c/${work}`)
      await until('its page', async () => (await state('further'))?.text.includes('work'), 40)
      await sleep(1500)
      assert.equal(await on('keys', ''), false)
      assert.deepEqual(looks(), [false, false])
      // Locked at the start, and the answer is yes.
      run.sh('xcrun simctl spawn "$udid" defaults write dev.xipz.vocorum vocorum-lock-said yes')
      await run.stop(); await open(true); await signedIn()
      await until('the lock lifted: his hub knows that he looks', async () => looks()[0], 10)
    } finally { kept(false); await run.stop(); await open(true); await signedIn() }
    await toOther()
    assert.equal(await on('keys', ''), true, 'there he can type once it is open')
  })
  if (mac || win) await check(lockedHere, async () => {
    // In front of him: what B was told last by any of his windows, watched the whole time.
    let read = false
    const watch = setInterval(() => { read ||= B.hub.events.connections().some((c) => c.kind === 'app' && c.visible) }, 20)
    for (const loaded of [false, true]) {
      await run.stop(); run.sh('d=.; [ -d config ] && d=config; printf 0 > "$d/lock"')
      try {
        // It starts locked, and the first answer is yes.
        await open(true); await signedIn()
        if (loaded) { await toOther(); await invoke('further', 'hub_show', { id: 'own' }) }
        await sleep(1500)
        await on('face', 'no'); await on('leave', ''); await sleep(1500); read = false
        await on('link', `vocorum://open/h/${B.short}/c/${work}`)
        await until('its page', async () => (await state('further'))?.text.includes('work'), 40)
        await sleep(2000)
        assert.deepEqual([await seen('own'), await seen('further'), read], ['hidden', 'hidden', false], `loaded before: ${loaded}`)
        await on('face', 'yes'); await on('app', '')
        await until('it shows', async () => (await seen('further')) === 'visible')
        await invoke('further', 'hub_show', { id: 'own' })
        await until('his own shows', async () => (await seen('own')) === 'visible' && (await seen('further')) !== 'visible')
      } finally { run.sh('rm -f lock config/lock') }
    }
    clearInterval(watch)
    await run.stop(); await open(true); await signedIn(); await toOther()
  })

  // --older <an earlier app without this>: he goes back to it, and forward again.
  const older = arg('older')
  if (linux && older) await check('an older app started after it: signed in to his own hub, and the other is untouched when he comes back', async () => {
    await run.stop()
    const old = await linux.launchLinux({ app: older, link: '', profile, args: [] })
    try {
      await until('the older app signed in', () => old.eval<boolean>(`document.body.innerText.includes('work')`), 60)
      assert.deepEqual(await old.eval(`fetch('/app/info').then((r) => r.json()).then((i) => [localStorage.getItem('mine'), 'place' in i, i.features.includes('two-hubs')])`), ['of A', false, false])
    } finally { await old.stop() }
    await open(true); await signedIn()
    assert.equal(await mine('own'), 'of A')
    assert.equal((await invoke('own', 'hub_show', { id }))!.e, undefined)
    await until('its page', async () => (await state('further'))?.text.includes('work'), 40)
    assert.equal(await mine('further'), 'of B')
    assert.equal((await A.devices()).length + (await B.devices()).length, 2)
  })

  await check('the further hub removes this device: his own stays signed in', async () => {
    assert.equal(run.sh(`ls ${its}/hub.json`), `${its}/hub.json`)
    await B.hub.store.revokeDevice((await B.devices())[0]!.id)
    B.hub.disconnectDevice?.((await B.hub.store.listDevices())[0]!.id)
    await sleep(4000)
    assert.match((await get('own', '/client/auth/status')).text, new RegExp(device))
    assert.equal((await A.devices()).length, 1)
  })
  await check('logged out there: his own page shows, and at the next start nothing of the other is left', async () => {
    await logOut('further')
    await until('one hub', async () => (await list()).length === 1 && (await seen('own')) === 'visible')
    assert.match((await get('own', '/client/auth/status')).text, new RegExp(device))
    assert.equal(run.sh(`ls ${its} | grep -E 'hub.json|device-key' || true`), '')
    await run.stop(); await open(true); await signedIn()
    await until('its folder gone', () => run.sh(`ls -d ${its} 2>/dev/null || true`) === '')
    assert.equal(await mine('own'), 'of A')
  })

  await check('his own hub left, the other stays: it shows, also at the next start, and gives no app update', async () => {
    assert.deepEqual(await invoke('own', 'hub_add', { link: await B.link('again'), name: 'Bob' }), { v: null })
    await until('the further hub signed in', async () => (await state('further'))?.text.includes('work'), 60)
    await invoke('further', 'hub_show', { id: 'own' })
    await until('his own page seen', async () => (await seen('own')) === 'visible')
    await logOut('own')
    await until('the other one shows', async () => (await seen('further')) === 'visible')
    assert.equal((await A.devices()).length, 0)
    await run.stop(); await open(true)
    await until('the other one shows', async () => { const r = await state('further'); return r?.seen === 'visible' && r.text.includes('work') }, 60)
    const { v, e } = (await invoke('further', 'check_app_update'))!
    assert.ok(e || !v, JSON.stringify(v))
  })
  }
} catch (e) {
  failed++
  console.log(`FAIL  ${(e as Error).stack}`)
} finally {
  await run?.stop().catch(() => {})
  win?.cleanWindows(); mac?.cleanMac(); ios?.cleanIos()
  maker?.close(); still?.close()
  await A.hub.stop(); await B.hub.stop()
  for (const root of [t.paths.root, second, ...(browser ? [path.dirname(browser.bin)] : [])]) fs.rmSync(root, { recursive: true, force: true })
}
console.log(failed ? `${failed} failed` : 'Two hubs in one app: all checks passed')
process.exit(failed ? 1 : 0)
