// A computer that stops while an update is put in place, as one whose battery is empty: the checkout stood at the new version
// with the program of the one before, or with none, and as it stood at the newest no look found anything to install. So the
// updater notes the switch before it begins. A hub that starts, or the next update, finds the note with its updater gone and
// puts the version before back whole; the new one is offered again.

import fs from 'node:fs'
import path from 'node:path'
import { updating } from './background-jobs.ts'
import type { HubPaths } from './config.ts'
import { stillRuns, thisProcess } from './folder-owner.ts'
import { git } from './git.ts'
import { flushTree, move, removeWhole, writeWhole } from './whole-file.ts'

/** What a version runs from, in its checkout. */
export const OUTPUTS = ['dist', path.join('web', 'dist')]
/** Those of the version before, until the new one answers. */
export const keptIn = (paths: HubPaths) => path.join(paths.root, 'updates', 'previous')
const noteOf = (paths: HubPaths) => path.join(paths.root, 'updates', 'switching.json')

/** `outs`: what it moves of OUTPUTS. `previous`: those of the version before were put in keptIn for this switch. */
type Note = { repo: string; from: string; to: string; outs: string[]; previous: boolean }
export const switchBegins = (paths: HubPaths, note: Note) => writeWhole(noteOf(paths), JSON.stringify({ ...note, repo: fs.realpathSync(note.repo) }))
export const switchEnded = (paths: HubPaths) => removeWhole(noteOf(paths))

/** On the disk before this returns. */
export async function copyWhole(from: string, to: string) {
  fs.rmSync(to, { recursive: true, force: true })
  fs.cpSync(from, to, { recursive: true })
  await flushTree(to)
}
/** `<out>.next` becomes `out`. The program goes file by file, each over the one before: without its first file (hub.mjs) nothing
 *  would start that could undo a cut. The app is all or none, and what stood there is `<out>.old`. */
export async function putInPlace(out: string) {
  if (fs.existsSync(path.join(out, 'hub.mjs'))) {
    const files = fs.readdirSync(`${out}.next`)
    for (const file of files) await move(path.join(`${out}.next`, file), path.join(out, file))
    for (const file of fs.readdirSync(out)) if (!files.includes(file)) fs.rmSync(path.join(out, file), { recursive: true, force: true })
    fs.rmSync(`${out}.next`, { recursive: true, force: true })
  } else {
    fs.rmSync(`${out}.old`, { recursive: true, force: true })
    if (fs.existsSync(out)) await move(out, `${out}.old`)
    await move(`${out}.next`, out)
  }
  // It was copied before the checkout moved, and one older than that is taken for a build of another version (staleBuild).
  for (const file of ['hub.mjs', 'index.html']) if (fs.existsSync(path.join(out, file))) fs.utimesSync(path.join(out, file), new Date(), new Date())
}

/** What stood in the checkout before a cut-off switch was undone: whoever changed a file of it meanwhile finds that here. */
const BEFORE = 'refs/vocorum/before-undo'

/** `again`: whoever runs this was started from a program that is gone now, and has to start again. `stood`: where what
 *  stood in the checkout is kept. `missing`: why its packages are not back; the note stays, and the next start tries again. */
export async function undoCut(paths: HubPaths, repo: string, install: (repo: string) => Promise<unknown>): Promise<null | { again: boolean; stood: string | null; missing: string | null }> {
  if (!fs.existsSync(noteOf(paths)) || updating(paths)) return null
  const note = JSON.parse(fs.readFileSync(noteOf(paths), 'utf8')) as Note
  if (note.repo !== fs.realpathSync(repo)) return null
  const program = () => { try { return fs.readFileSync(path.join(repo, 'dist/hub.mjs')) } catch { return Buffer.alloc(0) } }
  const ran = program(), release = await alone(paths)
  try {
    if (fs.existsSync(noteOf(paths))) return await undo(paths, repo, note, () => !ran.equals(program()), install)
    // Another one did it meanwhile.
    return ran.equals(program()) ? null : { again: true, stood: null, missing: null }
  } finally {
    release()
  }
}

/** A hub that its service starts and an update asked for by hand find the same note at one moment. */
async function alone(paths: HubPaths): Promise<() => void> {
  const file = path.join(paths.root, 'updates', 'undoing')
  for (;;) {
    try {
      fs.writeFileSync(file, JSON.stringify(thisProcess()), { flag: 'wx', mode: 0o600 })
      return () => fs.rmSync(file, { force: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const since = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()
    const held = () => { try { return stillRuns(JSON.parse(fs.readFileSync(file, 'utf8'))) } catch { return Date.now() - since < 5000 } }
    if (!held()) fs.rmSync(file, { force: true })
    else await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

async function undo(paths: HubPaths, repo: string, note: Note, changed: () => boolean, install: (repo: string) => Promise<unknown>) {
  // Git was stopped too, and holds nothing any more.
  fs.rmSync(path.resolve(repo, await git(repo, ['rev-parse', '--git-path', 'index.lock'])), { force: true })
  // Git's own list of the files may be empty now, or not know those of the new version that it had written already: it is
  // made anew, so that they go. One that still cannot be read is none.
  await git(repo, ['read-tree', note.to]).catch(async () => fs.rmSync(path.resolve(repo, await git(repo, ['rev-parse', '--git-path', 'index'])), { force: true }))
  // Only now: a list that cannot be read hides what somebody changed, and a file of his by the name of a new one was in none.
  await git(repo, ['update-index', '-q', '--refresh']).catch(() => {})
  const stood = await keep(repo, note).catch(() => null)
  await git(repo, ['reset', '--hard', '--quiet', note.from])
  // The program before the packages: those may have to come over a network that is not there yet.
  for (const out of note.outs) {
    const at = path.join(repo, out), kept = path.join(keptIn(paths), out)
    if (note.previous && fs.existsSync(kept)) {
      await copyWhole(kept, `${at}.next`)
      await putInPlace(at)
    } else if (!note.previous && fs.existsSync(`${at}.old`)) {
      fs.rmSync(at, { recursive: true, force: true })
      await move(`${at}.old`, at)
    }
  }
  const again = changed()
  try {
    await install(repo)
  } catch (error) {
    return { again, stood, missing: (error as Error).message }
  }
  await flushTree(path.join(repo, 'dist'))
  switchEnded(paths)
  // What cannot go yet (Windows, a file still open) is in nobody's way.
  for (const left of [...(note.previous ? [keptIn(paths)] : []), ...note.outs.flatMap((out) => ['next', 'old'].map((name) => path.join(repo, `${out}.${name}`)))]) try { fs.rmSync(left, { recursive: true, force: true }) } catch {}
  return { again, stood, missing: null }
}

async function keep(repo: string, { from, to }: Note): Promise<string | null> {
  const head = await git(repo, ['rev-parse', 'HEAD'])
  const stood = await git(repo, ['stash', 'create']) || (head === from || head === to ? '' : head)
  if (!stood) return null
  await git(repo, ['update-ref', BEFORE, stood])
  return BEFORE
}

export const undone = ({ stood, missing }: { stood: string | null; missing: string | null }) =>
  `An update was cut off, so the version before it is put back${stood ? `. What stood in the checkout is kept as ${stood}` : ''}${missing ? `. Its packages are not back yet, and the next start tries again: ${missing}` : ''}`
