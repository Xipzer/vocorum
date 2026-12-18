// Scheduled tasks in plain words: how often one runs ("every Monday 09:00 UTC", "once, 2 Dec
// 14:00") and when it runs next ("in 3 h"). Kimaki's routines give a cron with its zone,
// "0 9 * * 1 (UTC)", or a one-off "at <ISO time>"; the hub's own schedules a cron in local time.

import { clock, wallClock } from './time-format.ts'

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const pad = (n: number) => String(n).padStart(2, '0')
const num = (s: string | undefined) => (s !== undefined && /^\d+$/.test(s) ? Number(s) : null)
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`

/** A day and time in this device's zone: "2 Dec 14:00", in the time format chosen in Appearance. */
export const dayTime = (d: Date) => `${d.getDate()} ${d.toLocaleDateString('en-GB', { month: 'short' })} ${clock(d)}`

/** How often a schedule runs, in words; what it cannot read is given as written. `zone` is
 *  named after the time ("UTC"); empty for the device's own time. */
export function cadence(schedule: string, zone?: string): string {
  const s = schedule.trim()
  const once = /^at\s+(.+)$/.exec(s)
  if (once) {
    const d = new Date(once[1]!)
    return Number.isNaN(d.getTime()) ? s : `once, ${dayTime(d)}`
  }
  const m = /^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)(?:\s+\(([^)]+)\))?$/.exec(s)
  if (!m) return s
  const [, min, hour, dom, mon, dow] = m as unknown as string[]
  const z = zone ?? m[6] ?? 'UTC'
  const tz = z ? ` ${z}` : ''
  const mm = num(min)
  const hours = hour!.split(',').map(num)
  if (mon !== '*') return s
  const step = (f: string) => /^\*\/(\d+)$/.exec(f)?.[1]
  if (hour === '*' && dom === '*' && dow === '*') {
    if (min === '*') return 'every minute'
    if (step(min!)) return `every ${step(min!)} minutes`
    if (mm !== null) return mm === 0 ? 'every hour' : `every hour at :${pad(mm)}`
    return s
  }
  if (mm === null) return s
  if (step(hour!) && dom === '*' && dow === '*') return `every ${step(hour!)} hours at :${pad(mm)}`
  if (hours.some((h) => h === null)) return s
  const at = hours.map((h) => wallClock(h!, mm)).join(' and ') + tz
  if (dom === '*' && dow === '*') return `every day ${at}`
  if (dom !== '*' && dow === '*') {
    const d = num(dom)
    return d === null ? s : `monthly on the ${ordinal(d)} ${at}`
  }
  if (dom !== '*') return s
  const days = expand(dow!)
  if (!days) return s
  const key = [...new Set(days)].sort().join(',')
  if (key === '1,2,3,4,5') return `weekdays ${at}`
  if (key === '0,6') return `weekends ${at}`
  if (key === '0,1,2,3,4,5,6') return `every day ${at}`
  if (days.length === 1) return `every ${DAY_NAMES[days[0]!]} ${at}`
  return `every ${days.map((d) => DAY_NAMES[d]!.slice(0, 3)).join(', ')} ${at}`
}

// "1-5", "1,3,5", "0", "7" (Sunday again) as day numbers; null for anything else.
function expand(field: string): number[] | null {
  const out: number[] = []
  for (const part of field.split(',')) {
    const r = /^(\d)(?:-(\d))?$/.exec(part)
    if (!r) return null
    const a = Number(r[1])
    const b = r[2] === undefined ? a : Number(r[2])
    if (a > 7 || b > 7 || b < a) return null
    for (let d = a; d <= b; d++) out.push(d % 7)
  }
  return out
}

/** When, from now: "in 5 min", "in 3 h", "in 2 days", "now", "12 min ago". */
export function relative(ms: number, now = Date.now()): string {
  const diff = ms - now
  const a = Math.abs(diff)
  const words = a < 60_000 ? null : a < 3_600_000 ? `${Math.round(a / 60_000)} min` : a < 86_400_000 ? `${Math.round(a / 3_600_000)} h` : `${Math.round(a / 86_400_000)} ${Math.round(a / 86_400_000) === 1 ? 'day' : 'days'}`
  if (!words) return 'now'
  return diff > 0 ? `in ${words}` : `${words} ago`
}
