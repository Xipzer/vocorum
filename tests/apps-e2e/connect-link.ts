// A link to connect with somebody (vocorum://connect/...) in the real Linux app, as the desktop hands it over: with the start,
// and by a further start while the app runs. The app has folders and a D-Bus session of its own, so it is the one instance there.
// A debug build: the page is asked through e2e.rs.
//
//   node --import tsx tests/apps-e2e/connect-link.ts --app <the app's program>

import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { throwawayHub } from './hub.ts'

const { values: args } = parseArgs({ options: { app: { type: 'string' } } })
if (!args.app) throw new Error('--app <program>')
// The shortest one and two of the longest: 90 and 800 letters.
const made = (letters: number, n: string) => `vocorum://connect/${'Made-Up_'.repeat(100).slice(0, letters - n.length)}${n}`
const ONE = made(90, '01'), TWO = made(800, '02'), THREE = made(800, '03')
const wrap = (process.env['VOCORUM_E2E_WRAP'] ?? '').split(' ').filter(Boolean)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until<T>(what: string, is: () => Promise<T | false | null | undefined> | T | false | null | undefined, seconds = 60): Promise<T> {
  let last = ''
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(200)) {
    const got = await Promise.resolve().then(is).catch((e) => ((last = String(e)), null))
    if (got) return got as T
  }
  throw new Error(`${what}: not within ${seconds} s. ${last}`)
}

const t = await throwawayHub()
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'connect-link-')), home = path.join(dir, 'home'), door = path.join(dir, 'door'), log = path.join(dir, 'app.log')
const config = path.join(home, 'config/dev.xipz.vocorum')
for (const d of [home, door]) fs.mkdirSync(d)
const env: NodeJS.ProcessEnv = {
  ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'), XDG_CACHE_HOME: path.join(home, 'cache'), XDG_STATE_HOME: path.join(home, 'state'),
  VOCORUM_DATA_DIR: '', VOCORUM_NO_APPROVAL_KEY: '1', VOCORUM_E2E_DOOR: door,
}
// Under the wrapper too: it gives the app another user number, and a bus takes only its own.
const bus = spawn(wrap[0] ?? 'dbus-run-session', [...wrap.slice(1), ...(wrap.length ? ['dbus-run-session'] : []), '--', 'sh', '-c', `echo "$DBUS_SESSION_BUS_ADDRESS" > '${dir}/bus.new'; mv '${dir}/bus.new' '${dir}/bus'; exec sleep 3600`], { env, stdio: 'ignore', detached: true })
env['DBUS_SESSION_BUS_ADDRESS'] = await until('the session bus', () => fs.existsSync(`${dir}/bus`) && fs.readFileSync(`${dir}/bus`, 'utf8').trim(), 10)

const start = (...words: string[]) => spawn(wrap[0] ?? args.app!, wrap.length ? [...wrap.slice(1), args.app!, ...words] : words, { env, stdio: ['ignore', 'ignore', fs.openSync(log, 'a')], detached: true })
const end = async (child: ChildProcess) => {
  const group = (signal: NodeJS.Signals | 0) => { try { return process.kill(-child.pid!, signal) } catch { return false } }
  group('SIGTERM')
  for (let i = 0; i < 30 && group(0); i++) await sleep(100)
  group('SIGKILL')
}
let app: ChildProcess | null = null
const stop = async () => { if (app) await end(app); app = null }
/** The app there is gets the words, and the start ends. */
async function again(...words: string[]) {
  const child = start(...words), code = await Promise.race([new Promise((r) => child.once('exit', r)), sleep(30_000).then(() => 'still there')])
  if (code !== 0) await end(child)
  assert.equal(code, 0, 'a further start ends by itself')
}

let asked = 0
async function on<T>(expression: string): Promise<T> {
  const n = ++asked, file = path.join(door, `ask-${n}.js`), answer = path.join(door, `answer-${n}.json`)
  fs.writeFileSync(`${file}.new`, `own\n(async () => (${expression}))().then((v) => ({ v }), (e) => ({ e: String(e) })).then((out) => fetch('/app/e2e/answer/${n}', { method: 'POST', body: JSON.stringify(out) }))`)
  fs.renameSync(`${file}.new`, file)
  for (let i = 0; i < 100 && !fs.existsSync(answer); i++) await sleep(50)
  if (!fs.existsSync(answer)) { fs.rmSync(file, { force: true }); throw new Error('the page did not answer') }
  const { v, e, none } = JSON.parse(fs.readFileSync(answer, 'utf8')) as { v: T; e?: string; none?: boolean }
  if (e || none) throw new Error(e ?? 'no page')
  return v
}
type Info = { connectLink: string | null; pendingLink: string | null; pairing: string | null; paired: boolean; features: string[] }
const info = () => on<Info>(`fetch('/app/info').then((r) => r.json())`)
const invoke = (cmd: string, given: object = {}) => on(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(given)}).then(() => 1)`)
const page = () => until('the page', () => on<boolean>(`document.readyState === 'complete' && document.body.innerText.trim() !== ''`))
const listen = () => on(`(window.told = [], ['vocorum-connect-link', 'vocorum-pair-link', 'vocorum-pairing', 'vocorum-pair-failed'].forEach((name) => addEventListener(name, () => window.told.push(name))), 1)`)
const told = () => on<string[]>('window.told')
/** Nothing took it for a pairing link. */
const noPairing = async (link: string | null, paired: boolean) => {
  const { connectLink, pendingLink, pairing, paired: is } = await info()
  assert.deepEqual({ connectLink, pendingLink, pairing, paired: is }, { connectLink: link, pendingLink: null, pairing: null, paired })
  assert.equal(await on(`document.querySelectorAll('.pair-link-notice').length`), 0)
}

/** Signed in, the page has the link at once: it says so to the app, and asks him; a hub that cannot connect says that. */
const looks = () => on<string | null>(`(document.querySelector('.connect input')?.value || /[^.]*connect with others[^.]*[.]/.exec(document.body.innerText)?.[0]) ?? null`)
const asks = async (link: string) => {
  const said = await until('the page asks', looks, 20)
  if (!said.includes('connect with others')) assert.equal(said, link)
  await noPairing(null, true)
}
const asksNothing = async () => {
  for (const end = Date.now() + 4000; Date.now() < end; await sleep(200)) assert.equal(await looks(), null)
  await noPairing(null, true)
}

/** The note an update leaves for the start after it. */
const updated = () => fs.writeFileSync(path.join(config, 'resume.json'), JSON.stringify({ open: true, focus: false, minimized: false, maximized: false, place: null }))

let failed = 0
async function check(what: string, does: () => Promise<unknown>) {
  try { await does(); console.log(`pass  ${what}`) } catch (e) { failed++; console.log(`FAIL  ${what}: ${(e as Error).message.slice(0, 1200)}`) }
}
try {
  await check('started by it, with no hub yet: it waits, and nothing is done with it', async () => {
    app = start(ONE); await page(); await sleep(1500)
    await noPairing(ONE, false)
    assert.ok((await info()).features.includes('connect-link'))
    // The scanner takes the page's word for what he scans; a computer has none.
    for (const given of [{}, { what: 'connect' }, { what: 'not thought of yet' }]) await assert.rejects(invoke('scan_qr', given), /NO_CAMERA/)
  })
  await check('running: a newer one replaces it, and the page is told once', async () => {
    await listen(); await again(TWO)
    await until('the newer one', async () => (await info()).connectLink === TWO, 10)
    assert.deepEqual(await told(), ['vocorum-connect-link'])
    await noPairing(TWO, false)
  })
  await check('any other form does not come to the page', async () => {
    for (const bad of [`${THREE}?x=1`, `${THREE}/more`, made(801, '04'), 'vocorum://connect/Made-Up_', `${THREE}%41`, 'vocorum://connect']) await again(bad)
    await sleep(1000)
    assert.deepEqual(await told(), ['vocorum-connect-link'])
    await noPairing(TWO, false)
  })
  await check('it goes once it is taken, and stays for one who took an older one', async () => {
    await invoke('connect_taken', { link: ONE })
    await noPairing(TWO, false)
    await invoke('connect_taken')
    await noPairing(null, false)
  })
  await check('it is still there once he is signed in, and he is asked', async () => {
    await again(ONE); await noPairing(ONE, false)
    await invoke('pair', { link: await t.pairLink('of the test') })
    await on(`(setTimeout(() => location.reload()), 1)`); await sleep(1000); await page()
    await asks(ONE)
  })
  await check('it is only in memory: a start without it has none', async () => {
    await stop(); app = start(); await page()
    await asksNothing()
  })
  await check('started by it, signed in', async () => {
    await stop(); app = start(ONE); await page()
    await asks(ONE)
  })
  await check('running, signed in: he is asked about the newer one', async () => {
    await stop(); app = start(); await page(); await asksNothing()
    await again(TWO)
    await asks(TWO)
  })
  await check('its window closed: the window opens, and the page finds it', async () => {
    await invoke('window_control', { action: 'close' }).catch(() => {})
    await until('no window', () => on('1').then(() => false, (e) => String(e).includes('no page')), 15)
    await again(THREE); await page()
    await asks(THREE)
  })
  await check('an update starts the app again with the words it had: he is not asked a second time', async () => {
    await stop()
    updated()
    app = start(ONE); await page()
    await asksNothing()
  })
  await check('nor does --pair pair it again after an update, where he has logged out since', async () => {
    await invoke('forget_hub'); await stop()
    const link = await t.pairLink('at the start')
    updated()
    app = start('--pair', link); await page(); await sleep(4000)
    await noPairing(null, false)
    await stop(); app = start('--pair', link)
    await until('paired by the same link, not used before', async () => (await info()).paired)
  })
  await stop()
  await check('it stands in no file of the app, its log or the hub', async () => {
    const files = [home, t.paths.root].flatMap((root) => fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name)))
    assert.ok(files.length > 20 && fs.existsSync(path.join(config, 'hub.json')), 'the folders are the ones the app used')
    assert.deepEqual([log, ...files].filter((file) => fs.readFileSync(file).includes('Made-Up_')), [])
  })
} finally {
  await stop()
  await end(bus)
  await t.stop()
  if (failed) console.log(`the app's log: ${log}`)
  else fs.rmSync(dir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
