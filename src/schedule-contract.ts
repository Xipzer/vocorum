export type ScheduleKind = 'message' | 'reminder'
export type ScheduledFile = { id: string; filename: string; description?: string }
export type Schedule = {
  id: string
  user_id: string
  kind: ScheduleKind
  channel_id: string
  /** What a reminder is about; of a message, the one it answers. */
  message_id: string | null
  /** That answer does not mention who wrote it: the @ beside the reply was off. */
  ping?: false
  content: string
  /** The IANA time zone the cron is read in; null is UTC. */
  zone: string | null
  /** Discord's message flags the message is sent with; only SuppressNotifications (@silent) is kept. */
  flags: number
  /** queue or fork: checked again when it is sent, and refused then rather than sent as an interrupt. */
  delivery: 'queue' | 'fork' | null
  /** The files it is sent with, in order; left out when there are none. */
  files?: ScheduledFile[]
  /** The model the thread it begins runs on; left out for the channel's own. */
  start?: { model: string; variant?: string }
  cron: string | null
  next_at: number | null
  status: 'pending' | 'done' | 'failed' | 'cancelled'
  last_run_at: number | null
  last_result: string | null
  created_at: number
}

// --- cron (minute hour day-of-month month day-of-week; UTC like Kimaki routines, or in a time zone)

// Day of week 0-7, where 7 is Sunday again.
const FIELDS: Array<[min: number, max: number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]]

export function parseCron(expression: string): Array<Set<number>> | null {
  const parts = expression.trim().split(/\s+/)
  if (parts.length !== 5) return null
  const sets: Array<Set<number>> = []
  for (const [index, part] of parts.entries()) {
    const [min, max] = FIELDS[index]!
    const set = new Set<number>()
    for (const item of part.split(',')) {
      const m = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(item)
      if (!m) return null
      const start = m[1] === '*' ? min : Number(m[1])
      const end = m[2] !== undefined ? Number(m[2]) : m[1] === '*' || m[3] !== undefined ? max : start
      const step = m[3] !== undefined ? Number(m[3]) : 1
      if (start < min || end > max || start > end || step < 1) return null
      for (let v = start; v <= end; v += step) set.add(index === 4 && v === 7 ? 0 : v)
    }
    sets.push(set)
  }
  return sets
}

const CLOCKS = new Map<string, Intl.DateTimeFormat>()

// A zone's wall clock at an instant, as the UTC timestamp that reads the same. Throws on an unknown zone.
function wallClock(at: number, zone: string) {
  let clock = CLOCKS.get(zone)
  // A name counts in any mix of capitals, and one asked for comes from outside.
  if (!clock && CLOCKS.size >= 500) CLOCKS.clear()
  if (!clock) CLOCKS.set(zone, (clock = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })))
  const part = Object.fromEntries(clock.formatToParts(at).map((p) => [p.type, Number(p.value)]))
  return Date.UTC(part['year']!, part['month']! - 1, part['day'], part['hour'], part['minute'], part['second'])
}

export function knownZone(zone: string) {
  try {
    wallClock(0, zone)
    return true
  } catch {
    return false
  }
}

/** The instant at which the zone's clock reads `wall`, a time written as if it were UTC. One the clocks skip runs an hour on, one they repeat is the first. */
export function instantAt(wall: number, zone: string) {
  // The instants that could read it, by the zone's offset a day before and a day after: the earlier one that does, or
  // for a skipped time the one by the old offset.
  const [before, later] = [-86_400_000, 86_400_000].map((d) => wall - (wallClock(wall + d, zone) - (wall + d))) as [number, number]
  return [before, later].filter((c) => wallClock(c, zone) === wall).sort((x, y) => x - y)[0] ?? before
}

// The first minute strictly after `after` that the expression matches, on the zone's clock when
// one is given. A local time the clocks skip runs an hour on; one they repeat runs once.
export function nextCron(expression: string, after: number, zone?: string | null): number | null {
  if (!zone) return nextMatch(expression, after)
  // Inside a repeated stretch every match up to its end has already run: at most a few hours of minutes.
  for (let wall = wallClock(after, zone), tries = 0; tries < 240; tries++) {
    const match = nextMatch(expression, wall)
    if (match === null) return null
    const at = instantAt(match, zone)
    if (at > after) return at
    wall = match
  }
  return null
}

function nextMatch(expression: string, after: number): number | null {
  const sets = parseCron(expression)
  if (!sets) return null
  const [minutes, hours, days, months, weekdays] = sets as [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>]
  const anyDay = days.size === 31
  const anyWeekday = [0, 1, 2, 3, 4, 5, 6].every((d) => weekdays.has(d))
  const t = new Date(Math.floor(after / 60_000) * 60_000 + 60_000)
  // Within five years: an impossible date (30 February) ends the search quickly.
  const limit = after + 5 * 366 * 86_400_000
  for (let i = 0; i < 366 * 24 * 60 && t.getTime() <= limit; i++) {
    if (!months.has(t.getUTCMonth() + 1)) {
      t.setUTCMonth(t.getUTCMonth() + 1, 1)
      t.setUTCHours(0, 0, 0, 0)
      continue
    }
    // Like cron: with both day fields restricted, either one matching is enough.
    const dayOk = anyDay && anyWeekday ? true : anyDay ? weekdays.has(t.getUTCDay()) : anyWeekday ? days.has(t.getUTCDate()) : days.has(t.getUTCDate()) || weekdays.has(t.getUTCDay())
    if (!dayOk) {
      t.setUTCDate(t.getUTCDate() + 1)
      t.setUTCHours(0, 0, 0, 0)
      continue
    }
    if (!hours.has(t.getUTCHours())) {
      t.setUTCHours(t.getUTCHours() + 1, 0, 0, 0)
      continue
    }
    if (minutes.has(t.getUTCMinutes())) return t.getTime()
    t.setTime(t.getTime() + 60_000)
  }
  return null
}
