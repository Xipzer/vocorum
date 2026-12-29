// Project folders are in no backup. Where each was cloned from is: noted as a backup is made, beside Kimaki's own list of them, by the
// chat it belongs to, so that it holds wherever the folder is to be on another computer. Setup and health then has a line for each
// that is missing, with one press that clones it again. Nobody's sign-in goes along: what is private needs one on this computer.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { Check } from './doctor.ts'
import { withOwnGit } from './git.ts'
import { HttpError } from './auth.ts'
import { kimakiDbMade } from './kimaki-db.ts'
import { openSqlite } from './sqlite.ts'
import { flushTree, move, writeWhole } from './whole-file.ts'

type Root = { root: string }
type Project = { id: string; dir: string }
const data = (paths: Root) => path.join(paths.root, 'kimaki-data')
const noted = (paths: Root) => path.join(data(paths), 'project-origins.json')
const CLONE_MS = 30 * 60_000

/** An address to clone from, without what signs somebody in; null for a folder, or what makes git run a program (ext::). */
export function cleanOrigin(url: string): string | null {
  const at = url.trim()
  if (/^(https|ssh):\/\//i.test(at)) {
    try {
      const { protocol, username, host, pathname } = new URL(at)
      return /^[\w[]/.test(host) ? `${protocol}//${protocol === 'ssh:' && username ? `${username}@` : ''}${host}${pathname}` : null
    } catch {
      return null
    }
  }
  // git@github.com:sam/rose-beds.git; one letter before the colon is a drive of Windows.
  return /^(?:[\w.-]+@)?\w[\w.-]+:(?![:/\\-])[^\s:]+$/.test(at) && !at.startsWith('-') ? at : null
}
/** The same without a key of one's own, for what is public; null where it is that already. */
export function overHttps(origin: string): string | null {
  const ssh = /^ssh:\/\/(?:[^@/]*@)?([^:/]+)(?::\d+)?\/(.+)$/.exec(origin) ?? /^(?!https:)(?:[\w.-]+@)?([\w.-]+):(.+)$/.exec(origin)
  return ssh && `https://${ssh[1]}/${ssh[2]!.replace(/^\/+/, '')}`
}
export const hostOf = (origin: string) => /^(?:\w+:\/\/)?(?:[^@/]*@)?([^:/]+)/.exec(origin)?.[1] ?? origin

/** Read from the files: git itself may be missing, and answers for no folder that belongs to somebody else. */
function originOf(dir: string): string | null {
  try {
    const dot = path.join(dir, '.git')
    let at = dot
    if (fs.statSync(dot).isFile()) {
      const tree = path.resolve(dir, /^gitdir: (.+)$/m.exec(fs.readFileSync(dot, 'utf8'))![1]!)
      const common = path.join(tree, 'commondir')
      at = fs.existsSync(common) ? path.resolve(tree, fs.readFileSync(common, 'utf8').trim()) : tree
    }
    const its = /^\[remote "origin"\]\s*$([^[]*)/m.exec(fs.readFileSync(path.join(at, 'config'), 'utf8').replace(/\r/g, ''))?.[1]
    const url = its && /^\s*url\s*=\s*"?([^"\n]+?)"?\s*$/m.exec(its)?.[1]
    return url ? cleanOrigin(url) : null
  } catch {
    return null
  }
}

/** The folders of the hub's own Kimaki, one line for each; null where it has no list yet. */
async function projects(paths: Root): Promise<Project[] | null> {
  const file = path.join(data(paths), 'kimaki.db')
  if (!kimakiDbMade(file)) return null
  const db = openSqlite(`file:${file}`)
  try {
    const rows = (await db.execute('SELECT CAST(channel_id AS TEXT) AS id, directory FROM channel_directories')).rows
    return rows.map((r) => ({ id: String(r['id']), dir: String(r['directory']) }))
  } catch (error) {
    if (/no such table/i.test((error as Error).message)) return null
    throw error
  } finally {
    db.close()
  }
}
function read(paths: Root): Record<string, string> {
  try {
    const all = JSON.parse(fs.readFileSync(noted(paths), 'utf8')) as Record<string, unknown>
    return Object.fromEntries(Object.entries(all).flatMap(([id, url]) => { const clean = typeof url === 'string' && cleanOrigin(url); return clean ? [[id, clean]] : [] }))
  } catch {
    return {}
  }
}

/** As a backup is made. Of a folder that is not there now, what was known stays. */
export async function noteOrigins(paths: Root): Promise<void> {
  const list = await projects(paths), was = read(paths), now: Record<string, string> = {}
  // No list, or one that cannot be read now, is not an empty one.
  if (!list) return
  for (const { id, dir } of list) {
    const url = fs.existsSync(dir) ? originOf(dir) : was[id]
    if (url) now[id] = url
  }
  if (JSON.stringify(now) !== JSON.stringify(was)) writeWhole(noted(paths), JSON.stringify(now))
}

const going = new Map<string, Promise<void>>()
/** A line for each of `missing` that can be cloned again. */
export function originChecks(paths: Root, missing: Project[]): Check[] {
  const from = read(paths), seen = new Set<string>()
  return missing.filter(({ id, dir }) => from[id] && path.isAbsolute(dir) && !seen.has(dir) && seen.add(dir)).map(({ id, dir }): Check => ({
    id: `project ${id}`, status: 'warn', detail: `Its folder is missing. It came from ${hostOf(from[id]!)}.`, fix: `git clone ${from[id]} ${dir}`,
    said: { title: path.basename(dir), group: 'machines', cure: 'Clone' },
  }))
}

// The project alone: what it names besides, from anywhere, is not fetched, whatever git is set to here.
const CLONE = ['-c', 'submodule.recurse=false', 'clone', '--quiet', '--no-recurse-submodules']
const git = (args: string[], cwd: string) => new Promise<void>((resolve, reject) => execFile('git', args, {
  cwd, timeout: CLONE_MS, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
  // It asks nobody: no password, no window of a credential helper, no host it does not know. And it runs nothing an address names.
  env: { ...process.env, PATH: withOwnGit(process.env['PATH'] ?? ''), GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS: '', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes', GIT_ALLOW_PROTOCOL: 'https:ssh' },
}, (error, _, stderr) => (error ? reject(Object.assign(error, { said: stderr })) : resolve())))

/** Clones it into its place; a second press waits for the first. */
export function cloneAgain(paths: Root, id: string): Promise<void> {
  const already = going.get(id)
  if (already) return already
  const job = clone(paths, id).finally(() => going.delete(id))
  going.set(id, job)
  return job
}
async function clone(paths: Root, id: string) {
  const list = await projects(paths).catch((error: Error) => {
    console.error(`[projects] ${error.message}`)
    throw new HttpError(503, 'The list of projects is busy. Try again.')
  })
  const from = read(paths)[id], dir = list?.find((p) => p.id === id)?.dir
  // One of another system (C:\garden) would come to lie wherever the hub runs.
  if (!from || !dir || !path.isAbsolute(dir)) throw new HttpError(404, 'Nothing to do for that')
  if (fs.existsSync(dir)) return
  const beside = path.dirname(dir)
  try {
    fs.mkdirSync(beside, { recursive: true })
  } catch {
    throw new HttpError(409, `${beside} cannot be made on this computer.`)
  }
  // It has its name once it is whole: cut off, the line is still there.
  const work = fs.mkdtempSync(path.join(beside, `.${path.basename(dir)}-`)), whole = path.join(work, 'it')
  try {
    // Without a key of its own here, what is public can still be read.
    const open = overHttps(from)
    await git([...CLONE, '--', from, whole], beside).catch(async (error: unknown) => {
      if (!open) throw error
      fs.rmSync(whole, { recursive: true, force: true })
      await git([...CLONE, '--', open, whole], beside).catch(() => { throw error })
      await git(['remote', 'set-url', 'origin', from], whole)
    })
    // Windows opens none of git's own files for that, which it makes read-only: what is there is good enough then.
    await flushTree(whole).catch(() => {})
    if (fs.existsSync(dir)) throw new HttpError(409, 'The folder is there by now.')
    await move(whole, dir)
  } catch (error) {
    if (error instanceof HttpError) throw error
    console.error(`[projects] ${(error as { said?: string }).said?.trim() || (error as Error).message}`)
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new HttpError(409, 'git is missing on the hub’s computer.')
    if (/host key verification failed/i.test((error as { said?: string }).said ?? '')) throw new HttpError(502, `The hub’s computer does not know ${hostOf(from)} yet. Connect to it there once with ssh.`)
    throw new HttpError(502, `${hostOf(from)} did not give it. Private? Sign in to it on the hub’s computer.`)
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 })
  }
}
