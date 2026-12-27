// The one part of the road that is no text (road.wasm, 2 MB): it lies in a release of its own, not in the source, and is fetched when
// somebody connects for the first time. What it must be stands here, so whoever swaps the file there gives nobody another.
// How it is built, by anybody and to the same bytes: crates/road/README.md.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { HttpError } from './auth.ts'
import { doorDir } from './pass-road.ts'
import { roadDir } from './road.ts'
import { writeWhole } from './whole-file.ts'

export const ROAD_SUM = 'bc244734d54bb951360fa10cbb94f19ec0f397fa4b648459a13fcb6790d22da4'
const MOST = 8_000_000, PATIENCE = 120_000
/** A release of its own that only ever gets files added: an older hub finds its own there for good, whatever the newest release is. */
const ROADS = 'https://github.com/Xipzer/vocorum/releases/download/road/'
/** Named by its sum. */
export const ROAD_FILE = `road-${ROAD_SUM.slice(0, 12)}.wasm`
const isIt = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex') === ROAD_SUM

/** The folder the locked program is started from: its texts from the source, and road.wasm when it was fetched. */
export const roadHome = (root: string) => path.join(root, 'road')
export function hasRoad(root: string): boolean {
  try { return isIt(fs.readFileSync(path.join(roadHome(root), 'road.wasm'))) } catch { return false }
}

/** The texts of this version beside it, whole: the lock shows the program nothing but this folder. */
function lay(root: string) {
  const to = roadHome(root)
  fs.mkdirSync(to, { recursive: true, mode: 0o700 })
  // With the program that tries the lock (pass-lock.ts).
  for (const from of [...fs.readdirSync(roadDir()).map((name) => path.join(roadDir(), name)), path.join(doorDir(), 'pass-probe.mjs')]) {
    const now = fs.readFileSync(from), at = path.join(to, path.basename(from))
    if (!fs.existsSync(at) || !fs.readFileSync(at).equals(now)) writeWhole(at, now)
  }
  return to
}

let coming: Promise<void> | null = null
/** Fetches it if it is not there, once for all who ask at the same time, and gives the folder. Nothing is left of one that failed. */
export async function road(root: string, from = `${ROADS}${ROAD_FILE}`): Promise<string> {
  if (!hasRoad(root)) await (coming ??= get(root, from).finally(() => (coming = null)))
  return lay(root)
}
async function get(root: string, from: string) {
  const none = () => new HttpError(502, "Couldn't download what Connect needs. Try again.")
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
  const all = Buffer.concat(parts)
  if (!isIt(all)) throw new HttpError(502, 'The download was damaged, so it was not used. Try again.')
  fs.mkdirSync(roadHome(root), { recursive: true, mode: 0o700 })
  writeWhole(path.join(roadHome(root), 'road.wasm'), all)
}
