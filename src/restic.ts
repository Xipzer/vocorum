// restic (https://restic.net), the ordinary free program that keeps the nightly copies (night-copy.ts): fetched from its
// own release page when it is first needed, checked against the hash written here, and run on one store at a time. What
// it stores opens with restic alone, too (docs/recovery.md).

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { fetchFile } from './fetch-file.ts'
import { takePlace } from './whole-file.ts'

const run = promisify(execFile)

// To move on: a new version, and the size and sha256 of each file as its makers publish them.
const VERSION = '0.20.0'
const program = (system: string, ending: string, bytes: number, sha256: string) => {
  const name = `restic_${VERSION}_${system}.${ending}`
  return { name, url: `https://github.com/restic/restic/releases/download/v${VERSION}/${name}`, bytes, sha256 }
}
const WINDOWS = program('windows_amd64', 'zip', 13_944_434, 'bba9061c3dce081701ab353ec8cb73a78be73b71a538aad560f2d1067602b7fe')
const PROGRAMS: Record<string, ReturnType<typeof program>> = {
  'linux-x64': program('linux_amd64', 'bz2', 12_639_573, '0ccd9fa7885074a24603b051e01bf9bd8b5e45d6a1791e9d9887e9e9372107f7'),
  'linux-arm64': program('linux_arm64', 'bz2', 11_274_882, '1188daded239bccb5952a01d2ad33e77a0d3dc34f9d9fc1e7fdda618d44938ef'),
  'darwin-x64': program('darwin_amd64', 'bz2', 13_119_441, '21f0070ef2bc6f3da2e33c070628e3e026e5237ba5fcddb1f9e0e8cabdd809d5'),
  'darwin-arm64': program('darwin_arm64', 'bz2', 12_147_949, '0962c515acd9fb6937a658e9d8505200f72a6a0c6a2d334c0290b8002377dfb7'),
  'win32-x64': WINDOWS,
  // Its makers have none for these; Windows runs the other one there.
  'win32-arm64': WINDOWS,
}

/** Why it did not work, for the words the owner reads (night-copy.ts). */
export type Why = 'offline' | 'unfit' | 'bzip2' | 'full' | 'away' | 'denied' | 'key' | 'damaged' | 'other'
export class StoreError extends Error {
  constructor(readonly why: Why, message: string) { super(message) }
}

/** The program in `dir`, fetched where it is not there yet. */
export async function fetchRestic(dir: string, file = PROGRAMS[`${process.platform}-${process.arch}`]): Promise<string> {
  const to = path.join(dir, `restic-${VERSION}${process.platform === 'win32' ? '.exe' : ''}`)
  if (fs.existsSync(to)) return to
  if (!file) throw new StoreError('unfit', `There is no restic for ${process.platform}-${process.arch}`)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  // An earlier version's.
  for (const name of fs.readdirSync(dir)) if (name.startsWith('restic-')) fs.rmSync(path.join(dir, name), { recursive: true, force: true })
  const archive = path.join(dir, file.name), part = `${to}.part`
  await fetchFile(file, archive, undefined, 2).catch((error: Error) => { throw new StoreError('offline', error.message) })
  if (process.platform === 'win32') {
    // Windows has a tar of its own that reads zip; one of Git's, first in the PATH, does not.
    const { stdout } = await run(path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32\\tar.exe'), ['-xOf', archive], { encoding: 'buffer', maxBuffer: 1 << 28, windowsHide: true })
    fs.writeFileSync(part, stdout)
  } else {
    const { stdout } = await run('bzip2', ['-dc', archive], { encoding: 'buffer', maxBuffer: 1 << 28 }).catch((error: NodeJS.ErrnoException) => { throw error.code === 'ENOENT' ? new StoreError('bzip2', 'bzip2 is missing') : error })
    fs.writeFileSync(part, stdout, { mode: 0o700 })
  }
  await takePlace(part, to)
  fs.rmSync(archive)
  return to
}

/** at: a folder, or `sftp:user@computer:/folder`. key: the file its key is in; null for one without. */
export type Store = { at: string; key: string | null }
export const remote = (at: string) => at.startsWith('sftp:')
const isStore = (dir: string) => remote(dir) || ['config', 'keys', 'snapshots'].every((name) => fs.existsSync(path.join(dir, name)))
/** The store that is meant by a folder: it, or the one the hub made in it. */
export const storeIn = (folder: string): string | null => [folder, ...(remote(folder) ? [] : [IN_FOLDER, 'nightly', path.join('backups', 'nightly')].map((name) => path.join(folder, name)))].find(isStore) ?? null
export const IN_FOLDER = 'Vocorum backup'

function whyOf(code: unknown, said: string, store: Store): Why {
  if (code === 12) return 'key'
  if (code === 10) return 'away'
  if (/no space left|not enough space|quota exceeded/i.test(said)) return 'full'
  if (/permission denied|operation not permitted|access is denied|read-only file system/i.test(said) && !/subprocess ssh/.test(said)) return 'denied'
  // Its drive was pulled out meanwhile, or the other computer does not answer.
  if (remote(store.at) ? /subprocess ssh|sftp session|connection lost/i.test(said) : store.key !== null && !isStore(store.at)) return 'away'
  if (/repository contains errors|ciphertext verification failed|invalid data returned/i.test(said)) return 'damaged'
  return 'other'
}

/** Runs it on a store and gives what it said. The key goes by its file alone: a command line is there for everybody to read. */
export async function restic(program: string, store: Store, args: string[], { cwd, signal }: { cwd?: string; signal?: AbortSignal } = {}): Promise<string> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('RESTIC_')))
  const how = [
    ...(store.key === null ? ['--insecure-no-password', '--no-cache'] : ['--password-file', store.key, '--cache-dir', path.join(path.dirname(program), 'cache')]),
    // One that is off must not hold up the night.
    ...(remote(store.at) ? ['-o', 'sftp.args=-o ConnectTimeout=20 -o ServerAliveInterval=30'] : []),
  ]
  try {
    const { stdout } = await run(program, ['-r', store.at, ...how, ...args], { cwd, signal, killSignal: 'SIGINT', env: { ...env, GOMAXPROCS: '2' }, maxBuffer: 1 << 26, windowsHide: true })
    return stdout
  } catch (error) {
    signal?.throwIfAborted()
    const { code, stdout = '', stderr = '' } = error as { code?: unknown; stdout?: string; stderr?: string }
    // The copy is made, but for a file that went away meanwhile.
    if (code === 3 && args[0] === 'backup') return stdout
    const said = `${stderr}${stdout}`.trim() || String(error)
    throw new StoreError(whyOf(code, said, store), `restic ${args[0]}: ${said.slice(-2000)}`)
  }
}

/** Newest first. */
export async function nightsOf(program: string, store: Store): Promise<Array<{ id: string; at: Date }>> {
  // --no-lock: also from a drive that cannot be written.
  const all = JSON.parse(await restic(program, store, ['snapshots', '--json', '--no-lock'])) as Array<{ short_id: string; time: string }>
  return all.map((s) => ({ id: s.short_id, at: new Date(s.time) })).sort((a, b) => +b.at - +a.at)
}
