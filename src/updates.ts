// Hub updates: seeing that a newer version is published, and installing it.
//
// A hub is a git checkout. Its updates come from the place it was cloned from
// (the checkout's own remote and branch), so a mirror or a fork keeps updating
// from its own source. Every published commit is a release, and git.ts reads from
// it the change log people see.
//
// Checking asks the remote for one commit id. Only when that differs is the
// new history fetched. Installing takes a backup, builds the new version in a
// folder of its own and starts it once on a copy of the data (update-stage.ts),
// and only then moves the checkout, puts the new build in place, restarts the
// hub and waits for it to answer. If the switch fails, the previous version is
// put back and started on the data as it is, so nothing anyone sent is lost.
// Only if it does not start on that are the databases put back, from the copy
// made as the hub stopped for the switch.

import crypto from 'node:crypto'
import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import { pnpmPath } from '../bin/pnpm.mjs'
import { mendNative } from './native-parts.ts'
import { HttpError } from './auth.ts'
import { lockFile, updating } from './background-jobs.ts'
import { initHub, loadConfig, type HubPaths } from './config.ts'
import { diskFull, freeMb, FULL, LEAST_MB } from './disk-room.ts'
import { updateSources } from './extensions.ts'
import { takePage } from './friend-pages.ts'
import { stillRuns, thisProcess } from './folder-owner.ts'
import { wants } from './not-wanted.ts'
import { backstage, fetchFor, git, history, run, type Release, listed } from './git.ts'
import { readJson } from './http.ts'
import type { Hub } from './hub.ts'
import { PutOff } from './put-off.ts'
import { forgetCompressed } from './static.ts'
import { copyWhole, keptIn, OUTPUTS, putInPlace, switchBegins, switchEnded, undoCut, undone } from './update-cut.ts'
import { failureOutput, UpdateFailed, updateSaid, whyFailed } from './update-failure.ts'
import { handOver, SIGNED_BRANCH, signedFiles, signedVersion, trust } from './update-trust.ts'
import { flushTree, writeWhole } from './whole-file.ts'

// pid and beat_at: the updater process and its last heartbeat, so a run whose updater died reads as ended.
export type Run = { from: string; to: string; started_at: number; finished_at: number | null; status: 'running' | 'done' | 'failed'; step: string; error: string | null; pid?: number; beat_at?: number }
export type UpdateMode = 'off' | 'notify' | 'auto'
// current: what runs. target and available: what is newer. blocked: why it cannot be installed, for the person who reads
// it; blockedBy: the files or commands behind that, for the terminal.
// signed: when the publisher last signed a version this hub can read; absent where nothing was signed.
export type Found = { current: Release; source: string; target: string | null; available: Release[]; blocked: string | null; blockedBy?: string; signed?: string }
export type Checked = { supported: false; reason: string } | ({ supported: true; checked_at: number } & Found)

const stateFile = (paths: HubPaths) => path.join(paths.root, 'update.json')
// ready: the version that was put off at the last moment (PutOff), until an update begins again: what was built and tried for
// it still stands.
type Saved = { checked?: Checked; run?: Run; ready?: string }
const load = (paths: HubPaths): Saved => {
  try {
    const saved = JSON.parse(fs.readFileSync(stateFile(paths), 'utf8')) as Saved, again = looks.get(paths.root)
    if (saved.checked?.supported && saved.checked.checked_at === again?.written) saved.checked.checked_at = again.at
    return saved
  } catch {
    return {}
  }
}
// A look that finds what the last one found has only its own time to tell, which this process keeps by itself: the file
// says the time `written` until it is an hour old. A source can look once a minute, and a write holds the hub's one
// thread until it is on the disk: beside a program that writes much, that was a second and more.
const looks = new Map<string, { written: number; at: number }>()
const foundIn = (checked: Checked) => JSON.stringify({ ...checked, checked_at: 0 })
function noteLook(paths: HubPaths, checked: Checked) {
  const before = load(paths).checked
  if (checked.supported && before?.supported && foundIn(checked) === foundIn(before)) {
    const again = looks.get(paths.root), written = again?.at === before.checked_at ? again.written : before.checked_at
    if (checked.checked_at - written < HOUR) return void looks.set(paths.root, { written, at: checked.checked_at })
  }
  save(paths, { checked })
}
const save = (paths: HubPaths, change: Saved) => {
  const next = { ...load(paths), ...change }
  writeWhole(stateFile(paths), `${JSON.stringify(next, null, 1)}\n`)
}

// What is left of an offer where `commit`, one of the versions in it, runs: only what is newer still.
function left(checked: Checked | undefined, commit: string): Checked | undefined {
  if (!checked?.supported || !checked.target) return checked
  const at = checked.target === commit ? 0 : checked.available.findIndex((r) => r.commit === commit)
  if (at < 0) return checked
  const available = checked.available.slice(0, at)
  return { ...checked, current: { ...checked.available[at]!, commit }, target: available.length ? checked.target : null, available }
}

// The record as it is for a hub that runs `commit` since `at`: the update that put it there has worked, and it offers nothing
// it runs. The updater still says otherwise, at each sign of life, while it watches the hub it has started.
function onto(saved: Saved, commit: string | null, at: number): Saved {
  if (!commit) return saved
  const { run } = saved, checked = left(saved.checked, commit)
  // One that failed is over too once its version runs, however it was put there.
  const worked = run?.to === commit && (run.status === 'failed' || (run.status === 'running' && (run.step === 'restart' || run.step === 'app')))
  if (!worked && checked === saved.checked) return saved
  return { ...saved, ...(checked && { checked }), ...(worked && { run: { ...run, status: 'done', error: null, finished_at: at } }) }
}

// What a hub updates from. The default is the git checkout it runs in (gitCheckout, below);
// an edition that puts hubs in place another way lists its own in src/extensions.ts.
export type UpdateSource = {
  // Whether the hub in this folder was put there this way.
  runs(repo: string): boolean
  // The commit the hub in this folder runs. With it, a hub that starts knows by itself that the
  // update which restarted it worked, and offers that version no more.
  commit?(repo: string): Promise<string>
  // When the version in this folder was put there (wall time, ms), by whatever means, going back
  // included. An install by itself keeps its distance from it (AUTO_APART).
  installedAt?(repo: string): Promise<number | null>
  // Whether what is newer holds a change marked as urgent: that install keeps no distance and waits for no hand.
  urgent?(repo: string, target: string): Promise<boolean>
  // What runs now and what is newer, or a sentence saying why this hub does not update itself.
  look(repo: string): Promise<Found | string>
  // Puts found.target in place and restarts the hub on it. If that fails it leaves the hub
  // running what it ran before, and throws.
  // backup: the folder apply() just backed the hub up to (both databases). It is from before the
  // install, so it lacks what the hub took in since: good for a trial start, never to go back to.
  // ready: the last update was one to this version, and was put off (PutOff) once all of it was ready.
  install(paths: HubPaths, repo: string, found: Found & { target: string }, step: (name: string, line: string) => void, backup: string, ready: boolean): Promise<void>
  // How often the running hub looks (default: every six hours).
  every?: number
  // A sentence saying why an install by itself should wait a little (the version installed a
  // moment ago is still being watched, say), or null. The owner's own Update does not ask.
  // app: for a version in which only the app is new.
  holdOff?(repo: string, app?: boolean): Promise<string | null>
  // The folder in which `target` stands ready, when its hub is the very program that runs from `repo`
  // and only the app is new; else null. It goes in with no restart (Updates.serveApp), and so with
  // nothing to keep apart, no agent to wait for and nothing to try on a copy of the data.
  appOf?(repo: string, target: string): Promise<string | null>
  // The data folder of the hub this version was installed for. On other data it starts only as a
  // rehearsal (rehearsal.ts): it would find what is newer, and install it on that hub.
  dataOf?(repo: string): string | null
  // Its install backs the databases up itself before it changes anything, and goes back to that.
  // The whole-hub backup, which copies gigabytes of files, is then not repeated at each of many
  // installs a day: apply() takes one only when the last is older than WHOLE_BACKUP_EVERY.
  ownBackup?: true
}

// Between two whole-hub backups of a source that backs the databases up at every install.
const WHOLE_BACKUP_EVERY = 6 * 3_600_000
// How long a restart back to the previous version waits for uploads to the one being given up.
const ROLLBACK_CALL_MS = 10_000
const PRE_UPDATE = /^pre-update-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})$/
// The pre-update backups in `dir`. whole: the ones to rely on, oldest first, and when each was
// made (from its name). unfinished: what an interrupted backup left, under its working name or
// (from a version that wrote under the final name) without what makes a backup whole. A name dated
// after now says nothing about how old that backup is: it is in neither list, so it is not reused,
// takes no place among the ones kept, and is not removed.
function preUpdateBackups(dir: string, isWhole: (dir: string) => boolean, partial: string): { whole: Array<{ dir: string; at: number }>; unfinished: string[] } {
  const whole: Array<{ dir: string; at: number }> = []
  const unfinished: string[] = []
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []) {
    const cut = name.endsWith(partial)
    const m = PRE_UPDATE.exec(cut ? name.slice(0, -partial.length) : name)
    if (!m) continue
    const at = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!, +m[7]!)
    if (cut || !isWhole(path.join(dir, name))) unfinished.push(path.join(dir, name))
    else if (at <= Date.now()) whole.push({ dir: path.join(dir, name), at })
  }
  return { whole, unfinished }
}

// Where this checkout updates from, or why it cannot.
async function upstream(repo: string): Promise<{ remote: string; branch: string } | string> {
  if (!fs.existsSync(path.join(repo, '.git'))) return 'This hub was not installed with git, so it cannot update itself. Update it the way it was installed.'
  const branch = await git(repo, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '')
  if (!branch) return 'This hub is held at one version, so it gets no updates. Ask your agent to let it follow the newest one again.'
  const tracked = await git(repo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).catch(() => '')
  if (tracked.includes('/')) return { remote: tracked.slice(0, tracked.indexOf('/')), branch: tracked.slice(tracked.indexOf('/') + 1) }
  const remotes = (await git(repo, ['remote']).catch(() => '')).split('\n').filter(Boolean)
  if (remotes.includes('origin')) return { remote: 'origin', branch }
  return 'This hub does not know where its updates come from. Update it the way it was installed.'
}

// What this checkout last held that was published: noted at every look, and at every install. The
// remote's own branch does not tell for long: it can be written over, and a version can be
// fetched by its commit alone.
const INSTALLED = 'refs/vocorum/installed'
// A note only: one that cannot be written (a lock file left by a power cut) neither stops a look nor undoes an install.
const noteInstalled = (repo: string, commit: string) => git(repo, ['update-ref', INSTALLED, commit]).catch((error: Error) => void console.error('[updates] the installed version was not noted:', error.message))

// What the hub's process is made of: two checkouts alike in it, both built, differ in the app alone.
const PROGRAM = ['dist/hub.mjs', 'dist/query-compiler.wasm', 'dist/schema.sql', 'bin', 'src/agent-programs', 'src/talk-programs', 'src/pass-door', 'src/road', 'src/room', 'src/secret-patterns.ts', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']
const programIn = (repo: string) => {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(path.join(repo, PROGRAM[0]!))).digest('hex')
  } catch {
    return null
  }
}
function sameProgram(a: string, b: string) {
  const files = (repo: string) => PROGRAM.flatMap((name) => {
    const stat = fs.statSync(path.join(repo, name), { throwIfNoEntry: false })
    if (!stat) return []
    return stat.isDirectory() ? (fs.readdirSync(path.join(repo, name), { recursive: true }) as string[]).map((file) => path.join(name, file)).filter((file) => fs.statSync(path.join(repo, file)).isFile()) : [name]
  }).sort()
  const [one, two] = [files(a), files(b)]
  return one.includes(PROGRAM[0]!) && one.join('\n') === two.join('\n') && one.every((file) => fs.readFileSync(path.join(a, file)).equals(fs.readFileSync(path.join(b, file))))
}

// What there is to install: the newest version the publisher signed. Of anything else not a word is shown.
async function publishedVersion(repo: string, from: { remote: string; branch: string }): Promise<{ commit: string; signed?: string } | { blocked: string }> {
  const heads = [`refs/heads/${from.branch}`, ...(trust.keys ? [`refs/heads/${SIGNED_BRANCH}`] : [])]
  const listed = new Map((await git(repo, ['ls-remote', from.remote, ...heads], 30_000)).split('\n').map((line) => line.split(/\s+/)).map(([commit = '', ref = '']) => [ref, commit]))
  const tip = listed.get(heads[0]!) ?? ''
  if (!/^[0-9a-f]{40,64}$/.test(tip)) throw new Error(`${from.remote} has no branch ${from.branch}`)
  if (!trust.keys) return { commit: tip }
  const signed = await signedVersion(repo, from.remote, listed.get(heads[1]!), trust.keys)
  if (signed === 'wrong') return { blocked: 'The newest version is not signed by Vocorum, so it is not installed. The hub looks again by itself.' }
  if (signed !== 'missing') return { commit: signed.commit, signed: signed.at }
  return trust.required ? { blocked: 'The newest version is not signed, so it is not installed. The hub looks again by itself.' } : { commit: tip }
}

async function fetchVersion(repo: string, from: { remote: string; branch: string }, commit: string) {
  const here = () => git(repo, ['cat-file', '-e', `${commit}^{commit}`]).then(() => true, () => false)
  if (!(await here())) await fetchFor(here, repo, [from.remote, from.branch], 300_000)
  // Signed or named, and no longer in the branch: asked for by its id.
  if (!(await here())) await fetchFor(here, repo, [from.remote, commit], 300_000)
}

const madeAt = async (repo: string, commit: string) => Number(await git(repo, ['log', '-1', '--format=%ct', commit]))

async function stillAt(repo: string, commit: string) {
  if ((await git(repo, ['rev-parse', 'HEAD'])) !== commit) throw new UpdateFailed('changed', 'The checkout was moved while the new version was being built, so it is left as it is.')
  const changed = await changedByHand(repo)
  if (changed) throw new UpdateFailed('changed', `Changed by hand: ${changed}`)
}

// The checkout from one version to the next, also to one whose history was written anew. Git moves nothing when a file
// it would write was changed or put there by hand.
// The install scripts know an updater that follows such a history by the words "function moveTo" in this file.
export async function moveTo(repo: string, from: string, to: string) {
  await stillAt(repo, from)
  if (await git(repo, ['merge-base', '--is-ancestor', from, to]).then(() => true, () => false)) await git(repo, ['merge', '--ff-only', '--quiet', to])
  else await git(repo, ['reset', '--keep', '--quiet', to])
}

const CHANGED = 'Somebody changed Vocorum’s own files on the hub’s computer, so nothing is installed. Ask your agent to update it: it keeps those changes.'
const byHand = (files: string | null) => (files ? { blocked: CHANGED, blockedBy: `Changed: ${files}` } : { blocked: null })
/** The files somebody changed in this checkout, the first of them named. */
async function changedByHand(repo: string): Promise<string | null> {
  const changed = (await git(repo, ['status', '--porcelain', '--untracked-files=no'])).split('\n').filter(Boolean).map((l) => l.trim().replace(/^\S+\s+/, ''))
  return changed.length ? `${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ', …' : ''}` : null
}

const gitCheckout: UpdateSource = {
  runs: () => true,
  commit: (repo) => git(repo, ['rev-parse', 'HEAD']),
  installedAt: headMoved,
  // Once its app has been put in the checkout (newApp).
  appOf: async (repo, target) => ((await git(repo, ['rev-parse', 'HEAD'])) === target ? repo : null),

  // Asks the remote what is newest. Reads only; nothing in the checkout changes.
  async look(repo) {
    const from = await upstream(repo)
    if (typeof from === 'string') return from
    const [current] = await history(repo, '-1')
    if (!current) return 'This hub’s own files are not whole, so it cannot update itself. Ask your agent to look at it.'
    const found: Found = { current, source: `${from.remote}/${from.branch}`, target: null, available: [], blocked: null }
    const ancestor = (a: string, b: string) => git(repo, ['merge-base', '--is-ancestor', a, b]).then(() => true, () => false)
    // A checkout with commits of its own is someone's fork: they update it by hand and are not
    // nagged. Known from what was last fetched or installed, so such a hub never contacts its remote at all.
    const own = 'This hub runs a copy of Vocorum with changes of its own, so it does not update itself. Ask your agent to update it: it keeps the changes.'
    const tracking = `refs/remotes/${from.remote}/${from.branch}`
    const has = (ref: string) => git(repo, ['rev-parse', '--verify', '--quiet', ref]).then(() => true, () => false)
    const inBranch = await ancestor('HEAD', tracking)
    if (inBranch) await noteInstalled(repo, current.commit)
    const published = inBranch || (await ancestor('HEAD', INSTALLED))
    if (!published && (await has(tracking))) return own
    const newest = await publishedVersion(repo, from)
    if ('blocked' in newest) return { ...found, blocked: newest.blocked }
    const target = newest.commit
    if (newest.signed) found.signed = newest.signed
    if (target === current.commit) return found
    await fetchVersion(repo, from, target)
    // The remote is behind this checkout: nothing to install.
    if (await ancestor(target, 'HEAD')) return found
    // The remote's branch was written over. Followed when the publisher signed what stands there now, and never back
    // in time: an old signature, of the history before, stays valid for ever. Else asked again at every look.
    const continues = await ancestor('HEAD', target)
    const ours = await madeAt(repo, 'HEAD')
    const anew = !continues && published && newest.signed !== undefined && (await madeAt(repo, target)) > ours
    if (!continues && !anew) return published ? { ...found, blocked: 'What is published now does not continue from the version this hub runs, so nothing is installed. The hub looks again by itself.' } : own
    if (!published) await noteInstalled(repo, current.commit)
    return { ...found, target, available: await history(repo, `HEAD..${target}`, ...(anew ? [`--max-age=${ours + 1}`] : [])), ...byHand(await changedByHand(repo)) }
  },

  // Builds the new version beside the running one and tries it on a copy of the data; only then
  // fast-forwards, puts that build in place and restarts. A failure before the switch changes
  // nothing the hub runs. A failure of the switch brings the previous version back on the data as
  // it is: nearly every migration only adds tables and columns, so the previous version runs on
  // it, and nothing anyone sent is lost, whether during the build or to the version that failed.
  // A version in which only the app is new goes in while the hub runs on.
  // The databases are put back only when the previous version says it cannot run on them (a data
  // shape it does not know) and the new one never opened its port (switch-fence.ts), so took
  // nothing in; never for a start that only failed or took too long, which says nothing about the data.
  // One that is put off keeps its build, which a small computer takes minutes for: the next time only the switch is left.
  async install(paths, repo, found, step, backup, ready) {
    const { lastCall, restartHub } = await import('./setup.ts')
    const { endSwitch } = await import('./switch-fence.ts')
    const { rehearse, stageRoot, copyOnStart, copyNotWanted, restoreOnStart, restoreNotWanted, startRefused, forgetRefusal, pairOf, setAside, dropEarlierCopies, startAllowance } = await import('./update-stage.ts')
    const stage = path.join(stageRoot(paths), `build-${found.target.slice(0, 12)}`)
    const built = ready && fs.existsSync(stage)
    if (built) step('check', 'The new version was put off: it is built and tried already')
    else step('download', `Getting ${found.available.length === 1 ? 'the new version' : `${found.available.length} new versions`}`)
    fs.mkdirSync(stageRoot(paths), { recursive: true, mode: 0o700 })
    const kept = keptIn(paths)
    // The databases as the hub leaves them when it stops for the switch: the start of the new
    // version copies them here before it opens them (update-stage.ts beforeStart).
    const stopped = path.join(paths.root, 'backups', `pre-switch-${new Date().toISOString().replace(/[-:.]/g, '').slice(0, 18)}`)
    const id = crypto.randomUUID()
    if (!built) {
      await git(repo, ['worktree', 'remove', '--force', stage]).catch(() => {})
      // Others are left from an update that was put off or ended before it could clear up.
      for (const name of fs.readdirSync(stageRoot(paths)).filter((name) => name.startsWith('build-'))) {
        const left = path.join(stageRoot(paths), name)
        if (left === stage) fs.rmSync(left, { recursive: true, force: true })
        else clear(left)
      }
      await git(repo, ['worktree', 'prune']).catch(() => {})
      await git(repo, ['worktree', 'add', '--detach', '--quiet', stage, found.target])
    }
    let switched = false, putOff = false
    try {
      if (!built) {
        step('build', 'Building the new version beside the running one')
        await build(stage)
        if (found.signed) await newPage(paths, repo, found.target)
        if (sameProgram(repo, stage) && (await newApp(paths, repo, stage, found, step))) return void (await noteInstalled(repo, found.target))
        step('check', 'Starting the new version on a copy of the hub\'s data')
        const signatures = path.join(stageRoot(paths), 'signed')
        try {
          await rehearse(paths, stage, backup, undefined, found.signed ? await handOver(repo, signatures, found.target) : {})
        } finally {
          fs.rmSync(signatures, { recursive: true, force: true })
        }
      }
      const config = loadConfig(paths)
      // A call that goes on, or a hand that is back on the app.
      putOff = !!config && !!(await lastCall(paths, config, undefined, true))?.calls
      if (putOff) throw new PutOff()
      step('restart', 'Switching the hub to it')
      // The running hub's build is kept until the new one answers.
      fs.rmSync(kept, { recursive: true, force: true })
      for (const out of OUTPUTS) if (fs.existsSync(path.join(repo, out))) await copyWhole(path.join(repo, out), path.join(kept, out))
      for (const out of OUTPUTS) await copyWhole(path.join(stage, out), path.join(repo, `${out}.next`))
      // Before a failure can undo anything: what somebody did in the checkout meanwhile is theirs.
      await stillAt(repo, found.current.commit)
      switched = true
      switchBegins(paths, { repo, from: found.current.commit, to: found.target, outs: OUTPUTS, previous: true })
      await moveTo(repo, found.current.commit, found.target)
      await install(repo)
      // The last call before the new build is put in place, not after: the running hub reads its
      // web files from there, and would hand out the new app against its old self for as long as
      // the call takes. The restart below then goes at once. A call that began since the look above gets its
      // time as well, within the half hour an update may take. A hand does not, nor one that comes in the minute the
      // uploads get here: the checkout has moved, and a hand in so short a time is rare.
      const calls = performance.now()
      for (let last; config && (last = await lastCall(paths, config, undefined, true))?.calls && !last.hand && performance.now() - calls < 15 * 60_000;);
      for (const out of OUTPUTS) await putInPlace(path.join(repo, out))
      // Checkout and packages were written by others and are perhaps not on the disk yet: on Linux this brings all of it there.
      await flushTree(path.join(repo, 'dist'))
      // From here on the new version stands whole, and starts by itself.
      switchEnded(paths)
      endSwitch(paths)
      copyOnStart(paths, stopped, id)
      await restartHub(paths, repo, startAllowance(paths), 0)
      await noteInstalled(repo, found.target)
    } catch (error) {
      let back = true
      if (switched) {
        step('rollback', 'Putting the previous version back')
        switchBegins(paths, { repo, from: found.current.commit, to: found.target, outs: OUTPUTS, previous: true })
        copyNotWanted(paths)
        // Safe: look() refused hand-changed files, so only our own merge is undone.
        await git(repo, ['reset', '--hard', '--quiet', found.current.commit]).catch(() => {})
        await install(repo).catch(() => {})
        for (const out of OUTPUTS) {
          if (!fs.existsSync(path.join(kept, out))) continue
          await copyWhole(path.join(kept, out), path.join(repo, `${out}.next`))
          await putInPlace(path.join(repo, out))
        }
        switchEnded(paths)
        // A minute, not the usual half: the previous version may first have to say it refuses the data.
        forgetRefusal(paths)
        // Going back: uploads to the version being given up get ten seconds, not the whole minute.
        const failed = await restartHub(paths, repo, 60, ROLLBACK_CALL_MS).then(() => null, (e: Error) => e)
        const refusal = failed && startRefused(paths)
        back = !failed
        const shape = refusal ? ` (data shape ${refusal.shape}; it knows up to ${refusal.knows})` : ''
        const what = `${paths.root}: the previous version does not start on it, and a fixed new version will. Update again once one is published: vocorum update --yes. Or put back ${stopped} by hand, carrying over what came in after it.`
        if (failed && !refusal) step('rollback', `The previous version did not start: ${failed.message} The databases are left as they are, with everything the new version took in: they are put back only when the previous version says it cannot run on them.`)
        // The databases come back only from a copy made with the hub stopped, right before the new
        // version opened them: it has everything the hub took in until then. The backup from before
        // the build does not, and is never put back by itself.
        else if (refusal && !pairOf(paths, stopped)) step('rollback', `The previous version does not run on the data in the shape the new one left it${shape}, and there is no copy from the moment of the switch to put back. Nothing is lost: the databases are in ${what}`)
        else if (refusal) {
          const notPut = await restoreOnStart(paths, stopped, id).then(() => null, (e: Error) => e)
          if (notPut) step('rollback', `The previous version does not run on the data in the shape the new one left it${shape}, and the databases are not put back: ${notPut.message}. Nothing is lost: the hub does not run until a version that knows this data is started, and all of it is in ${what}`)
          else {
            step('rollback', `The previous version does not run on the data in the shape the new one left it${shape}, and the new one never opened its port, so took nothing in: putting the databases back as they were when the hub stopped for the switch`)
            const earlier = setAside(paths)
            const again = await restartHub(paths, repo, startAllowance(paths, 4), 0).then(() => null, (e: Error) => e)
            restoreNotWanted(paths)
            const aside = setAside(paths).find((time) => !earlier.includes(time))
            step('rollback', aside ? `The databases are those of ${stopped}. What the version that failed left is kept in ${paths.root} as *.failed-${aside}` : 'The databases were not put back: they are as the version that failed left them')
            back = !again
            if (again) step('rollback', `The previous version did not start either: ${again.message}`)
          }
        }
      }
      throw back ? error : new UpdateFailed('stuck', error as Error)
    } finally {
      copyNotWanted(paths)
      restoreNotWanted(paths)
      endSwitch(paths)
      if (pairOf(paths, stopped)) dropEarlierCopies(paths, stopped)
      if (!putOff) await git(repo, ['worktree', 'remove', '--force', stage]).catch(() => clear(stage))
      clear(kept)
      // One of its files may still be open (Windows): it goes with the next version.
      for (const out of OUTPUTS) for (const left of ['next', 'old']) clear(path.join(repo, `${out}.${left}`))
    }
  },
}

export const source = (repo: string): UpdateSource => updateSources.find((s) => s.runs(repo)) ?? gitCheckout

// Looks for a newer version and remembers the answer for the app. Tests, docs, plans and
// ledgers are not listed, and on their own are neither news nor a reason to restart: they
// come with the next change people see.
export async function check(paths: HubPaths, repo: string): Promise<Checked> {
  const from = source(repo)
  // The version before this one may have installed it, and it noted nothing in the checkout.
  const { run } = load(paths)
  if (from === gitCheckout && run && run.status !== 'failed' && (await git(repo, ['rev-parse', 'HEAD']).catch(() => '')) === run.to) await noteInstalled(repo, run.to)
  const found = await from.look(repo)
  const shown = typeof found === 'string' ? [] : listed(found.available)
  const checked: Checked = typeof found === 'string' ? { supported: false, reason: found } : { supported: true, checked_at: Date.now(), ...found, available: shown, target: shown.length ? found.target : null }
  noteLook(paths, checked)
  return checked
}

const SILENT = 30 * 86_400_000
// The publisher signs the newest version anew every week, also when nothing is new. So a long silence says
// something: a line in the health check, and nothing is refused for it (this computer's clock may be wrong).
export function publisherSilent(paths: HubPaths, now = Date.now()): boolean {
  const checked = load(paths).checked
  return !!trust.keys && checked?.supported === true && !!checked.signed && now - Date.parse(checked.signed) > SILENT
}

export const lastRun = (paths: HubPaths): Run | null => load(paths).run ?? null

/** When the version that runs was made (ms), as far as it is known. */
export function versionDate(paths: HubPaths): number {
  const { checked } = load(paths)
  return (checked?.supported && Date.parse(checked.current.date)) || 0
}

/** Why the version that waits did not go in when it was tried. */
export function failedUpdate(paths: HubPaths): string | null {
  const { checked, run } = load(paths)
  return run?.status === 'failed' && checked?.supported && checked.target === run.to ? run.error : null
}

// The commit an agent merges into a checkout with changes of its own: the one the publisher signed. null: it
// has that already. `checked` false: this source has no keys, or nothing is signed yet, and it is the branch's.
export async function toMerge(repo: string): Promise<{ commit: string; checked: boolean } | null> {
  const from = await upstream(repo)
  if (typeof from === 'string') throw new Error(from)
  const target = await publishedVersion(repo, from)
  if ('blocked' in target) throw new Error(target.blocked)
  await fetchVersion(repo, from, target.commit)
  if (await git(repo, ['merge-base', '--is-ancestor', target.commit, 'HEAD']).then(() => true, () => false)) return null
  return { commit: target.commit, checked: target.signed !== undefined }
}

// The checkout moved to another commit after its last build (pulled by hand without building),
// so the hub would run old code. A folder without git, or not built at all, is not "stale".
export async function staleBuild(repo: string): Promise<boolean> {
  if (!fs.existsSync(path.join(repo, '.git'))) return false
  const times = ['dist/hub.mjs', 'web/dist/index.html'].map((f) => fs.statSync(path.join(repo, f), { throwIfNoEntry: false })?.mtimeMs)
  if (times.some((t) => t === undefined)) return false
  // A pulled commit can be older than the build.
  return ((await headMoved(repo)) ?? 0) > Math.min(...(times as number[]))
}

// When a checkout's HEAD last moved (wall time, ms), from git's own record.
async function headMoved(repo: string): Promise<number | null> {
  const moved = /@\{(\d+)/.exec(await git(repo, ['log', '-g', '-1', '--date=unix', '--format=%gd', 'HEAD']).catch(() => ''))?.[1]
  return moved ? Number(moved) * 1000 : null
}

// A node_modules that is a link out of the checkout (to another checkout's) would be rewritten by
// the install: refused, with what to do.
function ownPackages(repo: string) {
  const top = fs.realpathSync(repo)
  const places = ['node_modules', ...['vendor', 'packages'].flatMap((group) => {
    const dir = path.join(repo, group)
    return fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => path.join(group, name, 'node_modules')) : []
  })]
  for (const place of places) {
    const full = path.join(repo, place)
    if (!fs.lstatSync(full, { throwIfNoEntry: false })?.isSymbolicLink()) continue
    const target = fs.realpathSync.native(full)
    if (target !== top && !target.startsWith(top + path.sep)) {
      throw new UpdateFailed('changed', `${place} in ${repo} is a link to another folder (${target}), so installing here would change that one. Remove the link and run again: it installs its own.`)
    }
  }
}

// The screens of the apps for the version that comes (friend-pages.ts): offered once it runs. The update never waits for them
// longer than it takes to say that they are not there, or a few minutes, and never fails for them.
async function newPage(paths: HubPaths, repo: string, target: string) {
  if (!trust.keys || process.env['VOCORUM_UI_BUNDLES'] || loadConfig(paths)?.uiBundles) return
  try {
    const from = await upstream(repo)
    if (typeof from === 'string') return
    const taken = await takePage(paths.appPages, await signedFiles(repo, from.remote), trust.keys, { commit: target, hubApi: null })
    if ('left' in taken && taken.wrong) throw new Error(taken.left)
  } catch (error) {
    console.error(`The apps keep the screens they have for now: ${(error as Error).message}`)
  }
}

// Puts the app of `stage` in the checkout and has the running hub hand it out from now on. False, with the
// checkout as it was: no hub runs, or one started before the last build, and it takes a restart.
async function newApp(paths: HubPaths, repo: string, stage: string, found: Found & { target: string }, step: (name: string, line: string) => void): Promise<boolean> {
  const { serveApp } = await import('./setup.ts')
  const app = path.join(repo, 'web/dist')
  const [next, old] = [`${app}.next`, `${app}.old`]
  fs.rmSync(old, { recursive: true, force: true })
  await copyWhole(path.join(stage, 'web/dist'), next)
  step('app', 'Putting the new app in place')
  switchBegins(paths, { repo, from: found.current.commit, to: found.target, outs: [path.join('web', 'dist')], previous: false })
  await moveTo(repo, found.current.commit, found.target).catch((error) => {
    // Somebody changed a file of it meanwhile, and nothing is undone for that.
    switchEnded(paths)
    throw error
  })
  let served = false
  try {
    fs.renameSync(app, old)
    fs.renameSync(next, app)
    served = await serveApp(paths, found.target)
  } catch {}
  if (served) {
    switchEnded(paths)
    // Built now, for whoever asks whether the checkout moved after its build (staleBuild).
    for (const file of ['dist/hub.mjs', 'web/dist/index.html']) fs.utimesSync(path.join(repo, file), new Date(), new Date())
    // One of its files may still be open (Windows): it goes with the next version, and this one stays.
    try { fs.rmSync(old, { recursive: true, force: true }) } catch {}
    return true
  }
  if (fs.existsSync(old)) {
    fs.rmSync(app, { recursive: true, force: true })
    fs.renameSync(old, app)
  }
  fs.rmSync(next, { recursive: true, force: true })
  await git(repo, ['reset', '--hard', '--quiet', found.current.commit])
  switchEnded(paths)
  return false
}

// The packages the checkout's lockfile names.
// Windows removes nothing that a program still has open, as a virus scanner does with new files. What stays is cleared by the
// next update; the one that is in place has not failed for it.
const clear = (dir: string) => {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch (error) {
    console.error(`Could not remove ${dir} yet: ${(error as Error).message}`)
  }
}

export async function install(repo: string) {
  ownPackages(repo)
  // A service's PATH is often bare: bin/pnpm.mjs finds pnpm the way the first run did.
  const searchPath = pnpmPath(repo)
  if (!searchPath) throw new UpdateFailed('pnpm', 'pnpm is not installed where the hub can find it. Run: npm install -g pnpm')
  await run('pnpm', ['install', '--frozen-lockfile'], repo, 900_000, searchPath)
  await mendNative(repo)
  return searchPath
}

// Builds the app and the hub bundle (vocorum setup on a fresh clone, and every update).
export async function build(repo: string) {
  const searchPath = await install(repo)
  await run('pnpm', ['build'], repo, 900_000, searchPath)
}

// One commit, named in full by whoever sits at the hub's own computer, with no signature asked for: the way
// out when signatures themselves are what is broken. So nothing of update-trust.ts is asked here.
async function named(repo: string, commit: string): Promise<Found & { target: string }> {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('Name the version by its full commit id (40 characters).')
  const from = await upstream(repo)
  if (typeof from === 'string') throw new Error(from)
  await fetchVersion(repo, from, commit)
  const [current] = await history(repo, '-1')
  if (!current) throw new Error('This checkout has no commits.')
  if (commit === current.commit) throw new Error('This hub runs that version already.')
  if (!(await git(repo, ['merge-base', '--is-ancestor', 'HEAD', commit]).then(() => true, () => false))) throw new Error('That version does not continue from the one this hub runs, so it cannot be put in this way.')
  return { current, source: `${from.remote}/${from.branch}`, target: commit, available: await history(repo, `HEAD..${commit}`), ...byHand(await changedByHand(repo)) }
}

// Installs what check() found, or the version named in `unsigned`. Returns what happened (null: nothing to install); throws only
// before anything was started.
/** The look an update begins with. When it fails, whoever pressed Update is told why, not a minute later that it did not start. */
export const lookToInstall = (paths: HubPaths, repo: string) => check(paths, repo).catch((error) => {
  const { checked, run } = load(paths), now = Date.now()
  if (checked?.supported && checked.target && !running(run)) save(paths, { run: { from: checked.current.commit, to: checked.target, started_at: now, finished_at: now, status: 'failed', step: 'look', error: updateSaid(whyFailed(error, 'look')) } })
  throw error
})

export async function apply(paths: HubPaths, repo: string, { log = () => {}, unsigned }: { log?: (line: string) => void; unsigned?: string } = {}): Promise<Run | null> {
  if (unsigned !== undefined && source(repo) !== gitCheckout) throw new Error('This hub is not updated with git.')
  if (source(repo) === gitCheckout) {
    const cut = await undoCut(paths, repo, install)
    if (cut) log(undone(cut))
    if (cut?.missing) throw new Error(cut.missing)
  }
  const checked: Checked = unsigned === undefined ? await lookToInstall(paths, repo) : { supported: true, checked_at: Date.now(), ...(await named(repo, unsigned)) }
  if (!checked.supported) throw new Error(checked.reason)
  if (checked.blocked) throw new Error(checked.blocked)
  if (!checked.target || (unsigned === undefined && checked.available.length === 0)) return null
  if (running(load(paths).run)) throw new Error('An update is already running.')
  const release = lock(paths)
  try {
    return await applyLocked(paths, repo, { ...checked, target: checked.target }, log)
  } finally {
    release()
  }
}

async function applyLocked(paths: HubPaths, repo: string, checked: Extract<Checked, { supported: true }> & { target: string }, log: (line: string) => void): Promise<Run> {
  const state: Run = { from: checked.current.commit, to: checked.target, started_at: Date.now(), finished_at: null, status: 'running', step: 'backup', error: null, pid: process.pid, beat_at: Date.now() }
  const { run: before, ready } = load(paths), again = ready === state.to
  let told: Promise<void> | null = null
  const step = (name: string, line: string) => {
    state.step = name
    state.beat_at = Date.now()
    save(paths, { run: state, ready: undefined })
    log(line)
    told ??= import('./update-apart.ts').then(({ tellHub }) => tellHub(paths))
  }
  // A sign of life that cannot be written is a missed one: it must not end the update, nor what runs under it.
  const beat = setInterval(() => {
    state.beat_at = Date.now()
    try { save(paths, { run: state }) } catch (error) { log(`Could not note that the update is running: ${(error as Error).message}`) }
  }, BEAT_EVERY).unref()
  const backups = path.join(paths.root, 'backups')
  const { backup, readManifest, PARTIAL } = await import('./backup.ts')
  // Only one updater runs at a time (the lock), so an unfinished backup here is nobody's work in progress.
  const earlier = preUpdateBackups(backups, (dir) => readManifest(dir) !== null, PARTIAL)
  for (const dir of earlier.unfinished) fs.rmSync(dir, { recursive: true, force: true })
  // The backup of one that was put off less than an hour ago still is from just before.
  const { ownBackup } = source(repo), last = ownBackup || again ? earlier.whole.at(-1) : null
  const recent = last && Date.now() - last.at < (ownBackup ? WHOLE_BACKUP_EVERY : HOUR) ? last.dir : null
  const kept = recent ?? path.join(backups, `pre-update-${new Date().toISOString().replace(/[-:.]/g, '').slice(0, 18)}`)
  try {
    if (!recent) {
      step('backup', 'Backing up the hub')
      // The hub hears of it first: this process answers nothing while it copies a database.
      await told
      await backup(paths, kept)
      // This one and two earlier ones are enough to go back with; each holds both databases.
      for (const dir of [...earlier.whole.map((b) => b.dir), kept].slice(0, -3)) fs.rmSync(dir, { recursive: true, force: true })
    }
    await source(repo).install(paths, repo, { ...checked, target: checked.target }, step, kept, again)
    // A hub Kimaki set up by an earlier version starts with today's defaults from now on.
    const kimaki = await (await import('./kimaki-setup.ts')).kimakiDefaults(paths).catch(() => null)
    if (kimaki?.changed) log('The hub Kimaki on this computer now starts with coordinator mode off (restarted).')
    state.status = 'done'
    // What the app shows next: what was just installed, named by its newest listed change, and nothing waiting but what
    // the hub has found meanwhile.
    const found = left(load(paths).checked, checked.target)
    save(paths, { checked: found?.supported && found.current.commit === checked.target ? found : left(checked, checked.target) })
    log(`Updated. ${recent ? 'The last whole backup is' : 'A backup from before is'} in ${kept}`)
  } catch (error) {
    if (error instanceof PutOff) {
      clearInterval(beat)
      save(paths, { run: before, ready: state.to })
      log('Put off: somebody is in a call or uses the app. The update goes in by itself when that is over.')
      return { ...state, status: 'failed', error: error.message, finished_at: Date.now() }
    }
    const details = path.join(paths.root, 'update.log')
    // git and pnpm say only that they failed when the disk is full, and then the log takes nothing either.
    try {
      fs.appendFileSync(details, `\n${new Date().toISOString()} updating ${state.from.slice(0, 7)} to ${state.to.slice(0, 7)}: ${failureOutput(error)}\n`, { mode: 0o600 })
    } catch (error) {
      log(`Could not write ${details}: ${(error as Error).message}`)
    }
    state.error = diskFull(error) || freeMb(paths.root) < LEAST_MB ? FULL : updateSaid(whyFailed(error, state.step))
    state.status = 'failed'
    log(`That did not work: ${state.error}\n${(error as Error).message}\nDetails: ${details}\nThe hub is on the version it had.${fs.existsSync(kept) ? ` The backup from before is in ${kept}` : ''}`)
  }
  clearInterval(beat)
  state.finished_at = Date.now()
  save(paths, { run: state })
  return state
}

// One updater at a time, whatever its record says: a run read as failed (its beat late) can still be
// working, and a second updater would remove its half-written backup and race it to the restart.
// The lock names its updater (its pid alone, from a version before this one); one whose updater is gone
// is taken over, also when its pid now belongs to another program, as after a power cut.
export { updating }
function lock(paths: HubPaths): () => void {
  const file = lockFile(paths)
  for (let attempt = 0; ; attempt++) {
    try {
      fs.writeFileSync(file, JSON.stringify(thisProcess()), { flag: 'wx', mode: 0o600 })
      return () => fs.rmSync(file, { force: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt > 0) throw error
      if (updating(paths)) throw new Error('An update is already running.')
      fs.rmSync(file, { force: true })
    }
  }
}

// An update that started less than half an hour ago and has not said how it ended.
// An updater that crashed leaves its run saying running: its process is gone, or it stopped beating.
// A record from before pids and beats keeps the half hour bound alone.
// The backup cannot beat: each snapshot (VACUUM INTO) holds the updater's only thread for as long as
// it takes, a minute or more on slow storage. There a live updater alone says it runs.
const BEAT_EVERY = 15_000
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}
const running = (run: Run | undefined) => run?.status === 'running' && Date.now() - run.started_at < 30 * 60_000 &&
  (run.pid === undefined || alive(run.pid)) && (run.beat_at === undefined || run.step === 'backup' || Date.now() - run.beat_at < 4 * BEAT_EVERY)

export const modeOf = (config: { updates?: string | null } | null): UpdateMode => (config?.updates === 'off' || config?.updates === 'auto' ? config.updates : 'notify')

// Automatic mode waits for a moment when nobody's agent is in the middle of a turn, unless the owner
// chose not to wait (config updatesWhileBusy). The wait is for bots that drop what they send while
// the hub restarts; ones that send again lose nothing, and a hub whose agents never rest would
// otherwise never update by itself. A hand on the app is waited for either way (waitsForHand): in the seconds a
// restart takes, the next touch meets an app that does not answer, and a minute without one comes soon.
export const installsNow = (config: { updatesWhileBusy?: true | null } | null, sessions: readonly { state: string }[]) => config?.updatesWhileBusy === true || sessions.every((s) => s.state !== 'busy')

const HOUR = 3_600_000

// Automatic installs are this far apart. Each one restarts the hub, and what is pressed in those
// seconds waits or is lost: a source that offers many versions a day had every one of them
// installed the moment it was ready. The next install takes everything that is new by then at once.
// The owner can choose another distance (config updatesApart, in hours).
export const AUTO_APART = 3 * HOUR

// Until when an install by itself leaves the version that runs in place (wall time, ms), or null: no longer.
export async function keptUntil(from: Pick<UpdateSource, 'installedAt' | 'urgent'>, repo: string, target: string, apart = AUTO_APART): Promise<number | null> {
  const at = (await from.installedAt?.(repo).catch(() => null)) ?? null
  // A time ahead of the clock (it was set back) says nothing.
  if (at === null || at > Date.now() || at + apart <= Date.now()) return null
  return (await from.urgent?.(repo, target).catch(() => false)) ? null : at + apart
}

// How long automatic mode waits before it asks again, in milliseconds; 0: install now. The distance
// to the last install and agents at work are looked at again after five minutes at most; what the
// hub updates from may ask for a moment more (holdOff), and is asked again in a minute.
export async function waitsFor(config: { updatesWhileBusy?: true | null } | null, sessions: readonly { state: string }[], from: Pick<UpdateSource, 'holdOff'>, repo: string, kept: number | null = null): Promise<number> {
  if (kept !== null && kept > Date.now()) return Math.min(kept - Date.now(), 5 * 60_000)
  if (!installsNow(config, sessions)) return 5 * 60_000
  return (await from.holdOff?.(repo).catch(() => null)) ? 60_000 : 0
}

// An install by itself that restarts the hub waits until nobody has touched the app for PAUSE, and PATIENCE at most. A voice
// message that is recorded as that ends may finish and has its pause, for FINISH at most.
const PAUSE = 60_000
const PATIENCE = 20 * 60_000
const FINISH = 5 * 60_000
const HAND_LOOK = 5000

// How long it still waits for that when nothing else holds it up, in milliseconds; 0: install now. untouched, recorded: what
// ClientEvents.untouched says of both. waited: since a hand alone holds it up.
export async function waitsForHand(from: Pick<UpdateSource, 'urgent'>, repo: string, target: string, untouched: number, recorded: number, waited: number): Promise<number> {
  const [still, most] = waited < PATIENCE ? [untouched, PATIENCE] : [Math.max(untouched, recorded), PATIENCE + FINISH]
  if (still >= PAUSE || waited >= most || (await from.urgent?.(repo, target).catch(() => false))) return 0
  return Math.min(Math.max(PAUSE - still, HAND_LOOK), most - waited)
}

// A refused install, with what the hub knows now, so the page shows that instead of what it had.
export class UpdateRefused extends HttpError {
  constructor(message: string, readonly summary: unknown) {
    super(409, message)
  }
}

// How long a hub that starts waits to know which version it is.
const SETTLES = 2000
// How often a hub looks whether what holds an install up is over (held).
const HELD_EVERY = 1000

// Inside the running hub: checks on a timer, tells the owner's devices, and starts an update
// when the owner asks or by itself in auto mode (installsNow says when).
export class Updates {
  private timer: NodeJS.Timeout | null = null
  // The folder of the version that runs. A version that changes the app alone moves it (serveApp).
  private repo = path.resolve(import.meta.dirname, '..')
  // What this process was started from: a checkout can be built again under a hub that runs on.
  private readonly program = programIn(this.repo)
  private checking: Promise<Checked> | null = null
  private quiet: NodeJS.Timeout | null = null
  // When the owner pressed Update now (wall time, ms), until that update has ended: it goes in as soon as nothing holds it
  // up, in any mode, also when a call began while it was tried and put it off. And what held it up at the last look.
  private pressed: number | null = null
  private waits: 'call' | 'update' | null = null
  // When this hub last started an updater: begun as a wall stamp, to know the run it wrote (stored
  // stamps are wall time); begunTick on the monotonic clock, for the waits.
  private begun = 0
  private begunTick = -Infinity
  private following: NodeJS.Timeout | null = null
  // The earliest an install by itself may start, for the page (keptUntil at the last look).
  private kept: number | null = null
  // Since when nothing but a hand on the app holds an install by itself up (performance.now()). A call begins it anew, for its
  // end is a hand; a newer version does not: on a day with many, none would ever go in.
  private handSince: number | null = null
  // What this hub runs, and since when (wall time, ms).
  private commit: string | null = null
  private since = 0

  constructor(private readonly hub: Hub) {}

  private get paths() {
    return this.hub.options.paths
  }

  private saved() {
    return onto(load(this.paths), this.commit, this.since)
  }

  // Before anybody can ask (hub.ts start): a restart from the app's own update can end the updater before it wrote
  // its last line, and whoever comes back to this hub is never offered what it runs.
  async settle() {
    this.since = Date.now()
    const known = Promise.resolve(source(this.repo).commit?.(this.repo)).catch(() => null).then((commit) => {
      this.commit = commit ?? null
      const saved = load(this.paths), now = onto(saved, this.commit, this.since)
      // A full disk keeps no hub from starting: it knows meanwhile (saved).
      try { if (now !== saved) save(this.paths, now) } catch (error) { console.error('[updates]', error) }
    })
    // Nor does a disk that takes its time.
    await Promise.race([known, new Promise((resolve) => setTimeout(resolve, SETTLES).unref())])
  }

  /** The commit this hub runs, once it is known. */
  runs() {
    return this.commit
  }

  // An update is installing now: the hub stopping is its restart (events.ts close).
  installing() {
    return running(this.saved().run)
  }

  // What the page is told. A computer that slept in the middle of it wakes with a beat that is late, and an updater that
  // goes on.
  private goesOn(run: Run) {
    return running(run) || updating(this.paths)
  }

  get mode(): UpdateMode {
    return modeOf(this.hub.options.config)
  }

  start() {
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

  // Ends with the hub (a changed mode restarts only the checks above, not this).
  close() {
    this.stop()
    if (this.following) clearTimeout(this.following)
    this.following = null
  }

  // For the apps of this hub's devices (friend-releases.ts): whether it asks the publisher at all, and what he signed.
  readonly publisher = {
    asks: () => this.mode !== 'off' && trust.keys !== null && source(this.repo) === gitCheckout,
    keys: () => trust.keys,
    files: async () => {
      const from = await upstream(this.repo)
      return typeof from === 'string' ? null : signedFiles(this.repo, from.remote)
    },
  }

  summary() {
    const saved = this.saved()
    const run = saved.run?.status === 'running' && !this.goesOn(saved.run) ? { ...saved.run, status: 'failed' as const, error: updateSaid('stopped') } : (saved.run ?? null)
    // reach: where an update's new screens show. Browsers and phone pages load them from the hub
    // at once; the desktop app draws the UI built into it, unless this hub serves signed UI bundles.
    // screens: whether the bundle with this version's screens is there, on its way, or not to come.
    const ui = this.hub.uiBundles.identity()
    const apps: 'bundles' | 'next-app-update' = ui ? 'bundles' : 'next-app-update'
    return { mode: this.mode, whileBusy: this.hub.options.config.updatesWhileBusy === true, kept_until: this.next(saved) && this.kept !== null && this.kept > Date.now() ? this.kept : null, waits: this.pressed === null ? null : this.waits, checked: saved.checked ?? null, run, agent: this.hub.agentUpdate.summary(), reach: { pages: true, apps, ...(ui && { ui }), screens: this.hub.uiBundles.screens() } }
  }

  async check(): Promise<Checked> {
    this.checking ??= (async () => {
      const before = this.saved().checked
      try {
        const checked = await check(this.paths, this.repo)
        // Whatever the owner's devices show changes with it: a new version, none any more (it
        // was installed, here or by hand), or another version running.
        const shown = (c: Checked | undefined) => JSON.stringify(c?.supported ? [c.target, c.current?.commit, c.available.length, c.blocked] : [c?.supported ?? null])
        const kept = this.kept
        await this.readKept(checked)
        if (shown(checked) !== shown(before) || this.kept !== kept) this.hub.events.send('HUB_UPDATE', this.summary(), { hubOwner: true })
        this.installWhenQuiet()
        if (checked.supported && checked.signed) void this.hub.friendPages?.look(this.commit).then((came) => came && this.hub.uiBundles.look())
        return checked
      } finally {
        this.checking = null
      }
    })()
    return this.checking
  }

  private async onlyApp(target: string) {
    return Boolean(await source(this.repo).appOf?.(this.repo, target).catch(() => null))
  }

  private async readKept(checked: Checked | undefined) {
    const hours = this.hub.options.config.updatesApart
    this.kept = checked?.supported && checked.target && !(await this.onlyApp(checked.target)) ? await keptUntil(source(this.repo), this.repo, checked.target, hours == null ? AUTO_APART : hours * HOUR) : null
  }

  // POST /admin/app { version }, from what installs a version in which only the app is new: this hub
  // serves that app from now on, and its open pages hear of it (web fresh.ts). Nothing restarts.
  async serveApp(version: unknown) {
    const folder = typeof version === 'string' ? ((await source(this.repo).appOf?.(this.repo, version)) ?? null) : null
    if (!folder || programIn(folder) !== this.program) throw new HttpError(409, 'That version is not ready, or its hub is another program: it is installed with a restart')
    this.repo = folder
    this.commit = version as string
    this.since = Date.now()
    this.pressed = null
    this.hub.api.webDir = path.join(folder, 'web/dist')
    forgetCompressed()
    this.hub.telemetry.readApp()
    this.hub.uiBundles.serves()
    this.hub.events.send('APP_BUILD', {})
    void this.check().catch(() => {})
    return { ok: true }
  }

  // What the hub installs next by itself, if anything. A version that failed is not tried again by
  // itself: the owner can, by hand.
  private next({ checked, run }: ReturnType<typeof load>) {
    if (!checked?.supported || !checked.target || checked.blocked) return null
    if (this.mode !== 'auto' && this.pressed === null) return null
    // One that could not even be looked at says nothing about the version: the next look that works tries it.
    const since = run?.step === 'look' && checked.checked_at > run.started_at
    return run?.status === 'failed' && run.to === checked.target && !since && !(this.pressed !== null && run.started_at < this.pressed) ? null : checked
  }

  // Automatic mode: installs what the last check found as soon as it may (waitsFor: three hours after
  // the last install, when nobody's agent is in the middle of a turn, and when its source no longer
  // asks to hold off), in a pause of whoever uses the app (waitsForHand).
  private installWhenQuiet() {
    if (this.quiet) clearTimeout(this.quiet)
    this.quiet = null
    const checked = this.next(this.saved())
    if (checked) return void this.installSoon(checked).catch(() => {})
    this.handSince = null
    // Nothing is left of what he pressed for (taken back, or blocked meanwhile): his press does not lie in wait for another day's.
    if (this.pressed === null || this.installing()) return
    this.pressed = this.waits = null
    this.hub.events.send('HUB_UPDATE', this.summary(), { hubOwner: true })
  }

  private async installSoon(checked: Checked & { supported: true }) {
    await this.readKept(checked)
    const from = source(this.repo), onlyApp = await this.onlyApp(checked.target!)
    if (this.pressed === null) {
      const ms = onlyApp ? ((await from.holdOff?.(this.repo, true).catch(() => null)) ? 60_000 : 0) : await waitsFor(this.hub.options.config, this.hub.sessions.list(), from, this.repo, this.kept)
      if (ms) return this.again(ms)
    }
    if (this.held(onlyApp)) {
      this.handSince = null
      return this.again(HELD_EVERY, onlyApp)
    }
    const ms = this.pressed === null && !onlyApp ? await this.handHolds(checked.target!) : 0
    if (ms) return this.again(ms)
    // Looking takes a moment: he may have switched it off meanwhile.
    if (this.next(this.saved())) await this.begin()
  }

  // How long an install by itself still waits for a hand on the app (waitsForHand).
  private async handHolds(target: string) {
    const { events } = this.hub, now = performance.now()
    const ms = await waitsForHand(source(this.repo), this.repo, target, events.untouched(), events.untouched('recorded'), now - (this.handSince ?? now))
    if (ms) this.handSince ??= now
    return ms
  }

  // Asked right before the hub goes down (Hub.lastCall), some time after the install was decided: whether somebody has the app
  // in hand again. One that this hub began by itself is put off then, and goes in at the next pause within the same time.
  async handCame() {
    const { run } = this.saved()
    return run !== undefined && this.pressed === null && this.begunTick > -Infinity && (await this.handHolds(run.to)) > 0
  }

  // Looks again in so long, or as soon as what holds it up (`held`: for a version in which only the app is new) is over.
  private again(ms: number, held?: boolean) {
    if (this.quiet) clearTimeout(this.quiet)
    this.quiet = setTimeout(() => (held !== undefined && this.held(held) ? this.again(ms, held) : this.installWhenQuiet()), ms).unref()
  }

  // A restart cuts a call, a voice room and a talk. And only one updater works at a time: the one that put this version in
  // place may still watch it.
  private held(onlyApp: boolean) {
    const waits = this.installing() ? null : !onlyApp && this.hub.voice.holding() ? 'call' : updating(this.paths) ? 'update' : null
    if (waits !== this.waits) {
      this.waits = waits
      if (this.pressed !== null) this.hub.events.send('HUB_UPDATE', this.summary(), { hubOwner: true })
    }
    return waits !== null
  }

  // The update runs as its own process: it has to outlive the hub it restarts.
  private async begin() {
    // Not twice: the updater takes a moment to write that it runs.
    const { run } = this.saved()
    // One that somebody else began, from the command line: a press during it is over with it.
    if (run && running(run)) return void (this.following ?? this.follow(run.started_at))
    if (performance.now() - this.begunTick < 60_000) return
    this.begun = Date.now()
    this.begunTick = performance.now()
    const { startUpdater } = await import('./update-apart.ts')
    await startUpdater(this.paths, this.repo).catch((error) => {
      this.ended()
      // Refused, and said why (a hub on a copy of the data): that is the answer.
      if (error instanceof HttpError) throw error
      console.error('[updates] the updater did not start:', failureOutput(error))
      throw new HttpError(500, `The update did not start. ${updateSaid(whyFailed(error, 'start'))}`)
    })
    this.follow(this.begun)
  }

  /** POST /admin/update, from an updater that begins: this hub may not have started it. */
  hears() {
    const { run } = this.saved()
    if (run && running(run) && !this.following) this.follow(run.started_at)
  }

  // The update this hub started is over, or never began: his press is used up, and the next one starts another.
  private ended() {
    this.begunTick = -Infinity
    this.pressed = null
  }

  // The owner's devices hear a run as the updater writes it: when it starts (an automatic run has no
  // page that asked for it, and a desktop app waits only while it knows the hub updates) and how it
  // ended while this hub still lives (a failed run leaves it running). After a restart the devices
  // reconnect and read the outcome from the new hub.
  private follow(since: number) {
    if (this.following) clearTimeout(this.following)
    let told: Run['status'] | null = null
    const began = performance.now()
    const tick = () => {
      this.following = null
      const { run } = this.saved()
      const ours = run && run.started_at >= since - 1000 ? run : null
      // A run whose updater died is told as summary() reads it: failed.
      const status = ours && (ours.status !== 'running' || this.goesOn(ours) ? ours.status : 'failed')
      if (status && status !== told) {
        told = status
        this.hub.events.send('HUB_UPDATE', this.summary(), { hubOwner: true })
      }
      // The updater writes its run within moments; one that never does is let go. One that ended with nothing
      // done (PutOff) took its run back: this hub looks again.
      if (!status && told) {
        this.begunTick = -Infinity
        return this.installWhenQuiet()
      }
      if (status ? status !== 'running' : performance.now() - began > 60_000) return this.ended()
      this.following = setTimeout(tick, told ? 1000 : 250).unref()
    }
    tick()
  }

  choose(mode?: UpdateMode, whileBusy?: boolean) {
    // config.json may have been changed by the CLI since start: only these keys are written.
    initHub(this.paths, { ...(mode !== undefined && { updates: mode === 'notify' ? null : mode }), ...(whileBusy !== undefined && { updatesWhileBusy: whileBusy || null }) })
    if (mode !== undefined) wants(this.paths, 'updates', mode === 'auto')
    const saved = loadConfig(this.paths)
    this.hub.options.config.updates = saved?.updates ?? null
    this.hub.options.config.updatesWhileBusy = saved?.updatesWhileBusy ?? null
    this.stop()
    this.start()
    this.installWhenQuiet()
  }

  // GET /client/hub/update, POST …/check, POST (install), PUT { mode }. The hub's owner only.
  async handleClient(req: http.IncomingMessage, pathname: string, userId: string): Promise<unknown | undefined> {
    if (!pathname.startsWith('/client/hub/update')) return undefined
    if (!this.hub.access.isHubOwner(userId)) throw new HttpError(403, 'Only the hub owner manages updates')
    const method = req.method ?? 'GET'
    if (pathname === '/client/hub/update' && method === 'GET') return this.summary()
    if (pathname === '/client/hub/update/check' && method === 'POST') {
      await this.check().catch((error: Error) => {
        console.error('[updates] looking for a new version:', failureOutput(error))
        throw new HttpError(502, 'The place updates come from did not answer. See that the hub’s computer is online.')
      })
      return this.summary()
    }
    if (pathname === '/client/hub/update' && method === 'POST') {
      // What was offered may be gone (installed, or the hub switched by other means since): look
      // again before saying so, and the devices get the new answer.
      let checked = this.saved().checked
      if (!checked?.supported || !checked.target) checked = await this.check().catch(() => checked)
      if (!checked?.supported || !checked.target) throw new UpdateRefused('There is no update to install: this hub already runs the newest version', this.summary())
      if (checked.blocked) throw new HttpError(409, checked.blocked)
      this.pressed = Date.now()
      if (this.held(await this.onlyApp(checked.target))) this.installWhenQuiet()
      else await this.begin()
      if (this.waits === 'call') throw new UpdateRefused(new PutOff().message, this.summary())
      return { started: true }
    }
    if (pathname === '/client/hub/update/agent' && method === 'POST') {
      await this.hub.agentUpdate.now()
      return this.summary()
    }
    if (pathname === '/client/hub/update' && method === 'PUT') {
      // mode, whileBusy (automatic installs do not wait for agents), or both.
      const body = await readJson(req)
      const mode = body['mode']
      const whileBusy = body['whileBusy']
      if (mode !== undefined && mode !== 'off' && mode !== 'notify' && mode !== 'auto') throw new HttpError(400, 'mode is off, notify or auto')
      if (whileBusy !== undefined && typeof whileBusy !== 'boolean') throw new HttpError(400, 'whileBusy is true or false')
      if (mode === undefined && whileBusy === undefined) throw new HttpError(400, 'mode is off, notify or auto')
      this.choose(mode, whileBusy)
      return this.summary()
    }
    throw new HttpError(404, 'Not found')
  }
}
