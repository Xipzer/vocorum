// UI over the air, end to end on Linux: a desktop app built with a UI key takes a signed bundle
// from a throwaway hub and runs it, refuses a tampered one, and goes back to the last good one when
// a bundle's page never draws. Then the app as a login item starts it, in the background with no
// window: a waiting bundle is taken there and stays on trial however long no window opens, also
// over a restart, a bundle the hub announces meanwhile is fetched, and the first window draws the
// newest. Exits 1 when a check fails.
//
//   node --import tsx tests/apps-e2e/ui-bundles.ts --app <debug build with VOCORUM_UI_PUBKEY> \
//        --key <the matching ed25519 private key, PEM> --dist <the built web app>
//   ... --app <program> --folder <a bundle folder the maker wrote>
//
// The bundles are the given web app with one marker added, so the page shows which one runs. It is asked by the door of a debug
// build (e2e.rs): the app ends the process of a page that never drew, and WebDriver has lost its page with that for good.
// With --folder, the test serves a copy of a real maker's output instead and checks that its
// newest bundle is taken, runs, draws and is reported (the maker and the loader agree).

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { HUB_API } from '../../src/ui-bundles.ts'

const { values: args } = parseArgs({ options: { app: { type: 'string' }, key: { type: 'string' }, dist: { type: 'string' }, folder: { type: 'string' } } })
if (!args.app || (!args.folder && (!args.key || !args.dist))) throw new Error('--app <program> (--key <private key PEM> --dist <web app folder> | --folder <maker output>)')
const key = args.key ? crypto.createPrivateKey(fs.readFileSync(args.key)) : null
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-ui-bundles-'))
if (args.folder) fs.cpSync(args.folder, folder, { recursive: true })
fs.mkdirSync(path.join(folder, 'manifests'), { recursive: true })
fs.mkdirSync(path.join(folder, 'bundles'), { recursive: true })
process.env['VOCORUM_UI_BUNDLES'] = folder
const { throwawayHub } = await import('./hub.ts')
const { launchLinux, startLinuxHidden } = await import('./linux.ts')

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex')
const files = (dir: string, base = dir): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name))]))

// A bundle of the web app whose page writes `marker` on <html> (or, with `dead`, never starts).
function publish(seq: number, marker: string, opts: { dead?: boolean; tamper?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-ui-src-'))
  fs.cpSync(args.dist!, dir, { recursive: true })
  const index = path.join(dir, 'index.html')
  let html = fs.readFileSync(index, 'utf8')
  html = opts.dead ? html.replace(/<script[^>]+type="module"[^>]*><\/script>/, '') : html.replace('<html', `<html data-ui-marker="${marker}"`)
  fs.writeFileSync(index, html)
  const list = files(dir).sort()
  const hashes = Object.fromEntries(list.map((f) => [f, sha(fs.readFileSync(path.join(dir, f)))]))
  if (opts.tamper) fs.appendFileSync(index, '<!-- changed after signing -->')
  const archive = path.join(folder, 'tmp.tgz')
  execFileSync('tar', ['-czf', archive, '--owner=0', '--group=0', '-C', dir, ...list])
  const bundle = fs.readFileSync(archive)
  const bundleSha = sha(bundle)
  fs.renameSync(archive, path.join(folder, 'bundles', bundleSha))
  const manifest = Buffer.from(JSON.stringify({ seq, commit: marker, built_at: new Date().toISOString(), shell: { min: '0.0.0', max: '99.0.0' }, hub_api: HUB_API, bundle_sha256: bundleSha, files: hashes }))
  fs.writeFileSync(path.join(folder, 'manifests', `${seq}.json`), manifest)
  fs.writeFileSync(path.join(folder, 'manifests', `${seq}.sig`), crypto.sign(null, manifest, key!).toString('base64'))
  fs.rmSync(dir, { recursive: true, force: true })
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let failed = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`)
  if (!ok) failed = 1
}

const hub = await throwawayHub()
// The first bundle waits before the app starts, so its first check finds it; later ones come
// through the hub's announcement.
if (!args.folder) publish(1, 'one')
const door = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-ui-door-'))
let run = await launchLinux({ app: args.app, link: await hub.pairLink('ui-bundles-test'), env: { VOCORUM_E2E_DOOR: door } })
let asked = 0
async function ask<T>(expression: string): Promise<T> {
  if (args.folder) return run.eval<T>(expression)
  const n = ++asked, file = path.join(door, `ask-${n}.js`), answer = path.join(door, `answer-${n}.json`)
  fs.writeFileSync(`${file}.new`, `own\n(async () => (${expression}))().then((v) => ({ v }), (e) => ({ e: String(e) })).then((out) => fetch('/app/e2e/answer/${n}', { method: 'POST', body: JSON.stringify(out) }))`)
  fs.renameSync(`${file}.new`, file)
  for (let i = 0; i < 100 && !fs.existsSync(answer); i++) await sleep(50)
  if (!fs.existsSync(answer)) throw new Error(`the page did not answer: ${expression.slice(0, 80)}`)
  const { v, e, none } = JSON.parse(fs.readFileSync(answer, 'utf8')) as { v: T; e?: string; none?: boolean }
  if (e || none) throw new Error(e ?? 'no page')
  return v
}
type Info = { ui: { running: number | null; ready: number | null; builtin: number } }
const info = () => ask<Info>(`fetch('/app/info').then((r) => r.json())`)
const until = async (what: string, test: () => Promise<boolean>, ms = 60_000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await test().catch(() => false)) return true
    await sleep(1000)
  }
  console.log(`      (gave up waiting for ${what})`)
  return false
}
const marker = () => ask<string | null>(`document.documentElement.dataset.uiMarker ?? null`)
type Saved = { current: number | null; good: number | null; trial: number | null; ready: number | null; highest: number }
const profile = run.profile!
const saved = () => JSON.parse(fs.readFileSync(path.join(profile, 'config', 'ui', 'state.json'), 'utf8')) as Saved
// Read from the disk: what the page answers a test is something it sends, and a new page waits for all of that. A window nobody
// is at moves by itself, maybe before this looks.
const good = (seq: number) => until(`bundle ${seq} to be good`, async () => saved().good === seq && saved().trial === null, 90_000)
const here = (seq: number) => until(`bundle ${seq}`, async () => [saved().ready, saved().current].includes(seq))
// What the page does when it decides to move: tell the shell, then reload.
const move = async () => {
  if (saved().ready !== null) await ask(`window.__TAURI_INTERNALS__.invoke('ui_apply').then(() => setTimeout(() => location.reload(), 200))`).catch((e) => { if (saved().ready !== null) throw e })
}

try {
  await until('the app to sign in', async () => (await ask<boolean>(`fetch('/client/auth/status').then((r) => r.json()).then((s) => s.signedIn)`)) === true)

  if (args.folder) {
    const seq = Math.max(...fs.readdirSync(path.join(folder, 'manifests')).map((n) => /^(\d+)\.sig$/.exec(n)?.[1]).filter(Boolean).map(Number))
    check(`the maker's bundle ${seq} is fetched and stored`, await until(`bundle ${seq} to be ready`, async () => (await info()).ui.ready === seq, 90_000))
    await move()
    check('the app runs it and its page draws', await until('the page to draw from the bundle', async () => (await info()).ui.running === seq && (await ask<number>(`document.getElementById('root')?.childElementCount ?? 0`)) > 0, 30_000))
    const reports = () => hub.hub.uiBundles.kept()
    check('the hub hears it loaded', await until('a loaded report', async () => reports().some((r) => r.seq === seq && (r.status === 'loaded' || (r as { state?: string }).state === 'running')), 30_000), JSON.stringify(reports()))
    throw 'done'
  }
  check('a signed bundle is fetched and stored', await here(1))
  await move()
  await sleep(3000)
  check('the app runs it after moving', (await until('marker one', async () => (await marker()) === 'one', 20_000)) && (await info()).ui.running === 1, JSON.stringify({ marker: await marker().catch((e) => String(e)), ui: (await info().catch(() => null))?.ui }))
  // The page from a bundle is served under the same policy as the page built into the app: it may frame
  // a Workspace site on this device's loopback (the bundle's policy had fallen behind).
  const policy = await ask<string | null>(`fetch('/', { cache: 'no-store' }).then((r) => r.headers.get('content-security-policy'))`)
  check('a page from a bundle carries the app\'s own policy', Boolean(policy?.includes('frame-src hubws: https://hubws.invalid http://127.0.0.1:*') && policy.includes("script-src 'self'")), String(policy).slice(0, 80))
  await sleep(2000)

  publish(2, 'two', { tamper: true })
  await sleep(20_000)
  const afterTamper = await info()
  check('a tampered bundle is refused and the good one stays', afterTamper.ui.ready === null && afterTamper.ui.running === 1, JSON.stringify(afterTamper.ui))

  check('it becomes the good one, a minute after it drew', await good(1), JSON.stringify(saved()))
  publish(3, 'dead', { dead: true })
  check('a bundle whose page never draws is fetched', await here(3))
  await move()
  const moved = Date.now()
  check('the app goes back to the last good one', (await until('marker one again', async () => saved().current === 1 && saved().trial === null && (await marker()) === 'one')), `${Math.round((Date.now() - moved) / 1000)} s; ${JSON.stringify(saved())}`)

  publish(4, 'four')
  check('the next good bundle is still taken', await here(4))
  await move()
  check('and runs', await until('marker four', async () => (await marker()) === 'four', 20_000))
  // The hub keeps each device's last reports (GET /client/ui/reports for the owner).
  const reports = () => hub.hub.uiBundles.kept()
  check('the hub hears that it runs', await until('a running report for 4', async () => reports().some((r) => r.seq === 4 && r.status === 'loaded'), 15_000), JSON.stringify(reports()))

  // Started in the background, as at login (a Mac took a waiting bundle at such a start,
  // gave it up after 20 s with no window, and refused it for good).
  check('it becomes the good one too', await good(4), JSON.stringify(saved()))
  publish(5, 'five')
  check('a bundle waits before the app is closed', await here(5))
  await run.stop()
  const fellBack = (seq: number) => reports().some((r) => r.seq === seq && r.status === 'fell-back')
  let hidden = await startLinuxHidden({ app: args.app, profile })
  await sleep(45_000)
  check('a start in the background takes the waiting bundle on trial', saved().current === 5 && saved().trial === 5, JSON.stringify(saved()))
  check('and keeps it with no window for longer than a trial', saved().highest < 5 && !fellBack(5), JSON.stringify(saved()))
  await hidden.stop()
  hidden = await startLinuxHidden({ app: args.app, profile })
  // Past the app's own check at 15 s: from here only the hub's announcement brings a new bundle.
  await sleep(25_000)
  check('a restart still in the background keeps it on trial', saved().current === 5 && saved().trial === 5 && saved().good === 4, JSON.stringify(saved()))
  publish(6, 'six')
  check('a bundle announced while the app has no window is fetched', await here(6), JSON.stringify(saved()))
  await hidden.stop()

  run = await launchLinux({ app: args.app, link: '', profile, args: [], env: { VOCORUM_E2E_DOOR: door } })
  check('the first window draws the newest bundle', await until('marker six', async () => (await marker()) === 'six', 30_000), JSON.stringify(saved()))
  check('which becomes the good one', await good(6), JSON.stringify(saved()))
  check('and the hub hears it loaded', await until('a loaded report for 6', async () => reports().some((r) => r.seq === 6 && r.status === 'loaded'), 15_000), JSON.stringify(reports()))
} catch (e) {
  if (e !== 'done') throw e
} finally {
  await run.stop()
  await hub.stop()
  fs.rmSync(door, { recursive: true, force: true })
  fs.rmSync(folder, { recursive: true, force: true })
}
console.log(failed ? 'UI bundles: a check failed' : 'UI bundles: every check passed')
process.exit(failed)
