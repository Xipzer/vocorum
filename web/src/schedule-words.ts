// Scheduled tasks in plain words: how often one runs ("Mondays at 09:00", "Once, 2 Dec 14:00") and
// when it runs next ("in 3 h"), in the time of this device. Kimaki's routines give a cron with its
// zone, "0 9 * * 1 (UTC)", or a one-off "at <ISO time>"; the hub's own schedules a cron in local time.

import { clock, wallClock } from './time-format.ts'

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const pad = (n: number) => String(n).padStart(2, '0')
const num = (s: string | undefined) => (s !== undefined && /^\d+$/.test(s) ? Number(s) : null)
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`

/** A day and time in this device's zone: "2 Dec 14:00", in the time format chosen in Appearance. */
export const dayTime = (d: Date) => `${d.getDate()} ${d.toLocaleDateString('en-GB', { month: 'short' })} ${clock(d)}`

/** Minutes the clock of `zone` is ahead of UTC at `at`; null for a zone nobody knows. */
function ahead(zone: string | undefined, at: Date): number | null {
  try {
    const part = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(at).map((p) => [p.type, Number(p.value)]))
    return Math.round(Date.UTC(part['year']!, part['month']! - 1, part['day'], part['hour'], part['minute']) / 60_000) - Math.floor(at.getTime() / 60_000)
  } catch { return null }
}

/** How often a schedule runs, in words; what it cannot read is given as written. Its hours are those of
 *  `zone` (or the zone it names, else UTC; empty for the device's own) and are said in the device's time,
 *  as that is at `at`: its next run, for the hour changes with summer time. */
export function cadence(schedule: string, zone?: string, at = Date.now()): string {
  const s = schedule.trim()
  const once = /^at\s+(.+)$/.exec(s)
  if (once) {
    const d = new Date(once[1]!)
    return Number.isNaN(d.getTime()) ? s : `Once, ${dayTime(d)}`
  }
  const m = /^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)(?:\s+\(([^)]+)\))?$/.exec(s)
  if (!m) return s
  const [, min, hour, dom, mon, dow] = m as unknown as string[]
  const z = zone ?? m[6] ?? 'UTC', there = z ? ahead(z, new Date(at)) : 0
  // A zone it does not know keeps its own hours, and its name after them.
  const shift = z && there !== null ? ahead(undefined, new Date(at))! - there : 0
  const tz = there === null ? ` ${z}` : ''
  const mm = num(min)
  const hours = hour!.split(',').map(num)
  if (mon !== '*') return s
  const step = (f: string) => /^\*\/(\d+)$/.exec(f)?.[1]
  const past = pad(((((mm ?? 0) + shift) % 60) + 60) % 60)
  if (hour === '*' && dom === '*' && dow === '*') {
    if (min === '*') return 'Every minute'
    if (step(min!)) return `Every ${step(min!)} minutes`
    if (mm !== null) return past === '00' ? 'Every hour' : `Every hour at :${past}`
    return s
  }
  if (mm === null) return s
  if (step(hour!) && dom === '*' && dow === '*') return `Every ${step(hour!)} hours at :${past}`
  if (hours.some((h) => h === null)) return s
  const times = hours.map((h) => h! * 60 + mm + shift), over = times.map((t) => Math.floor(t / 1440))
  const daily = dom === '*' && dow === '*'
  // Hours that fall on two different days here have no one day to name.
  if (!daily && over.some((d) => d !== over[0])) return s
  const day = over[0]!
  const clocks = times.map((t) => ((t % 1440) + 1440) % 1440).sort((a, b) => a - b).map((t) => wallClock(Math.floor(t / 60), t % 60)).join(' and ') + tz
  if (daily) return `Every day at ${clocks}`
  if (dom !== '*' && dow === '*') {
    const d = num(dom)
    // The day before the 1st, or after the 28th, is another one from month to month.
    if (d === null || (day < 0 && d === 1) || (day > 0 && d > 27)) return s
    return `Monthly on the ${ordinal(d + day)} at ${clocks}`
  }
  if (dom !== '*') return s
  const days = expand(dow!)?.map((d) => (d + day + 7) % 7)
  if (!days) return s
  const key = [...new Set(days)].sort().join(',')
  if (key === '1,2,3,4,5') return `Weekdays at ${clocks}`
  if (key === '0,6') return `Weekends at ${clocks}`
  if (key === '0,1,2,3,4,5,6') return `Every day at ${clocks}`
  if (days.length === 1) return `${DAY_NAMES[days[0]!]}s at ${clocks}`
  return `${days.map((d) => DAY_NAMES[d]!.slice(0, 3)).join(', ')} at ${clocks}`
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
