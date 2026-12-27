// What new versions of Kimaki and OpenCode may change so that the old ones cannot run any more: their
// databases. They are copied before the new versions start (agent-update.ts), into the folder of the
// old ones, so both stay and go together, and given back before the old ones run again.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync, backup } from 'node:sqlite'
import { promisify } from 'node:util'
import { flushNames, move, writeWhole } from './whole-file.ts'

const run = promisify(execFile)
const inIt = (programs: string) => path.join(programs, 'before')
const listOf = (programs: string) => path.join(inIt(programs), 'list.json')

/** The databases there are of the programs in this folder; asked while they still run. `opencode`: its program, if it is of this folder. `admin`: the admin agent's Kimaki is too. */
export async function databases(root: string, opencode: string | null, admin = false): Promise<string[]> {
  const files = [path.join(root, 'kimaki-data', 'kimaki.db'), ...(admin ? [path.join(root, 'admin-kimaki', 'kimaki.db')] : [])]
  if (opencode) {
    const { stdout } = await run(opencode, ['debug', 'paths'], { timeout: 30_000, windowsHide: true })
    const file = /^db\s+(.+?)\s*$/m.exec(stdout)?.[1]
    if (!file) throw new Error('OpenCode does not say where its database is.')
    files.push(file)
  }
  return files.filter((file) => fs.existsSync(file))
}

const size = (file: string) => [file, `${file}-wal`].reduce((sum, at) => sum + (fs.existsSync(at) ? fs.statSync(at).size : 0), 0)

/** Throws where the copies, and what the new versions write meanwhile, would fill the disk. */
export function roomToKeep(programs: string, files: string[]) {
  const need = 2 * files.reduce((sum, file) => sum + size(file), 0) + 200e6
  const { bavail, bsize } = fs.statfsSync(programs)
  if (bavail * bsize < need) throw new Error(`The update needs ${Math.ceil(need / 1e6)} MB free on the disk to keep what the agent has.`)
}

/** The list is written last: with it the copies are whole. */
export async function keepData(programs: string, files: string[]): Promise<void> {
  const dir = inIt(programs)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { mode: 0o700 })
  for (const [i, file] of files.entries()) {
    const to = path.join(dir, `${i}.db`)
    const db = new DatabaseSync(file)
    try { await backup(db, to) } finally { db.close() }
    flushFile(to)
  }
  writeWhole(listOf(programs), JSON.stringify(files))
  flushNames(programs)
}

/** As they were when they were kept. Can be done again after it was cut off. */
export async function giveBackData(programs: string): Promise<void> {
  if (!fs.existsSync(listOf(programs))) return
  for (const [i, file] of (JSON.parse(fs.readFileSync(listOf(programs), 'utf8')) as string[]).entries()) {
    const part = `${file}.part`
    fs.copyFileSync(path.join(inIt(programs), `${i}.db`), part)
    fs.chmodSync(part, 0o600)
    flushFile(part)
    // What the new versions wrote stands in these too, and would be read into the old one.
    // `recursive`: only with it Node waits for a file that Windows still holds.
    for (const beside of ['-wal', '-shm', '-journal']) fs.rmSync(file + beside, { force: true, recursive: true, maxRetries: 10 })
    await move(part, file)
  }
}

export const dropData = (programs: string) => fs.rmSync(inIt(programs), { recursive: true, force: true })

function flushFile(file: string) {
  const fd = fs.openSync(file, 'r+')
  try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}

/** Which OpenCode runs for this account, by the note it leaves of itself: another one after each start. Null: it left none. */
export function opencodeRun(): string | null {
  try {
    const { id, pid } = JSON.parse(fs.readFileSync(path.join(process.env['XDG_STATE_HOME'] || path.join(os.homedir(), '.local', 'state'), 'opencode', 'service.json'), 'utf8')) as { id?: string; pid?: number }
    return id || pid ? `${id} ${pid}` : null
  } catch {
    return null
  }
}

/**
 * OpenCode answers, writes in its database and runs something: a session of its own, one line in a
 * shell, and gone again. No model is asked, so it costs nothing and works without the internet, and
 * Kimaki makes no thread of it. An OpenCode that is not there is started by the question itself, so
 * whether one stayed is seen with `opencodeRun`.
 */
export async function opencodeWorks(opencode: string, dir: string): Promise<boolean> {
  const api = async (...args: string[]) => (await run(opencode, ['api', ...args], { timeout: 30_000, windowsHide: true, maxBuffer: 16 << 20 })).stdout
  let id: string | undefined
  try {
    id = (JSON.parse(await api('post', '/api/session', '-d', JSON.stringify({ title: 'Does OpenCode work', location: { directory: dir } }))) as { data: { id: string } }).data.id
    await api('post', `/api/session/${id}/shell`, '-d', JSON.stringify({ command: 'echo it-works' }))
    for (let i = 0; i < 20; i++) {
      const { data } = JSON.parse(await api('get', `/api/session/${id}/message`)) as { data: { type: string; output?: { output?: string } }[] }
      if (data.some((m) => m.type === 'shell' && m.output?.output?.includes('it-works'))) return true
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    return false
  } catch {
    return false
  } finally {
    if (id) await api('delete', `/api/session/${id}`).catch(() => {})
  }
}
