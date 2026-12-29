// What makes a file of the app's page from the one an app has: a tenth of the file and less (docs/ui-bundles.md says how it
// is written; apps/desktop/src-tauri/src/difference.rs reads it).
//
// From one build of the page to the next its program differs in a few lines, and in ten thousand places by a letter: the
// minifier gives out its short names anew. So the files are compared as if all short names were alike, and of the parts
// that are the same then it is said where a name becomes another one than it became the last time.
//
// It takes half a second of a processor, so the hub runs this file as a program of its own (ui-differences.ts).

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const WORD = new Uint8Array(256)
for (const c of Buffer.from('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_$')) WORD[c] = 1
/** A word of at most so many letters is a name. */
const NAME = 3
/** So many words and signs in a row are the same before a part counts as one of the old file. */
const SAME = 20

/** Where each word and each other sign begins, and what it is: 0 for every name. `words`: numbers for the longer words. */
function parts(bytes, words) {
  const at = new Uint32Array(bytes.length + 1), what = new Uint32Array(bytes.length)
  let n = 0
  for (let i = 0; i < bytes.length; n++) {
    const from = at[n] = i
    if (!WORD[bytes[i++]]) { what[n] = bytes[from] + 1; continue }
    while (i < bytes.length && WORD[bytes[i]]) i++
    if (i - from <= NAME) continue
    const word = bytes.latin1Slice(from, i)
    if (!words.has(word)) words.set(word, words.size + 257)
    what[n] = words.get(word)
  }
  at[n] = bytes.length
  return { n, at, what }
}

/** The parts of `now` that are in `old`: [where in now, where in old, how many words and signs]. */
function copies(old, now) {
  const alike = (i, o) => {
    for (let k = 0; k < SAME; k++) if (now.what[i + k] !== old.what[o + k]) return false
    return true
  }
  const sum = (what, i) => {
    let h = 0
    for (let k = 0; k < SAME; k++) h = Math.imul(h ^ what[i + k], 0x01000193) ^ (h >>> 15)
    return h
  }
  const places = new Map(), found = []
  for (let o = 0; o + SAME <= old.n; o += SAME) {
    const h = sum(old.what, o)
    if (!places.has(h)) places.set(h, o)
  }
  // `next`: where it goes on in the old file if as much was taken out as was put in.
  let done = 0, i = 0, next = 0
  while (i + SAME <= now.n) {
    let o = next + SAME <= old.n && alike(i, next) ? next : places.get(sum(now.what, i))
    if (o === undefined || !alike(i, o)) { i++; next++; continue }
    while (i > done && o > 0 && now.what[i - 1] === old.what[o - 1]) { i--; o-- }
    const from = i, was = o
    while (i < now.n && o < old.n && now.what[i] === old.what[o]) { i++; o++ }
    found.push([from, was, i - from])
    done = i
    next = o
  }
  return found
}

function number(out, n) {
  for (; n > 127; n >>>= 7) out.push((n & 127) | 128)
  out.push(n)
}

/** What makes `now` from `old`. */
export function difference(old, now) {
  const words = new Map(), a = parts(old, words), b = parts(now, words)
  const steps = [], places = [], names = [], fresh = [], last = new Map()
  let done = 0, was = 0, as = 0
  for (const [i, o, n] of copies(a, b)) {
    const put = b.at[i] - b.at[done], jump = a.at[o] - (was + put)
    fresh.push(now.subarray(b.at[done], b.at[i]))
    number(steps, put)
    number(steps, jump < 0 ? -jump * 2 - 1 : jump * 2)
    number(steps, a.at[o + n] - a.at[o])
    for (let k = 0; k < n; k++) {
      if (a.what[o + k]) continue
      const name = old.latin1Slice(a.at[o + k], a.at[o + k + 1]), is = now.latin1Slice(b.at[i + k], b.at[i + k + 1])
      if ((last.get(name) ?? name) === is) { as++; continue }
      number(places, as)
      names.push(is)
      last.set(name, is)
      as = 0
    }
    done = i + n
    was = a.at[o + n]
  }
  fresh.push(now.subarray(b.at[done]))
  const said = [steps, places, names.join(' ')].map((part) => Buffer.from(part)), sizes = []
  for (const part of said) number(sizes, part.length)
  return Buffer.concat([Buffer.from(sizes), ...said, ...fresh])
}

function reader(bytes) {
  let at = 0
  return {
    more: () => at < bytes.length,
    take: (n = bytes.length) => bytes.subarray(at, at += n),
    number() {
      let n = 0
      for (let shift = 0; ; shift += 7) {
        n |= (bytes[at] & 127) << shift
        if (!(bytes[at++] & 128)) return n
      }
    },
  }
}

/** `now` again, as an app makes it. */
export function rebuild(old, made) {
  const all = reader(made), sizes = [all.number(), all.number(), all.number()]
  const steps = reader(all.take(sizes[0])), places = reader(all.take(sizes[1])), names = all.take(sizes[2]).toString('latin1').split(' ').values()
  const next = () => (places.more() ? places.number() : Infinity)
  const last = new Map(), out = []
  let was = 0, as = next()
  while (steps.more()) {
    const put = steps.number(), jump = steps.number(), from = was + put + (jump % 2 ? -(jump + 1) / 2 : jump / 2)
    was = from + steps.number()
    out.push(all.take(put))
    const { n, at, what } = parts(old.subarray(from, was), new Map())
    let same = from
    for (let k = 0; k < n; k++) {
      if (what[k]) continue
      const name = old.latin1Slice(from + at[k], from + at[k + 1])
      if (as-- === 0) { last.set(name, names.next().value); as = next() }
      if (!last.has(name)) continue
      out.push(old.subarray(same, from + at[k]), Buffer.from(last.get(name), 'latin1'))
      same = from + at[k + 1]
    }
    out.push(old.subarray(same, was))
  }
  return Buffer.concat([...out, all.take()])
}

/** Makes one and keeps it, packed: an empty one where it is not smaller than `most` bytes. The oldest beyond `room` go. */
function make({ from, to, into, most, room }) {
  let kept = Buffer.alloc(0)
  try {
    const [old, now] = [from, to].map(({ file, sum }) => {
      const read = fs.readFileSync(file), bytes = file.endsWith('.br') ? zlib.brotliDecompressSync(read) : read
      if (crypto.createHash('sha256').update(bytes).digest('hex') !== sum) throw new Error(`${file} is not what its sum says`)
      return bytes
    })
    const made = difference(old, now)
    if (!rebuild(old, made).equals(now)) throw new Error(`${to.file} does not come back from ${from.file}`)
    const packed = zlib.brotliCompressSync(made, { params: { [zlib.constants.BROTLI_PARAM_SIZE_HINT]: made.length } })
    if (packed.length < most) kept = packed
  } catch (error) {
    console.error(`[ui] no difference is made: ${error.message}`)
  }
  const dir = path.dirname(into)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(`${into}.tmp`, kept, { mode: 0o600, flush: true })
  fs.renameSync(`${into}.tmp`, into)
  const all = fs.readdirSync(dir).map((name) => ({ name, stat: fs.statSync(path.join(dir, name)) })).sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)
  // A file takes a block of the disk, however little is in it.
  for (const { name, stat } of all) if ((room -= stat.size + 4096) < 0) fs.rmSync(path.join(dir, name), { force: true })
}

if (path.basename(process.argv[1] ?? '') === 'ui-difference.mjs') {
  try {
    make(JSON.parse(process.argv[2]))
  } catch (error) {
    // A full disk: the whole file is sent, and the next one who asks tries again.
    console.error(`[ui] a difference is not kept: ${error.message}`)
  }
}
