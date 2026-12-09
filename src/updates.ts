// Hub updates: seeing that a newer version is published, and installing it.
//
// A hub is a git checkout. Its updates come from the place it was cloned from
// (the checkout's own remote and branch), so a mirror or a fork keeps updating
// from its own source. Every published commit is a release: its title and its
// "- " lines are the change log people read.
//
// Checking asks the remote for one commit id. Only when that differs is the
// new history fetched. Installing takes a backup, builds the new version in a
// folder of its own and starts it once on a copy of the data (update-stage.ts),
// and only then moves the checkout, puts the new build in place, restarts the
// hub and waits for it to answer. If the switch fails, the previous version and
// the databases from the backup are put back and the hub is started again.

import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import { pnpmPath } from '../bin/pnpm.mjs'
import { HttpError } from './auth.ts'
import { initHub, loadConfig, type HubPaths } from './config.ts'
import { updateSources } from './extensions.ts'
import { backstage, CommandError, git, history, run, type Release } from './git.ts'
import { readJson } from './http.ts'
import type { Hub } from './hub.ts'

export type Run = { from: string; to: string; started_at: number; finished_at: number | null; status: 'running' | 'done' | 'failed'; step: string; error: string | null }
export type UpdateMode = 'off' | 'notify' | 'auto'
// current: what runs. target and available: what is newer. blocked: why it cannot be installed.
export type Found = { current: Release; source: string; target: string | null; available: Release[]; blocked: string | null }
export type Checked = { supported: false; reason: string } | ({ supported: true; checked_at: number } & Found)

const stateFile = (paths: HubPaths) => path.join(paths.root, 'update.json')
type Saved = { checked?: Checked; run?: Run }
const load = (paths: HubPaths): Saved => {
  try {
    return JSON.parse(fs.readFileSync(stateFile(paths), 'utf8')) as Saved
  } catch {
    return {}
  }
}
const save = (paths: HubPaths, change: Saved) => {
  const next = { ...load(paths), ...change }
  fs.writeFileSync(`${stateFile(paths)}.tmp`, `${JSON.stringify(next, null, 1)}\n`, { mode: 0o600 })
  fs.renameSync(`${stateFile(paths)}.tmp`, stateFile(paths))
}

// What a hub updates from. The default is the git checkout it runs in (gitCheckout, below);
// an edition that puts hubs in place another way lists its own in src/extensions.ts.
export type UpdateSource = {
  // Whether the hub in this folder was put there this way.
  runs(repo: string): boolean
  // The commit the hub in this folder runs. With it, a hub that starts finds out by itself
  // that the update which restarted it worked, when the updater was ended before it could say.
  commit?(repo: string): Promise<string>
  // What runs now and what is newer, or a sentence saying why this hub does not update itself.
  look(repo: string): Promise<Found | string>
  // Puts found.target in place and restarts the hub on it. If that fails it leaves the hub
  // running what it ran before, and throws.
  // backup: the folder apply() just backed the hub up to (both databases), for a rollback.
  install(paths: HubPaths, repo: string, found: Found & { target: string }, step: (name: string, line: string) => void, backup: string): Promise<void>
  // How often the running hub looks (default: every six hours).
  every?: number
}

// Where this checkout updates from, or why it cannot.
async function upstream(repo: string): Promise<{ remote: string; branch: string } | string> {
  if (!fs.existsSync(path.join(repo, '.git'))) return 'This hub was not installed with git, so it cannot update itself. Update it the way it was installed.'
  const branch = await git(repo, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '')
  if (!branch) return 'This checkout is not on a branch. Check out the branch you installed (usually main) to get updates.'
  const tracked = await git(repo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).catch(() => '')
  if (tracked.includes('/')) return { remote: tracked.slice(0, tracked.indexOf('/')), branch: tracked.slice(tracked.indexOf('/') + 1) }
  const remotes = (await git(repo, ['remote']).catch(() => '')).split('\n').filter(Boolean)
  if (remotes.includes('origin')) return { remote: 'origin', branch }
  return 'This checkout has no remote to update from. It is updated by hand.'
}

const gitCheckout: UpdateSource = {
  runs: () => true,
  commit: (repo) => git(repo, ['rev-parse', 'HEAD']),

  // Asks the remote what is newest. Reads only; nothing in the checkout changes.
  async look(repo) {
    const from = await upstream(repo)
    if (typeof from === 'string') return from
    const [current] = await history(repo, '-1')
    if (!current) return 'This checkout has no commits.'
    const found = { current, source: `${from.remote}/${from.branch}`, target: null, available: [], blocked: null }
    const ancestor = (a: string, b: string) => git(repo, ['merge-base', '--is-ancestor', a, b]).then(() => true, () => false)
    // A checkout with commits of its own is someone's fork: they update it by hand and are not
    // nagged. Known from what was last fetched, so such a hub never contacts its remote at all.
    const own = 'This checkout has commits of its own, so it is updated by hand with git.'
    const tracking = `refs/remotes/${from.remote}/${from.branch}`
    if ((await git(repo, ['rev-parse', '--verify', '--quiet', tracking]).then(() => true, () => false)) && !(await ancestor('HEAD', tracking))) return own
    const listed = await git(repo, ['ls-remote', from.remote, `refs/heads/${from.branch}`], 30_000)
    const target = listed.split(/\s+/)[0] ?? ''
    if (!/^[0-9a-f]{40,64}$/.test(target)) throw new Error(`${from.remote} has no branch ${from.branch}`)
    if (target === current.commit) return found
    if (!(await git(repo, ['cat-file', '-e', `${target}^{commit}`]).then(() => true, () => false))) await git(repo, ['fetch', '--quiet', '--no-tags', from.remote, from.branch], 300_000)
    // The remote is behind this checkout: nothing to install.
    if (await ancestor(target, 'HEAD')) return found
    if (!(await ancestor('HEAD', target))) return own
    const changed = (await git(repo, ['status', '--porcelain', '--untracked-files=no'])).split('\n').filter(Boolean).map((l) => l.trim().replace(/^\S+\s+/, ''))
    const blocked = changed.length ? `Files in this checkout were changed by hand (${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ', …' : ''}). Undo those changes, or update by hand with git.` : null
    return { ...found, target, available: await history(repo, `HEAD..${target}`), blocked }
  },

  // Builds the new version beside the running one and tries it on a copy of the data; only then
  // fast-forwards, puts that build in place and restarts. A failure before the switch changes
  // nothing the hub runs.
  async install(paths, repo, found, step, backup) {
    const { restartHub } = await import('./setup.ts')
    const { rehearse, restoreOnStart, stageRoot } = await import('./update-stage.ts')
    step('download', `Getting ${found.available.length === 1 ? 'the new version' : `${found.available.length} new versions`}`)
    fs.mkdirSync(stageRoot(paths), { recursive: true, mode: 0o700 })
    const stage = path.join(stageRoot(paths), `build-${found.target.slice(0, 12)}`)
    const kept = path.join(stageRoot(paths), 'previous')
    const outputs = ['dist', path.join('web', 'dist')]
    await git(repo, ['worktree', 'remove', '--force', stage]).catch(() => {})
    fs.rmSync(stage, { recursive: true, force: true })
    await git(repo, ['worktree', 'prune']).catch(() => {})
    await git(repo, ['worktree', 'add', '--detach', '--quiet', stage, found.target])
    let switched = false
    try {
      step('build', 'Building the new version beside the running one')
      await build(stage)
      step('check', 'Starting the new version on a copy of the hub\'s data')
      await rehearse(paths, stage, backup)
      step('restart', 'Switching the hub to it')
      // The running hub's build is kept until the new one answers.
      fs.rmSync(kept, { recursive: true, force: true })
      for (const out of outputs) if (fs.existsSync(path.join(repo, out))) fs.cpSync(path.join(repo, out), path.join(kept, out), { recursive: true })
      switched = true
      await git(repo, ['merge', '--ff-only', '--quiet', found.target])
      await install(repo)
      for (const out of outputs) {
        fs.rmSync(path.join(repo, out), { recursive: true, force: true })
        fs.cpSync(path.join(stage, out), path.join(repo, out), { recursive: true })
      }
      await restartHub(paths, repo)
    } catch (error) {
      if (switched) {
        step('rollback', 'Putting the previous version back')
        // Safe: look() refused hand-changed files, so only our own merge is undone.
        await git(repo, ['reset', '--hard', '--quiet', found.current.commit]).catch(() => {})
        await install(repo).catch(() => {})
        for (const out of outputs) {
          if (!fs.existsSync(path.join(kept, out))) continue
          fs.rmSync(path.join(repo, out), { recursive: true, force: true })
          fs.cpSync(path.join(kept, out), path.join(repo, out), { recursive: true })
        }
        // The new version may have changed the databases before it failed.
        restoreOnStart(paths, backup)
        await restartHub(paths, repo).catch((e: Error) => step('rollback', `The previous version did not start either: ${e.message}`))
      }
      throw error
    } finally {
      await git(repo, ['worktree', 'remove', '--force', stage]).catch(() => fs.rmSync(stage, { recursive: true, force: true }))
      fs.rmSync(kept, { recursive: true, force: true })
    }
  },
}

const source = (repo: string): UpdateSource => updateSources.find((s) => s.runs(repo)) ?? gitCheckout

// Looks for a newer version and remembers the answer for the app. Tests, docs, plans and
// ledgers are not listed, and on their own are neither news nor a reason to restart: they
// come with the next change people see.
export async function check(paths: HubPaths, repo: string): Promise<Checked> {
  const found = await source(repo).look(repo)
  const shown = typeof found === 'string' ? [] : found.available.filter((r) => !backstage(r.title))
  const checked: Checked = typeof found === 'string' ? { supported: false, reason: found } : { supported: true, checked_at: Date.now(), ...found, available: shown, target: shown.length ? found.target : null }
  save(paths, { checked })
  return checked
}

// The checkout moved to another commit after its last build (pulled by hand without building),
// so the hub would run old code. A folder without git, or not built at all, is not "stale".
export async function staleBuild(repo: string): Promise<boolean> {
  if (!fs.existsSync(path.join(repo, '.git'))) return false
  const times = ['dist/hub.mjs', 'web/dist/index.html'].map((f) => fs.statSync(path.join(repo, f), { throwIfNoEntry: false })?.mtimeMs)
  if (times.some((t) => t === undefined)) return false
  // When HEAD last moved, from git's own record: a pulled commit can be older than the build.
  const moved = /@\{(\d+)/.exec(await git(repo, ['log', '-g', '-1', '--date=unix', '--format=%gd', 'HEAD']).catch(() => ''))?.[1]
  return Number(moved ?? 0) * 1000 > Math.min(...(times as number[]))
}

// The packages the checkout's lockfile names.
async function install(repo: string) {
  // A service's PATH is often bare: bin/pnpm.mjs finds pnpm the way the first run did.
  const searchPath = pnpmPath(repo)
  if (!searchPath) throw new Error('pnpm is not installed where the hub can find it. Run: npm install -g pnpm')
  await run('pnpm', ['install', '--frozen-lockfile'], repo, 900_000, searchPath)
  return searchPath
}

// Builds the app and the hub bundle (vocorum setup on a fresh clone, and every update).
export async function build(repo: string) {
  const searchPath = await install(repo)
  await run('pnpm', ['build'], repo, 900_000, searchPath)
}

// Installs what check() found. Returns what happened (null: nothing to install); throws only
// before anything was started.
export async function apply(paths: HubPaths, repo: string, { log = () => {} }: { log?: (line: string) => void } = {}): Promise<Run | null> {
  const checked = await check(paths, repo)
  if (!checked.supported) throw new Error(checked.reason)
  if (!checked.target || checked.available.length === 0) return null
  if (checked.blocked) throw new Error(checked.blocked)
  if (running(load(paths).run)) throw new Error('An update is already running.')
  const state: Run = { from: checked.current.commit, to: checked.target, started_at: Date.now(), finished_at: null, status: 'running', step: 'backup', error: null }
  const step = (name: string, line: string) => {
    state.step = name
    save(paths, { run: state })
    log(line)
  }
  const kept = path.join(paths.root, 'backups', `pre-update-${new Date().toISOString().replace(/[-:.]/g, '').slice(0, 18)}`)
  try {
    step('backup', 'Backing up the hub')
    const { backup } = await import('./backup.ts')
    await backup(paths, kept)
    // This one and two earlier ones are enough to go back with; each holds both databases.
    const older = fs.readdirSync(path.dirname(kept)).filter((d) => d.startsWith('pre-update-')).sort().slice(0, -3)
    for (const d of older) fs.rmSync(path.join(path.dirname(kept), d), { recursive: true, force: true })
    await source(repo).install(paths, repo, { ...checked, target: checked.target }, step, kept)
    state.status = 'done'
    // What the app shows next: what was just installed, named by its newest listed change, and nothing waiting.
    save(paths, { checked: { ...checked, current: { ...checked.available[0]!, commit: checked.target }, target: null, available: [] } })
    log(`Updated. A backup from before is in ${kept}`)
  } catch (error) {
    const details = path.join(paths.root, 'update.log')
    fs.appendFileSync(details, `\n${new Date().toISOString()} updating ${state.from.slice(0, 7)} to ${state.to.slice(0, 7)}: ${(error as Error).message}\n${error instanceof CommandError ? error.output : ''}\n`, { mode: 0o600 })
    state.error = `${(error as Error).message.replace(/\.$/, '')}. Details: ${details}`
    state.status = 'failed'
    log(`That did not work: ${state.error}\nThe hub is on the version it had.${fs.existsSync(kept) ? ` The backup from before is in ${kept}` : ''}`)
  }
  state.finished_at = Date.now()
  save(paths, { run: state })
  return state
}

// An update that started less than half an hour ago and has not said how it ended.
const running = (run: Run | undefined) => run?.status === 'running' && Date.now() - run.started_at < 30 * 60_000

export const modeOf = (config: { updates?: string | null } | null): UpdateMode => (config?.updates === 'off' || config?.updates === 'auto' ? config.updates : 'notify')

const HOUR = 3_600_000

// A refused install, with what the hub knows now, so the page shows that instead of what it had.
export class UpdateRefused extends HttpError {
  constructor(message: string, readonly summary: unknown) {
    super(409, message)
  }
}

// Inside the running hub: checks on a timer, tells the owner's devices, and starts an update
// when the owner asks or (in auto mode) when no agent is working.
export class Updates {
  private timer: NodeJS.Timeout | null = null
  private repo = path.resolve(import.meta.dirname, '..')
  private checking: Promise<Checked> | null = null
  private quiet: NodeJS.Timeout | null = null
  private begun = 0

  constructor(private readonly hub: Hub) {}

  private get paths() {
    return this.hub.options.paths
  }

  get mode(): UpdateMode {
    return modeOf(this.hub.options.config)
  }

  start() {
    // A restart from the app's own update can end the updater before it wrote its last line.
    const last = load(this.paths).run
    if (last?.status === 'running' && last.step === 'restart') void source(this.repo).commit?.(this.repo).then((commit) => commit === last.to && save(this.paths, { run: { ...last, status: 'done', finished_at: Date.now() } }), () => {})
    // The admin agent's rules and limits belong to the version that runs: an update brings new ones.
    if (this.hub.options.config.adminGuildId) void import('./admin.ts').then(({ writeWorkspace }) => writeWorkspace(this.paths)).catch(() => {})
    if (this.mode === 'off') return
    // Shortly after start, then every six hours (a git checkout: one small request each).
    // Never keeps the process alive.
    const tick = () => void this.check().catch(() => {})
    this.timer = setTimeout(() => {
      tick()
      this.timer = setInterval(tick, source(this.repo).every ?? 6 * HOUR).unref()
    }, 60_000).unref()
  }

  stop() {
    for (const timer of [this.timer, this.quiet]) if (timer) clearTimeout(timer)
    this.timer = this.quiet = null
  }

  summary() {
    const saved = load(this.paths)
    const run = saved.run?.status === 'running' && !running(saved.run) ? { ...saved.run, status: 'failed' as const, error: 'The update stopped without finishing.' } : (saved.run ?? null)
    // reach: where an update's new screens show. Browsers and phone pages load them from the hub
    // at once; the desktop app draws the UI built into it, unless this hub serves signed UI bundles.
    const apps: 'bundles' | 'next-app-update' = this.hub.uiBundles.latest() ? 'bundles' : 'next-app-update'
    return { mode: this.mode, checked: saved.checked ?? null, run, reach: { pages: true, apps } }
  }

  async check(): Promise<Checked> {
    this.checking ??= (async () => {
      const before = load(this.paths).checked
      try {
        const checked = await check(this.paths, this.repo)
        // Whatever the owner's devices show changes with it: a new version, none any more (it
        // was installed, here or by hand), or another version running.
        const shown = (c: Checked | undefined) => JSON.stringify(c?.supported ? [c.target, c.current?.commit, c.available.length, c.blocked] : [c?.supported ?? null])
        if (shown(checked) !== shown(before)) this.hub.events.send('HUB_UPDATE', this.summary(), { hubOwner: true })
        this.installWhenQuiet()
        return checked
      } finally {
        this.checking = null
      }
    })()
    return this.checking
  }

  // Automatic mode: installs what the last check found as soon as nobody's agent is in the
  // middle of a turn, looking again every five minutes. A version that failed is not tried
  // again by itself: the owner can, by hand.
  private installWhenQuiet() {
    if (this.quiet) clearTimeout(this.quiet)
    this.quiet = null
    const { checked, run } = load(this.paths)
    if (this.mode !== 'auto' || !checked?.supported || !checked.target || checked.blocked) return
    if (run?.status === 'failed' && run.to === checked.target) return
    if (this.hub.sessions.list().every((s) => s.state !== 'busy')) return void this.begin().catch(() => {})
    this.quiet = setTimeout(() => this.installWhenQuiet(), 5 * 60_000).unref()
  }

  // The update runs as its own process: it has to outlive the hub it restarts.
  private async begin() {
    // Not twice: the updater takes a moment to write that it runs.
    if (running(load(this.paths).run) || Date.now() - this.begun < 60_000) return
    this.begun = Date.now()
    const { detach } = await import('./discord/local.ts')
    const { backgroundPid } = await import('./setup.ts')
    // A hub run as a service is restarted by its service manager, so the updater needs a unit of
    // its own to outlive it. A hub run in the background is started again by the updater itself.
    await detach(this.paths, 'update', ['update', '--yes'], { cli: path.join(this.repo, 'bin/vocorum.js'), unit: backgroundPid(this.paths) === null })
  }

  // GET /client/hub/update, POST …/check, POST (install), PUT { mode }. The hub's owner only.
  async handleClient(req: http.IncomingMessage, pathname: string, userId: string): Promise<unknown | undefined> {
    if (!pathname.startsWith('/client/hub/update')) return undefined
    if (!this.hub.access.isHubOwner(userId)) throw new HttpError(403, 'Only the hub owner manages updates')
    const method = req.method ?? 'GET'
    if (pathname === '/client/hub/update' && method === 'GET') return this.summary()
    if (pathname === '/client/hub/update/check' && method === 'POST') {
      await this.check().catch((error: Error) => {
        throw new HttpError(502, `Could not check for updates: ${error.message}`)
      })
      return this.summary()
    }
    if (pathname === '/client/hub/update' && method === 'POST') {
      // What was offered may be gone (installed, or the hub switched by other means since): look
      // again before saying so, and the devices get the new answer.
      let checked = load(this.paths).checked
      if (!checked?.supported || !checked.target) checked = await this.check().catch(() => checked)
      if (!checked?.supported || !checked.target) throw new UpdateRefused('There is no update to install: this hub already runs the newest version', this.summary())
      if (checked.blocked) throw new HttpError(409, checked.blocked)
      await this.begin()
      return { started: true }
    }
    if (pathname === '/client/hub/update' && method === 'PUT') {
      const mode = (await readJson(req))['mode']
      if (mode !== 'off' && mode !== 'notify' && mode !== 'auto') throw new HttpError(400, 'mode is off, notify or auto')
      // config.json may have been changed by the CLI since start: only this key is written.
      initHub(this.paths, { updates: mode === 'notify' ? null : mode })
      this.hub.options.config.updates = loadConfig(this.paths)?.updates ?? null
      this.stop()
      this.start()
      this.installWhenQuiet()
      return this.summary()
    }
    throw new HttpError(404, 'Not found')
  }
}
