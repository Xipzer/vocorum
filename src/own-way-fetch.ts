// The program that makes the hub a device of its own in Tailscale (crates/way), 7 MB: it lies in a release of its own, not in the source, and is
// fetched when somebody asks for that way. What it must be stands here for each system, so whoever swaps the file there gives nobody
// another. A system without a sum has no such way, and it is not offered there.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { HttpError } from './auth.ts'
import { writeWhole } from './whole-file.ts'

/** Of the program itself, by system. */
export const WAY_SUMS: Readonly<Record<string, string>> = {}
const MOST = 40_000_000, PATIENCE = 300_000
/** Only ever gets files added: an older hub finds its own there for good. */
const WAYS = 'https://github.com/Xipzer/vocorum/releases/download/way/'
const SYSTEM = `${process.platform}-${process.arch}`
const sumOf = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex')

export const canWay = (sums = WAY_SUMS, system = SYSTEM) => sums[system] !== undefined

const coming = new Map<string, Promise<void>>()
/** Where the program lies, fetched if it is not there, once for all who ask at the same time. `from`: the folder of the release. `newer`: the one that the hub names came
 *  after the one from before was given. `former`: the one that worked before, where the named one falls over on this computer. */
export async function wayProgram(root: string, { sums = WAY_SUMS, system = SYSTEM, from = WAYS, newer = undefined as (() => void) | undefined, former = false } = {}): Promise<string> {
  const sum = sums[system]
  if (!sum) throw new HttpError(409, 'This computer cannot do that by itself. Install Tailscale on it.')
  const dir = path.join(root, 'own-way', 'program'), name = `way-${system}-${sum.slice(0, 12)}`, file = path.join(dir, `${name}${system.startsWith('win32') ? '.exe' : ''}`)
  const last = former && checked(dir)
  if (last) return last
  const there = () => { try { return sumOf(fs.readFileSync(file)) === sum } catch { return false } }
  if (!there()) {
    const get = coming.get(file) ?? fetchWay(`${from}${name}.gz`, file, sum).finally(() => coming.delete(file))
    coming.set(file, get)
    // An update of the hub names a newer one: the one that was checked before goes on, and nobody waits outside for a slow line.
    const before = checked(dir)
    if (before) {
      get.then(newer, (error) => console.error('[own way] the newer program did not come, so the one from before goes on:', (error as Error).message))
      return before
    }
    await get
  }
  return file
}

/** This one got in: from now on it is the one to go back to, and the one from before goes. */
export function wayProved(root: string, file: string) {
  const dir = path.join(root, 'own-way', 'program'), name = path.basename(file)
  if (path.dirname(file) !== dir || noted(dir)?.file === name) return
  writeWhole(path.join(dir, 'checked.json'), `${JSON.stringify({ file: name, sum: sumOf(fs.readFileSync(file)) })}\n`)
  for (const other of fs.readdirSync(dir)) if (other.startsWith('way-') && other !== name) try { fs.rmSync(path.join(dir, other)) } catch {}
}

function noted(dir: string): { file: string; sum: string } | null {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'checked.json'), 'utf8')) as { file: string; sum: string } } catch { return null }
}
function checked(dir: string): string | null {
  try {
    const { file, sum } = noted(dir)!
    const at = path.join(dir, path.basename(file))
    return sumOf(fs.readFileSync(at)) === sum ? at : null
  } catch { return null }
}

async function fetchWay(from: string, to: string, sum: string) {
  const none = () => new HttpError(502, "Couldn't download what this needs. Try again.")
  const r = await fetch(from, { signal: AbortSignal.timeout(PATIENCE) }).catch(() => { throw none() })
  if (!r.ok || !r.body) throw none()
  const parts: Uint8Array[] = []
  let size = 0
  try {
    for await (const part of r.body) {
      if ((size += part.length) > MOST) break
      parts.push(part)
    }
  } catch { throw none() }
  let all: Buffer
  try { all = zlib.gunzipSync(Buffer.concat(parts), { maxOutputLength: MOST }) } catch { all = Buffer.alloc(0) }
  if (sumOf(all) !== sum) throw new HttpError(502, 'The download was damaged, so it was not used. Try again.')
  fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 })
  writeWhole(to, all)
  fs.chmodSync(to, 0o700)
}
