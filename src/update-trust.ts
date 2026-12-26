// Which published version this hub may take: the newest one the publisher signed, not whatever the
// branch holds. Somebody who takes over the page where Vocorum is published can hold an update back,
// but cannot make a hub run anything.
//
// The signatures lie beside the code, in the branch `signed`:
//   update.txt, update.sig       the newest signed version
//   keys/<pair>.txt, .sig        a change of keys, signed with the spare of the pair before it; all of them stay
//
// A signature is ed25519 over every byte of its text, whose first line says what it is for. The key
// in use signs versions only. A new pair of keys is taken from the old spare and from nobody else.
// What counts are the keys built into the version that runs, wherever the checkout came from.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fetchFor, git } from './git.ts'

// Public halves, base64 of the 32 bytes. spare: null until it is made.
export type Pair = { pair: number; key: string; spare: string | null }
// keys: of whoever publishes this source; an edition of your own puts its own here, or null: it then
// updates from its branch, unchecked. required: a version without a signature is not installed. Off,
// only a page with no signature at all is taken as before.
export const trust: { keys: Pair | null; required: boolean } = { keys: { pair: 0, key: '+xPuHETdM5/QFVaGuFCA4VyEs0hyJknOPsJojRyM+Eg=', spare: 'nicIodxJwm0uCzu3lKQytoN79zfjM5i614lUsgk9CgE=' }, required: false }

export const SOURCE = 'vocorum'
export const UPDATE = 'vocorum-hub-update-v1'
export const KEYS = 'vocorum-hub-keys-v1'
export const SIGNED_BRANCH = 'signed'
const SIGNED = 'refs/vocorum/signed'
const COMMIT = /^[0-9a-f]{40,64}$/
const KEY = /^[A-Za-z0-9+/]{43}=$/
const TEXT_MAX = 64 * 1024
// ed25519 public keys in the shape Node reads: a fixed head, then the 32 bytes.
const SPKI = Buffer.from('302a300506032b6570032100', 'hex')

const publicKey = (key: string) => crypto.createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(key, 'base64')]), format: 'der', type: 'spki' })

/** What a signed text says, or null: signed for something else, by another key, or changed. The one place that checks. */
export function readSigned(text: string, signature: string, first: string, key: string): Record<string, unknown> | null {
  try {
    if (text.length > TEXT_MAX || !text.startsWith(`${first}\n`)) return null
    if (!crypto.verify(null, Buffer.from(text), publicKey(key), Buffer.from(signature.trim(), 'base64'))) return null
    const said: unknown = JSON.parse(text.slice(first.length + 1))
    return said && typeof said === 'object' && !Array.isArray(said) && (said as Record<string, unknown>)['source'] === SOURCE ? (said as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function signText(first: string, says: Record<string, unknown>, key: crypto.KeyObject): { text: string; signature: string } {
  const text = `${first}\n${JSON.stringify({ source: SOURCE, ...says }, null, 1)}\n`
  return { text, signature: `${crypto.sign(null, Buffer.from(text), key).toString('base64')}\n` }
}

export type Files = (name: string) => Promise<string | null>
export type Signed = { commit: string; at: string }

/** The keys in use by these files: upward from the pair this version knows, each change signed by the spare before it. */
export async function keysNow(file: Files, built: Pair): Promise<Pair> {
  let keys = built
  while (keys.spare) {
    const name = `keys/${keys.pair + 1}`
    const [text, signature] = [await file(`${name}.txt`), await file(`${name}.sig`)]
    const next = text !== null && signature !== null ? readSigned(text, signature, KEYS, keys.spare) : null
    if (!next || next['pair'] !== keys.pair + 1 || !KEY.test(String(next['key'])) || !KEY.test(String(next['spare']))) break
    keys = { pair: keys.pair + 1, key: String(next['key']), spare: String(next['spare']) }
  }
  return keys
}

/** The signed version in these files. wrong: something is there, and it is not the publisher's. */
export async function readVersion(file: Files, built: Pair): Promise<Signed | 'missing' | 'wrong'> {
  const keys = await keysNow(file, built)
  const [text, signature] = [await file('update.txt'), await file('update.sig')]
  if (text === null && signature === null) return 'missing'
  const said = text !== null && signature !== null ? readSigned(text, signature, UPDATE, keys.key) : null
  const at = said && typeof said['at'] === 'string' && Number.isFinite(Date.parse(said['at'])) ? said['at'] : null
  return said && at && COMMIT.test(String(said['commit'])) ? { commit: String(said['commit']), at } : 'wrong'
}

const fetched = (repo: string, ref = SIGNED): Files => async (name) => {
  const size = Number(await git(repo, ['cat-file', '-s', `${ref}:${name}`]).catch(() => 'none'))
  if (!(size >= 0)) return null
  // Too large to be one of ours, but there: not the same as missing.
  return size > TEXT_MAX ? '' : `${await git(repo, ['cat-file', 'blob', `${ref}:${name}`])}\n`
}

/** Fetches the signatures the remote has. `at`: where their branch stands there, if it has one. Throws when it cannot be asked now. */
export async function signedVersion(repo: string, remote: string, at: string | undefined, built: Pair): Promise<Signed | 'missing' | 'wrong'> {
  if (!at) return 'missing'
  const here = async () => (await git(repo, ['rev-parse', '--verify', '--quiet', SIGNED]).catch(() => '')) === at
  await fetchFor(here, repo, [remote, `+refs/heads/${SIGNED_BRANCH}:${SIGNED}`], 60_000)
  return readVersion(fetched(repo), built)
}

/** The signed files as they are on the page now, for what else is signed there (friend-releases.ts). A ref of its own: a look for a new version may be fetching too. */
export async function signedFiles(repo: string, remote: string): Promise<Files> {
  await git(repo, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', remote, `+refs/heads/${SIGNED_BRANCH}:${SIGNED}-apps`], 15_000)
  return fetched(repo, `${SIGNED}-apps`)
}

// A new version that could not accept the one after it would lock the hub out. So its trial start is
// given the signatures it came with, and it does not start when its own code and keys cannot read them.
export async function handOver(repo: string, into: string, commit: string): Promise<Record<string, string>> {
  const names = (await git(repo, ['ls-tree', '-r', '--name-only', SIGNED])).split('\n').filter((name) => /^(update|keys\/\d{1,6})\.(txt|sig)$/.test(name))
  fs.mkdirSync(path.join(into, 'keys'), { recursive: true, mode: 0o700 })
  for (const name of names) fs.writeFileSync(path.join(into, name), (await fetched(repo)(name)) ?? '')
  return { VOCORUM_SIGNED: into, VOCORUM_SIGNED_COMMIT: commit }
}

/** In a trial start. Nothing handed over (a hub from before signatures, or none was there): nothing to prove. */
export async function provesItself(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const [dir, commit] = [env['VOCORUM_SIGNED'], env['VOCORUM_SIGNED_COMMIT']]
  if (!dir) return
  // Handed over by a hub that has keys: a version that lost them would take anything from now on.
  if (!trust.keys) throw new Error('This version has no key of its publisher in it, so it would take any version after it unchecked.')
  const read = await readVersion(async (name) => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), 'utf8') : null), trust.keys)
  if (typeof read === 'string' || read.commit !== commit) throw new Error('This version cannot read the signature it came with, so it could never take the next one.')
}
