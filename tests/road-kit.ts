// The folder of the program that speaks with other hubs, with the stand-in for its road (road-fake.mjs).
// ROAD=<folder with the built road> PASS_RELAY=<iroh's relay program>: the same tests with the real ones.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { doorDir } from '../src/pass-road.ts'
import { roadDir } from '../src/road.ts'

export function roadFolders() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-road-')), dir = path.join(root, 'road'), keep = path.join(root, 'keep')
  fs.cpSync(roadDir(), dir, { recursive: true })
  fs.copyFileSync(path.join(doorDir(), 'pass-probe.mjs'), path.join(dir, 'pass-probe.mjs'))
  if (process.env['ROAD']) for (const f of ['road.mjs', 'road-glue.mjs', 'road.wasm']) fs.copyFileSync(path.join(process.env['ROAD'], f), path.join(dir, f))
  else fs.copyFileSync(path.join(import.meta.dirname, 'road-fake.mjs'), path.join(dir, 'road.mjs'))
  fs.mkdirSync(keep)
  return { dir, keep, clean: () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }) }
}
