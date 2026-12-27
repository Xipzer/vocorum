// Reads a QR code out of a picture, as a camera's app does: finds its three corners, takes the squares, puts right what is
// covered or dirty. Written from ISO/IEC 18004 by itself, with nothing of src/qr.ts: what the maker gets wrong shows here.

export type Read = {
  text: string
  level: string
  version: number
  /** Words put right in the block that needed the most, and how many a block can. */
  mended: number
  can: number
}

// How a version's words are parted, as the standard's table 9 has it: [blocks, data words in each], and words in all.
const TOTAL = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346, 404, 466, 532]
const PARTS: Record<string, number[][][]> = {
  M: [[[1, 16]], [[1, 28]], [[1, 44]], [[2, 32]], [[2, 43]], [[4, 27]], [[4, 31]], [[2, 38], [2, 39]], [[3, 36], [2, 37]], [[4, 43], [1, 44]]],
  Q: [[[1, 13]], [[1, 22]], [[2, 17]], [[2, 24]], [[2, 15], [2, 16]], [[4, 19]], [[2, 14], [4, 15]], [[4, 18], [2, 19]], [[4, 16], [4, 17]], [[6, 19], [2, 20]], [[4, 22], [4, 23]], [[4, 20], [6, 21]], [[8, 20], [4, 21]]],
}
const LEVELS = ['M', 'L', 'H', 'Q']

const EXP: number[] = [], LOG: number[] = []
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x = (x << 1) ^ (x & 0x80 ? 0x11d : 0) }
const times = (a: number, b: number) => (a && b ? EXP[(LOG[a]! + LOG[b]!) % 255]! : 0)
const over = (a: number, b: number) => (a ? EXP[(LOG[a]! - LOG[b]! + 255) % 255]! : 0)

/** Puts a block's words right in place (Berlekamp-Massey, Forney). How many were wrong; throws where that is too much. */
function mend(words: number[], ecc: number): number {
  const check = () => Array.from({ length: ecc }, (_, i) => words.reduce((sum, w) => times(sum, EXP[i]!) ^ w, 0))
  const syndromes = check()
  if (syndromes.every((s) => !s)) return 0
  let locator = [1], before = [1], wrong = 0, gap = 1, last = 1
  for (let i = 0; i < ecc; i++) {
    let off = syndromes[i]!
    for (let j = 1; j <= wrong; j++) off ^= times(locator[j] ?? 0, syndromes[i - j]!)
    if (!off) { gap++; continue }
    const kept = [...locator], factor = over(off, last)
    before.forEach((c, j) => { locator[j + gap] = (locator[j + gap] ?? 0) ^ times(factor, c) })
    locator = Array.from(locator, (c) => c ?? 0)
    if (2 * wrong <= i) { wrong = i + 1 - wrong; before = kept; last = off; gap = 1 } else gap++
  }
  const value = (poly: number[], x: number) => poly.reduceRight((sum, c) => times(sum, x) ^ c, 0)
  const places = words.map((_, p) => p).filter((p) => !value(locator, EXP[(255 - p) % 255]!))
  if (2 * wrong > ecc || places.length !== wrong) throw new Error('More is covered than a block can put right.')
  const evaluator = Array.from({ length: ecc }, (_, i) => locator.reduce((sum, c, j) => (j <= i ? sum ^ times(c, syndromes[i - j]!) : sum), 0))
  const slope = locator.slice(1).map((c, j) => (j % 2 ? 0 : c))
  for (const p of places) {
    const x = EXP[p]!, back = EXP[(255 - p) % 255]!
    words[words.length - 1 - p]! ^= times(x, over(value(evaluator, back), value(slope, back)))
  }
  if (check().some(Boolean)) throw new Error('More is covered than a block can put right.')
  return wrong
}

/** Rows of squares (true = dark), as one reads them out of a picture. */
export function readSquares(dark: boolean[][]): Read {
  const size = dark.length, version = (size - 17) / 4
  const at = (x: number, y: number) => (dark[y]![x] ? 1 : 0)
  // How it is written, twice: the likelier of the 32 ways.
  const line = [...[0, 1, 2, 3, 4, 5, 7].map((x) => at(x, 8)), at(8, 8), ...[7, 5, 4, 3, 2, 1, 0].map((y) => at(8, y))]
  const second = [...[1, 2, 3, 4, 5, 6, 7].map((k) => at(8, size - k)), ...[8, 7, 6, 5, 4, 3, 2, 1].map((k) => at(size - k, 8))]
  const ways = Array.from({ length: 32 }, (_, way) => {
    let rest = way << 10
    for (let i = 14; i >= 10; i--) if ((rest >> i) & 1) rest ^= 0x537 << (i - 10)
    const bits = ((way << 10) | rest) ^ 0x5412
    const off = (read: number[]) => read.reduce((n, bit, i) => n + (bit === ((bits >> (14 - i)) & 1) ? 0 : 1), 0)
    return { way, off: Math.min(off(line), off(second)) }
  }).sort((a, b) => a.off - b.off)
  if (ways[0]!.off > 3) throw new Error('Not known how it is written.')
  const level = LEVELS[ways[0]!.way >> 3]!, mask = ways[0]!.way & 7
  const parts = PARTS[level]?.[version - 1]
  if (!parts) throw new Error(`Version ${version}, level ${level}: not for this reader.`)
  // The squares that hold no word.
  const marks = version === 1 ? [] : [6, ...Array.from({ length: Math.floor(version / 7) + 1 }, (_, i, n = Math.floor(version / 7) + 1) => size - 7 - (n - 1 - i) * Math.ceil((size - 13) / n / 2) * 2)]
  const corner = (x: number, y: number) => (x < 9 && y < 9) || (x < 9 && y >= size - 8) || (x >= size - 8 && y < 9)
  const mark = (x: number, y: number) => marks.some((cx) => marks.some((cy) => Math.abs(x - cx) <= 2 && Math.abs(y - cy) <= 2 && !((cx === 6 && (cy === 6 || cy === size - 7)) || (cx === size - 7 && cy === 6))))
  const number = (x: number, y: number) => version >= 7 && ((x < 6 && y >= size - 11) || (y < 6 && x >= size - 11))
  const flips = [(x: number, y: number) => (x + y) % 2, (_: number, y: number) => y % 2, (x: number) => x % 3, (x: number, y: number) => (x + y) % 3, (x: number, y: number) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2, (x: number, y: number) => ((x * y) % 2) + ((x * y) % 3), (x: number, y: number) => (((x * y) % 2) + ((x * y) % 3)) % 2, (x: number, y: number) => (((x + y) % 2) + ((x * y) % 3)) % 2][mask]!
  const bits: number[] = []
  let up = true
  for (let right = size - 1; right > 0; right -= 2, up = !up) {
    if (right === 6) right--
    for (let k = 0; k < size; k++) for (const x of [right, right - 1]) {
      const y = up ? size - 1 - k : k
      if (x !== 6 && y !== 6 && !corner(x, y) && !mark(x, y) && !number(x, y)) bits.push(at(x, y) ^ (flips(x, y) === 0 ? 1 : 0))
    }
  }
  const words = Array.from({ length: TOTAL[version - 1]! }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((sum, bit) => sum * 2 + bit, 0))
  // Dealt out one word to each block in turn: first all data, then all that puts it right.
  const lengths = parts.flatMap(([blocks, data]) => new Array<number>(blocks!).fill(data!))
  const ecc = (words.length - lengths.reduce((a, b) => a + b, 0)) / lengths.length
  const blocks = lengths.map(() => [] as number[])
  let next = 0
  for (let i = 0; i < Math.max(...lengths); i++) lengths.forEach((length, b) => { if (i < length) blocks[b]!.push(words[next++]!) })
  for (let i = 0; i < ecc; i++) for (const block of blocks) block.push(words[next++]!)
  const mended = Math.max(...blocks.map((block) => mend(block, ecc)))
  const data = blocks.flatMap((block, b) => block.slice(0, lengths[b]))
  let read = 0
  const take = (n: number) => { let value = 0; for (; n; n--, read++) value = value * 2 + ((data[read >> 3]! >> (7 - (read & 7))) & 1); return value }
  if (take(4) !== 4) throw new Error('Not written in bytes.')
  const text = new TextDecoder().decode(Uint8Array.from({ length: take(version < 10 ? 8 : 16) }, () => take(8)))
  return { text, level, version, mended, can: Math.floor(ecc / 2) }
}

export type Grey = { data: Uint8Array; width: number; height: number }

/** A picture of it, in shades of grey, however large, dim or turned. */
export function readPicture({ data, width, height }: Grey): Read {
  // Dark is what is darker than what is round it: so light and shade over the picture do not matter.
  const sums = new Float64Array((width + 1) * (height + 1))
  for (let y = 0; y < height; y++) for (let x = 0, row = 0; x < width; x++) {
    row += data[y * width + x]!
    sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1]! + row
  }
  const round = Math.max(8, Math.round(Math.max(width, height) / 12))
  const mean = (x: number, y: number) => {
    const l = Math.max(0, x - round), r = Math.min(width, x + round + 1), t = Math.max(0, y - round), b = Math.min(height, y + round + 1), w = width + 1
    return (sums[b * w + r]! - sums[t * w + r]! - sums[b * w + l]! + sums[t * w + l]!) / ((r - l) * (b - t))
  }
  const isDark = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && data[y * width + x]! < mean(x, y) - 1
  // The corners: dark, light, dark, light, dark as 1:1:3:1:1, along the row and down through its middle.
  const cross = (x: number, y: number, dx: number, dy: number) => {
    const run = (from: number, step: number, dark: boolean) => { let n = 0; while (n < Math.max(width, height) && isDark(x + dx * (from + step * n), y + dy * (from + step * n)) === dark && inside(x + dx * (from + step * n), y + dy * (from + step * n))) n++; return n }
    if (!isDark(x, y)) return null
    const a = run(-1, -1, true), a2 = run(-1 - a, -1, false), a3 = run(-1 - a - a2, -1, true)
    const b = run(1, 1, true), b2 = run(1 + b, 1, false), b3 = run(1 + b + b2, 1, true)
    const runs = [a3, a2, a + b + 1, b2, b3], unit = runs.reduce((m, n) => m + n, 0) / 7
    return runs.every((n, i) => Math.abs(n - unit * (i === 2 ? 3 : 1)) <= unit * (i === 2 ? 1.2 : 0.75) + 0.6) ? { middle: (b - a) / 2, unit } : null
  }
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height
  const found: Array<{ x: number; y: number; unit: number; n: number }> = []
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!isDark(x, y) || isDark(x - 1, y)) continue
    let end = x
    while (isDark(end + 1, y)) end++
    const middle = Math.round((x + end) / 2), across = cross(middle, y, 1, 0), down = across && cross(middle, y, 0, 1)
    if (!across || !down || Math.abs(across.unit - down.unit) > Math.max(across.unit, down.unit) * 0.4 || Math.abs(down.middle) > across.unit) continue
    const at = { x: middle + across.middle, y: y + down.middle, unit: (across.unit + down.unit) / 2 }
    const near = found.find((f) => Math.hypot(f.x - at.x, f.y - at.y) < f.unit * 2)
    if (near) { near.x = (near.x * near.n + at.x) / (near.n + 1); near.y = (near.y * near.n + at.y) / (near.n + 1); near.unit = (near.unit * near.n + at.unit) / (near.n + 1); near.n++ } else found.push({ ...at, n: 1 })
  }
  // The three of one size that stand in a right angle with even sides.
  const best = found.sort((a, b) => b.n - a.n).slice(0, 12)
  let why: unknown = new Error(`No three corners among ${found.length}.`)
  const threes = best.flatMap((c) => best.flatMap((a) => best.map((b) => ({ c, a, b })))).filter(({ c, a, b }) => c !== a && c !== b && a !== b && (a.x - c.x) * (b.y - c.y) - (a.y - c.y) * (b.x - c.x) > 0).map((three) => {
    const { c, a, b } = three, one = Math.hypot(a.x - c.x, a.y - c.y), two = Math.hypot(b.x - c.x, b.y - c.y), units = [c.unit, a.unit, b.unit]
    const askew = Math.abs((a.x - c.x) * (b.x - c.x) + (a.y - c.y) * (b.y - c.y)) / (one * two) + Math.abs(one - two) / Math.max(one, two) + (Math.max(...units) - Math.min(...units)) / Math.max(...units)
    return { ...three, askew, squares: (one + two) / 2 / ((c.unit + a.unit + b.unit) / 3) + 7 }
  }).sort((a, b) => a.askew - b.askew).slice(0, 6)
  for (const { c, a, b, squares } of threes) {
    const likely = Math.round((squares - 17) / 4)
    for (const version of [likely, likely + 1, likely - 1, likely + 2, likely - 2]) {
      if (version < 1 || version > TOTAL.length) continue
      const size = version * 4 + 17, step = size - 7
      const shade = (x: number, y: number) => {
        const px = c.x + ((x - 3) * (a.x - c.x) + (y - 3) * (b.x - c.x)) / step, py = c.y + ((x - 3) * (a.y - c.y) + (y - 3) * (b.y - c.y)) / step
        const l = Math.max(0, Math.min(width - 2, Math.floor(px))), t = Math.max(0, Math.min(height - 2, Math.floor(py))), fx = px - l, fy = py - t
        const p = (dx: number, dy: number) => data[(t + dy) * width + l + dx]!
        return (p(0, 0) * (1 - fx) + p(1, 0) * fx) * (1 - fy) + (p(0, 1) * (1 - fx) + p(1, 1) * fx) * fy < mean(Math.round(px), Math.round(py))
      }
      try { return readSquares(Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => shade(x, y)))) } catch (e) { why = e }
    }
  }
  throw why
}
