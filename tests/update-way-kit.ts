// The whole way of an update, on a made-up hub: a newer version takes the place of the one that runs, the hub starts again
// on its port and data, its screens are signed before that or after, and an app around the page keeps them as the real one
// does (apps/desktop bundles.rs, updates.rs). Nothing of this computer is installed.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { updateSources } from '../src/extensions.ts'
import type { Found, UpdateSource } from '../src/updates.ts'
import { Hub } from '../src/hub.ts'
import { engine, IOS_APP_FEATURES, startFold, webDir } from './fold-kit.ts'

export const OLD = 'a'.repeat(40), NEW = 'b'.repeat(40)
const release = (commit: string, title: string, notes: string[] = []) => ({ commit, date: '2026-12-01T11:00:00+00:00', title, notes })
const BEFORE = release(OLD, 'Boards: a card keeps its place')
export const NEWS = [
  release(NEW, 'Voice notes play on while you read another chat'),
  release('c'.repeat(40), 'Search finds a word inside a file name'),
  release('d'.repeat(40), 'A long name in the list of members ends in dots and is shown whole under the pointer'),
  release('e'.repeat(40), 'A photo opens where it was pressed'),
  release('f'.repeat(40), 'The list of servers keeps its place'),
]
/** The screens of the two versions, by the number their signer gave them, and the ones built into the app. */
export const SCREENS = { built: 8, old: 11, new: 12 }

const sha = (bytes: Buffer | string) => crypto.createHash('sha256').update(bytes).digest('hex')
const rest = (ms: number) => new Promise((r) => setTimeout(r, ms))

export type Times = {
  /** How long a look for a new version takes (ms). */
  looks?: number
  /** How long the updater takes to build the version, and to try it on a copy (ms). */
  build?: number
  tries?: number
  /** How long the hub runs on once it is to be restarted, how long it is away, and how long the updater watches the new one. */
  leaves?: number
  away?: number
  watches?: number
  /** When the screens of the new version are signed: before the hub is back, so long after it, or not at all. Or there is
   *  nothing new in them. */
  signed?: 'before' | number | 'never' | 'same'
}
export type Way = Awaited<ReturnType<typeof startWay>>

export async function startWay({ looks = 0, build = 900, tries = 500, leaves = 400, away = 1200, watches = 800, signed = 'before' }: Times = {}) {
  const times = { looks, build, tries, leaves, away, watches, signed }
  const root = fs.mkdtempSync(path.join(process.env['TMPDIR'] ?? '/tmp', 'vocorum-way-'))
  // One build under two names: which one a page runs is the name of the script it started from.
  const app = { [SCREENS.old]: path.join(root, 'old'), [SCREENS.new]: path.join(root, 'new') } as Record<number, string>
  for (const dir of Object.values(app)) fs.cpSync(webDir, dir, { recursive: true })
  const next = path.join(app[SCREENS.new]!, 'index.html'), html = fs.readFileSync(next, 'utf8')
  const entry = /src="(\/assets\/[^"]+\.js)"/.exec(html)![1]!, renamed = entry.replace(/\.js$/, '-next.js')
  fs.renameSync(path.join(app[SCREENS.new]!, entry), path.join(app[SCREENS.new]!, renamed))
  // A part that is read later asks for the first one by its name: by the old one it would bring in a second app.
  const assets = path.join(app[SCREENS.new]!, 'assets')
  for (const file of fs.readdirSync(assets).filter((name) => name.endsWith('.js'))) {
    const at = path.join(assets, file), code = fs.readFileSync(at, 'utf8')
    if (code.includes(path.basename(entry))) fs.writeFileSync(at, code.replaceAll(path.basename(entry), path.basename(renamed)))
  }
  fs.writeFileSync(next, html.replace(entry, renamed))

  const bundles = path.join(root, 'bundles')
  fs.mkdirSync(path.join(bundles, 'manifests'), { recursive: true })
  /** What the signer writes for the screens of a version: the signature last. */
  const sign = (seq: number, commit: string) => {
    const manifest = JSON.stringify({ seq, commit, shell: { min: '0.2.0', max: '0.2.99' }, hub_api: 1, bundle_sha256: sha(commit), files: { 'index.html': sha(fs.readFileSync(path.join(app[seq]!, 'index.html'))) } })
    fs.writeFileSync(path.join(bundles, 'manifests', `${seq}.json`), manifest)
    fs.writeFileSync(path.join(bundles, 'manifests', `${seq}.sig`), Buffer.alloc(64, seq).toString('base64'))
  }
  sign(SCREENS.old, OLD)

  process.env['VOCORUM_UI_BUNDLES'] = bundles
  const f = await startFold({ motion: true })
  // Signed in on the first hub: the ones after it know the device.
  await (await f.page()).context().close()
  const way = {
    f, times, bundles, sign, entries: { [SCREENS.old]: entry, [SCREENS.new]: renamed } as Record<number, string>, app,
    hub: f.hub,
    /** The commit the hub runs, what is published, and how often it was installed. */
    runs: OLD, published: true, installs: 0,
    /** Said by the updater instead of putting the version in place. */
    fails: null as string | null,
    /** The hub stops and another one starts on the same data and port, with this version. */
    async restart(commit: string) {
      const { port, options: { paths, config } } = way.hub
      await way.hub.stop()
      await rest(times.away)
      way.runs = commit
      if (commit === NEW && times.signed === 'before') sign(SCREENS.new, NEW)
      way.hub = new Hub({ paths, config, port, webDir: app[commit === NEW && times.signed !== 'same' ? SCREENS.new : SCREENS.old]! })
      await way.hub.start()
      if (commit === NEW && typeof times.signed === 'number') setTimeout(() => sign(SCREENS.new, NEW), times.signed)
    },
    /** The version from before again, and nothing of the new one. `looked`: the hub has looked for one since it started. */
    async back(looked = true) {
      Object.assign(way, { published: true, installs: 0, fails: null })
      fs.rmSync(path.join(bundles, 'manifests', `${SCREENS.new}.sig`), { force: true })
      fs.rmSync(path.join(bundles, 'manifests', `${SCREENS.new}.json`), { force: true })
      fs.rmSync(path.join(way.hub.options.paths.root, 'update.json'), { force: true })
      const { away } = times
      times.away = 0
      await way.restart(OLD)
      times.away = away
      if (looked) await way.hub.updates.check()
    },
    async stop() {
      updateSources.splice(updateSources.indexOf(source), 1)
      delete process.env['VOCORUM_UI_BUNDLES']
      if (way.hub !== f.hub) await way.hub.stop()
      await f.stop().catch(() => {})
      fs.rmSync(root, { recursive: true, force: true })
    },
  }
  const source: UpdateSource = {
    runs: () => true,
    ownBackup: true,
    commit: async () => way.runs,
    async look(): Promise<Found> {
      await rest(times.looks)
      const offered = way.published && way.runs === OLD
      return { current: way.runs === OLD ? BEFORE : NEWS[0]!, source: 'test', target: offered ? NEW : null, available: offered ? NEWS : [], blocked: null }
    },
    async install(_paths, _repo, found, step) {
      way.installs++
      step('build', 'Building')
      await rest(times.build)
      step('check', 'Trying')
      await rest(times.tries)
      if (way.fails) throw new Error(way.fails)
      step('restart', 'Restarting')
      await rest(times.leaves)
      await way.restart(found.target)
      await rest(times.watches)
    },
  }
  updateSources.push(source)
  f.hub.api.webDir = app[SCREENS.old]!
  await f.hub.updates.check()
  return way
}

// The app's side in the page: its commands go to the test (`shellSays`), and its one line to the hub is opened again by itself.
const BRIDGE = `(() => {
  const callbacks = new Map(); let next = 1, channel = null, index = 0
  const tell = (frame) => callbacks.get(channel)?.({ index: index++, message: frame })
  const connect = () => {
    const ws = new WebSocket('ws://' + location.host + '/client/events')
    ws.onmessage = (m) => { const frame = JSON.parse(m.data); if (frame.t === 'HELLO' || frame.t === 'UI_BUNDLE') void window.shellSays('look'); tell(frame) }
    ws.onclose = () => { tell({ t: 'CLOSED', d: null }); setTimeout(connect, 300) }
  }
  window.__TAURI_INTERNALS__ = {
    transformCallback: (cb) => { callbacks.set(next, cb); return next++ },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: (cmd, args) => {
      if (cmd !== 'events_subscribe') return window.shellSays(cmd, args)
      channel = args.channel.id
      connect()
      return Promise.resolve(null)
    },
  }
})()`

export type Kind = 'phone' | 'tablet' | 'computer' | 'linux' | 'browser'
const SIZES = { phone: { width: 393, height: 852 }, tablet: { width: 1180, height: 820 }, computer: { width: 1440, height: 900 }, linux: { width: 1100, height: 700 }, browser: { width: 1280, height: 860 } } as const

/** A signed-in window of this kind. In an app (all but `browser`) what the app holds outlives the page: the screens it runs,
 *  the ones that wait, and its own version. `offer`: the version of the app the hub has for a computer, once it is updated. */
export async function openWay(way: Way, kind: Kind, { fetches = 500, offer = null as string | null, scale = 1, storage = {} as Record<string, string | null>, knows = true, features = ['resumed'] } = {}) {
  const { f } = way, native = kind !== 'browser', handheld = kind === 'phone' || kind === 'tablet'
  const first = await f.page(SIZES[kind], { theme: 'dark', ...storage }, { touch: handheld, windows: kind === 'computer', ios: handheld ? [...IOS_APP_FEATURES, ...features] : false, scale, motion: true })
  const context = first.context()
  const shell = {
    /** The screens the app shows, those it has fetched and holds ready, and how often a page asked it to move. */
    running: SCREENS.old, ready: null as number | null, applied: 0,
    version: '0.2.70', /** Its look for its own version gets no answer. */ silent: false, installed: 0, asked: [] as string[], hurried: false,
    page: first, loads: 0,
    /** How often a page asked the hub to update. */
    posts: 0,
    /** Check for Updates in the app's own menu: the page takes it as it hears of it. */
    chosen: false,
    async choose() {
      shell.chosen = true
      await shell.page.evaluate(`window.dispatchEvent(new Event('vocorum-update-check'))`)
    },
    /** The app is closed, by him or for its own update, and opened again: it starts on what it holds ready. */
    async reopen(hash = '') {
      const at = hash || new URL(shell.page.url()).hash
      await shell.page.close()
      if (shell.ready) Object.assign(shell, { running: shell.ready, ready: null })
      shell.page = await context.newPage()
      shell.page.setDefaultTimeout(10_000)
      shell.page.on('load', () => shell.loads++)
      await shell.page.goto(`${f.origin}/${at}`)
    },
  }
  first.on('load', () => shell.loads++)
  context.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/client/hub/update') shell.posts++ })
  const offered = () => (offer && way.runs === NEW && shell.version !== offer ? offer : null)
  let looking = false
  const look = async () => {
    if (looking) return
    looking = true
    try {
      const newest = fs.readdirSync(path.join(way.bundles, 'manifests')).filter((n) => n.endsWith('.sig')).map((n) => parseInt(n)).sort((a, b) => b - a)[0]!
      if (newest <= Math.max(shell.running, shell.ready ?? 0)) return
      await rest(fetches)
      shell.ready = newest
    } finally { looking = false }
  }
  if (native) {
    await context.addInitScript(BRIDGE)
    // What the page knows the app on Linux by. The WebKit here calls itself a Mac.
    if (kind === 'linux') await context.addInitScript(`Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15' })`)
    await context.exposeFunction('shellSays', async (cmd: string, args?: { now?: boolean }) => {
      if (cmd === 'look') return void look()
      shell.asked.push(cmd)
      if (cmd === 'ui_pending') {
        shell.hurried ||= args?.now === true
        return shell.ready
      }
      if (cmd === 'ui_apply') {
        if (!shell.ready) throw new Error('No UI bundle is ready')
        shell.applied++
        return Object.assign(shell, { running: shell.ready, ready: null }).running
      }
      if (cmd === 'check_app_update' && shell.silent) throw new Error('No answer')
      if (cmd === 'check_app_update') return offered() && { version: offered(), notes: '- The tray menu opens where it is pressed.' }
      if (cmd === 'install_app_update') {
        // As long as a real one takes at least: its bar goes on meanwhile.
        await rest(2500)
        shell.installed++
        shell.version = offer!
        setTimeout(() => void shell.reopen().catch(() => {}), 0)
        return new Promise(() => {})
      }
      if (cmd === 'take_update_check') return shell.chosen && !(shell.chosen = false)
      return cmd === 'window_maximized' || cmd === 'auto_update' ? false : null
    })
    // The app hands its page out itself, also while the hub is away. To Chromium such a page is from elsewhere, and the hub
    // on this computer is not for it until it is allowed.
    if (engine === 'chromium') await context.grantPermissions(['local-network-access'])
    await context.route((url) => url.origin === f.origin && !/^\/(client|attachments|app)\//.test(url.pathname), async (route) => {
      const { pathname } = new URL(route.request().url())
      const file = path.join(way.app[shell.running]!, pathname === '/' ? 'index.html' : pathname)
      await (fs.existsSync(file) && fs.statSync(file).isFile() ? route.fulfill({ path: file }) : route.fulfill({ status: 404, body: '' })).catch(() => {})
    })
    await context.route('**/app/info', (route) => route.fulfill({ json: { version: shell.version, platform: handheld ? 'ios' : kind === 'linux' ? 'linux' : 'windows', paired: true, signedOut: false, origin: f.origin, device: 'Phone', pendingLink: null, update: offered(), features: handheld ? [...IOS_APP_FEATURES, ...features] : features, ...(knows && { ui: { running: shell.running, ready: shell.ready, builtin: SCREENS.built } }) } }).catch(() => {}))
  }
  const commitOf = (seq: number) => (seq === SCREENS.new ? NEW : OLD)
  const device = (name: string, platform: string, seq: number | null, current = false) => ({
    id: name, name, created_at: Date.now() - 86_400_000, last_seen_at: Date.now(), current, online: seq !== null, push: true, kind: 'app',
    app: { version: '0.2.70', build: null, platform, ui: seq === null ? null : { commit: commitOf(seq).slice(0, 12), source: 'bundle', seq }, at: Date.now() - 60_000 },
    ...(seq !== null && { loaded: { seq, commit: commitOf(seq), at: Date.now() - 30_000 } }),
  })
  await context.route('**/client/devices', (route) => route.fulfill({ json: { devices: [
    device(kind === 'tablet' ? 'Tablet' : kind === 'phone' ? 'Phone' : 'laptop', handheld ? 'ios' : 'windows', shell.running, true),
    device('desk', 'windows', null), device('studio', 'macos', SCREENS.old), device(kind === 'phone' ? 'Tablet' : 'Phone', 'ios', null),
  ].slice(native ? 0 : 1) } }).catch(() => {}))
  return shell
}
export type Shell = Awaited<ReturnType<typeof openWay>>

/** Which version's screens the page runs: the script it started from. */
export const screensOf = async (way: Way, p: Page) => {
  const src = await p.locator('script[type="module"][src^="/assets/"]').first().getAttribute('src')
  return Number(Object.entries(way.entries).find(([, name]) => name === src)?.[0])
}

export async function openUpdates(p: Page) {
  await p.locator('.user-panel-me').click()
  await p.locator('.profile-dock button').or(p.getByRole('button', { name: 'User settings' })).first().click()
  await p.getByRole('button', { name: 'Updates', exact: true }).first().click()
  await p.locator('.updates-page').waitFor()
}
