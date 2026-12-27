/** A length of time, as Kimaki's closing line writes it: "58s", "2m 4s", "1h 35m", "3d 18h". `least: 'minute'`: with no
 *  seconds in it ("1m", "38m"), for one that is not watched second by second. Cut, never rounded, as every age; what is still left of one is rounded up (timeLeft, web/src/time-format.ts). */
export function duration(ms: number, least: 'second' | 'minute' = 'second'): string {
  const two = (whole: number, part: number, big: string, small: string) => `${whole}${big}${part ? ` ${part}${small}` : ''}`
  if (least === 'second') {
    const s = Math.max(0, Math.floor(ms / 1000))
    if (s < 60) return `${s}s`
    if (s < 3600) return two(Math.floor(s / 60), s % 60, 'm', 's')
  }
  const m = Math.max(least === 'minute' ? 1 : 0, Math.floor(ms / 60_000))
  if (m < 60) return `${m}m`
  if (m < 24 * 60) return two(Math.floor(m / 60), m % 60, 'h', 'm')
  const h = Math.floor(m / 60)
  return two(Math.floor(h / 24), h % 24, 'd', 'h')
}
