// Two texts as one with signs at the lines, as ```diff draws it: "-" went, "+" came, three unchanged lines round each place.

const ROUND = 3, MOST = 4_000_000

export function lineDiff(before: string | null, after: string | null): string {
  const lines = (t: string | null) => { const l = t ? t.split('\n') : []; if (l.at(-1) === '') l.pop(); return l }
  const a = lines(before), b = lines(after)
  let from = 0, end = 0
  while (from < a.length && from < b.length && a[from] === b[from]) from++
  while (end < a.length - from && end < b.length - from && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  const x = a.slice(from, a.length - end), y = b.slice(from, b.length - end), w = y.length + 1
  const out: string[] = a.slice(0, from).map((l) => ` ${l}`)
  // The longest run of lines both have; of two texts too long for that all goes and all comes.
  if (x.length * y.length > MOST) out.push(...x.map((l) => `-${l}`), ...y.map((l) => `+${l}`))
  else {
    const same = new Uint32Array((x.length + 1) * w)
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) same[i * w + j] = x[i] === y[j] ? same[(i + 1) * w + j + 1]! + 1 : Math.max(same[(i + 1) * w + j]!, same[i * w + j + 1]!)
    let i = 0, j = 0
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { out.push(` ${x[i++]}`); j++ }
      else if (i < x.length && (j >= y.length || same[(i + 1) * w + j]! >= same[i * w + j + 1]!)) out.push(`-${x[i++]}`)
      else out.push(`+${y[j++]}`)
    }
  }
  out.push(...a.slice(a.length - end).map((l) => ` ${l}`))
  const near = new Uint8Array(out.length)
  out.forEach((l, i) => { if (l[0] !== ' ') near.fill(1, Math.max(0, i - ROUND), i + ROUND + 1) })
  return out.flatMap((l, i) => (near[i] ? [l] : near[i - 1] && near.indexOf(1, i) > 0 ? ['@@'] : [])).join('\n')
}
