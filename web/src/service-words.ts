// How Services says an amount of memory and a length of time.

export const room = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`

/** How long, in one unit: "4 days". */
export function lasted(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000))
  const [n, word] = s < 60 ? [s, 'second'] : s < 3600 ? [Math.round(s / 60), 'minute'] : s < 86_400 ? [Math.round(s / 3600), 'hour'] : [Math.round(s / 86_400), 'day']
  return `${n} ${word}${n === 1 ? '' : 's'}`
}
