// What a hub cannot make again: whose it is, its keys, its certificate, what the owner chose. A copy of each lies in
// `last-good`, taken whenever the file can be read. A computer whose power goes can come back with a file empty, cut short,
// full of zeros or gone; the copy then takes its place, before anything reads it. What stood there instead is kept beside it
// (`<name>.broken`): somebody may have been changing it by hand.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { writeWhole } from './whole-file.ts'

type Root = { root: string }
/** `good`: they can be read, together. `comes and goes`: gone is no fault, somebody took it away. */
type Kept = { files: string[]; good: (read: Buffer[], copies: Buffer[] | null) => boolean; comesAndGoes?: true }

const COPIES = 'last-good'
const CONFIG = 'config.json'

const json = (...names: string[]) => ([text]: Buffer[]) => {
  try {
    const value = JSON.parse(String(text)) as Record<string, unknown> | null
    return !!value && typeof value === 'object' && names.every((name) => value[name])
  } catch {
    return false
  }
}
const like = (form: RegExp) => ([text]: Buffer[]) => form.test(String(text))
/** This certificate is of this key. */
export function fits(key: Buffer | undefined, cert: Buffer | undefined): boolean {
  try {
    return new crypto.X509Certificate(cert!).checkPrivateKey(crypto.createPrivateKey(key!))
  } catch {
    return false
  }
}
const pair = ([key, cert]: Buffer[]) => fits(key, cert)

const KEPT: Kept[] = [
  { files: [CONFIG], good: json('guildId', 'ownerUserId') },
  // 64 letters, unless somebody wrote another: half of them is no key.
  ...['signing-key', 'admin-token'].map((name) => ({ files: [name], good: like(/^[\x21-\x7e]{33,}\s*$/) })),
  { files: ['vault-key'], good: like(/^[0-9a-f]{64}\s*$/) },
  { files: ['vapid.json'], good: json('publicKey', 'privateKey') },
  { files: ['ca/ca.key', 'ca/ca.crt'], good: pair },
  { files: ['ca/legacy/server.key', 'ca/legacy/server.crt'], good: pair, comesAndGoes: true },
  { files: ['dock-tls.key', 'dock-tls.crt'], good: pair },
  { files: ['dock-sign.key'], good: ([key]) => { try { return !!crypto.createPrivateKey(key!) } catch { return false } } },
  { files: ['backup.json'], good: json() },
  // Whether this is the hub still, or another computer by now.
  { files: ['moved.json'], good: json('epoch') },
  { files: ['backup-key'], good: like(/^([0-9A-Z]{5}-){5}[0-9A-Z]{5}\s*$/) },
  { files: ['own-way/at.json'], good: json('address', 'name', 'login') },
  { files: ['discord-app.json'], good: json('client_id', 'client_secret') },
]
// What starts an agent, with its key. Its last line may be missing without a sign of it, but for the copy.
const env: Kept['good'] = ([text], copies) => {
  const was = copies?.[0], cut = !!was && was.length > text!.length && was.subarray(0, text!.length).equals(text!) && text!.at(-1) !== 10
  return /^\w+=./m.test(String(text)) && !text!.includes(0) && !cut
}
const envs = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((name) => name.endsWith('.env'))
const kept = ({ root }: Root): Kept[] => [...KEPT, ...[...new Set([...envs(root), ...envs(path.join(root, COPIES))])].map((name) => ({ files: [name], good: env, comesAndGoes: true as const }))]

// Null: it is not there. A file that is there and cannot be read now (a scanner holds it, too many are open) is neither gone nor
// broken: undefined, and it is left alone.
const read = (file: string) => {
  try { return fs.readFileSync(file) } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined }
}
const known = (read: Array<Buffer | null | undefined>): read is Array<Buffer | null> => !read.includes(undefined)
const whole = (read: Array<Buffer | null>) => (read.every((one) => one !== null) ? read as Buffer[] : null)

/** Puts back what cannot be read, and keeps what can. The names of what was put back. `only`: this one, and no copy is taken. */
export const mend = (paths: Root, only?: string) => look(paths, { only })
/** Beside a hub that runs: somebody may be changing a file at this moment, so nothing is put back. */
export const keep = (paths: Root) => void look(paths, { puts: false })

function look(paths: Root, { only, puts = true }: { only?: string; puts?: boolean }): string[] {
  const back: string[] = []
  for (const { files, good, comesAndGoes } of kept(paths)) {
    if (only && !files.includes(only)) continue
    const at = files.map((name) => path.join(paths.root, name)), beside = files.map((name) => path.join(paths.root, COPIES, name))
    const now = at.map(read), had = beside.map(read)
    if (!known(now) || !known(had)) continue
    const all = whole(now), taken = whole(had), copies = taken && good(taken, null) ? taken : null
    if (all && good(all, copies)) {
      // A copy that cannot be made (the disk is full) keeps nothing from going on: the file itself is good.
      if (!only) try {
        for (const [i, text] of all.entries()) if (!had[i]?.equals(text)) {
          fs.mkdirSync(path.dirname(beside[i]!), { recursive: true, mode: 0o700 })
          writeWhole(beside[i]!, text)
        }
      } catch (error) {
        console.error(`[vocorum] no copy of ${files.join(', ')} could be kept: ${(error as Error).message}`)
      }
    } else if (comesAndGoes && now.every((one) => one === null)) for (const file of beside) fs.rmSync(file, { force: true })
    else if (copies && puts) {
      for (const [i, text] of now.entries()) {
        if (text?.equals(copies[i]!)) continue
        if (text?.length) writeWhole(`${at[i]!}.broken`, text)
        fs.mkdirSync(path.dirname(at[i]!), { recursive: true, mode: 0o700 })
        writeWhole(at[i]!, copies[i]!)
        back.push(files[i]!)
      }
    }
  }
  return back
}

export const configBack = (paths: Root) => mend(paths, CONFIG).length > 0
/** Said in the hub's log. */
export const putBack = (names: string[]) => `${names.join(', ')} could not be read: the last good copy is back${names.length > 1 ? ' for each' : ''}`
