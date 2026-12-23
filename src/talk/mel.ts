// What both models that listen are fed with: how loud each band of pitch is.

export type Band = { first: number; weights: number[] }

/** The bands of Slaney's mel scale up to half the rate, each of the same area: their first bin and weights. */
export function mel(count: number, window: number, rate: number): Band[] {
  const hz = (m: number) => (m < 15 ? (m * 200) / 3 : 1000 * Math.exp(((m - 15) * Math.log(6.4)) / 27))
  const top = 15 + (27 * Math.log(rate / 2 / 1000)) / Math.log(6.4)
  const edge = (i: number) => hz((top * i) / (count + 1))
  return Array.from({ length: count }, (_, m) => {
    const [low, mid, high] = [edge(m), edge(m + 1), edge(m + 2)]
    const weights: number[] = []
    let first = 0
    for (let bin = 0; bin <= window / 2; bin++) {
      const f = (bin * rate) / window
      const w = Math.min((f - low) / (mid - low), (high - f) / (high - mid))
      if (w <= 0) continue
      if (!weights.length) first = bin
      weights.push((w * 2) / (high - low))
    }
    return { first, weights }
  })
}

/** Fourier transform in place; the length is a power of two. */
export function spectrum(re: Float64Array, im: Float64Array) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j]!, re[i]!]
      ;[im[i], im[j]] = [im[j]!, im[i]!]
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const angle = (-2 * Math.PI) / size
    for (let k = 0; k < size / 2; k++) {
      const c = Math.cos(angle * k)
      const s = Math.sin(angle * k)
      for (let a = k; a < n; a += size) {
        const b = a + size / 2
        const x = re[b]! * c - im[b]! * s
        const y = re[b]! * s + im[b]! * c
        re[b] = re[a]! - x
        im[b] = im[a]! - y
        re[a]! += x
        im[a]! += y
      }
    }
  }
}
