// Reminders and scheduled messages: a short menu of times, a picker for any other, how a
// time reads, and repeats (the hub runs them in UTC; people pick them in local time).

import { because, failureText } from './failure.ts'
import { api, toReminder, type Reminder } from './api.ts'
import { hubNow } from './hub-clock.ts'
import type { SheetAt, SheetSpec } from './Sheet.tsx'
import { store } from './store.ts'
import { clock } from './text.ts'
import { dayMonth, formatted } from './time-format.ts'

const at9 = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9, 0, 0, 0)
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes())

// "15:40", "Tomorrow 09:00", "Mon 09:00", "3 Dec 09:00": the time a reminder is for.
export function remindTime(ms: number, now = hubNow()): string {
  const d = new Date(ms)
  const time = clock(d)
  const today = new Date(now)
  const days = Math.round((at9(d).getTime() - at9(today).getTime()) / 86_400_000)
  if (days === 0) return time
  if (days === 1) return `Tomorrow ${time}`
  if (days === -1) return `Yesterday ${time}`
  if (days > 1 && days < 7) return `${formatted(d, 'weekday')} ${time}`
  return `${dayMonth(d, now)} ${time}`
}

/** The same inside a sentence of the app: "Reminder set for tomorrow 09:00." */
export const remindSaid = (ms: number, now?: number) => remindTime(ms, now).replace(/^(Tomorrow|Yesterday)/, (day) => day.toLowerCase())

export function remindOptions(now = new Date(hubNow())): { label: string; at: number }[] {
  const tomorrow = at9(addDays(now, 1))
  const monday = at9(addDays(now, ((8 - now.getDay()) % 7) || 7))
  return [
    { label: 'In 20 Minutes', at: now.getTime() + 20 * 60_000 },
    { label: 'In 1 Hour', at: now.getTime() + 60 * 60_000 },
    { label: 'In 3 Hours', at: now.getTime() + 3 * 60 * 60_000 },
    { label: 'Tomorrow', at: tomorrow.getTime() },
    { label: 'Next Week', at: monday.getTime() },
    // On a Sunday next week is tomorrow: one item for that time.
  ].filter((o, i, all) => all.findIndex((x) => remindTime(x.at) === remindTime(o.at)) === i)
}

// The menu: pick a time; for an existing reminder it moves (snooze), else one is made.
export function remindSheet(at: SheetAt, target: ({ channelId: string; messageId?: string } | { reminder: Reminder; move: (when: number) => unknown }) & { current?: () => boolean }, onError: (text: string) => void, onDone?: (r: Reminder) => void): SheetSpec {
  // Later on a fired reminder snoozes the same one.
  const viewer = store.viewerGuard()
  const current = () => viewer() && (target.current?.() ?? true)
  const set = (when: number) => {
    if (!current()) return
    if ('reminder' in target) {
      target.move(when)
      return
    }
    void api.remind({ channel_id: target.channelId, ...(target.messageId && { message_id: target.messageId }), at: when })
      .then((s) => {
        if (!current()) return
        const r = toReminder(s)
        store.upsertReminder(r)
        onDone?.(r)
      })
      .catch((e: Error) => { if (current()) onError(because('The reminder was not set.', e)) })
  }
  return {
    at,
    title: 'reminder' in target ? 'Remind me again' : 'Remind me',
    // "Tomorrow" says only its hour under it; the rest say the time they land on.
  groups: [remindOptions().map((o) => ({ label: o.label, sub: remindTime(o.at).replace(/^Tomorrow /, ''), icon: 'bell' as const, run: () => set(o.at) }))],
  }
}

export const isDue = (r: Reminder) => r.due

export type Repeat = 'once' | 'daily' | 'weekdays' | 'weekly'

// The cron for a local time that repeats, in the person's own hours and days: it is sent with
// their time zone, so it keeps its hour when the clocks change.
export function cronFor(local: Date, repeat: Exclude<Repeat, 'once'>): string {
  const days = repeat === 'daily' ? '*' : repeat === 'weekly' ? local.getDay() : '1,2,3,4,5'
  return `${local.getMinutes()} ${local.getHours()} * * ${days}`
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
// A repeat in words, in local time: "Every day at 09:00", "Weekdays at 09:00", "Mondays at 09:00".
export function cronLabel(cron: string, nextAt: number | null): string {
  const [m, h, dom, mon, dow] = cron.split(/\s+/)
  if (!nextAt || dom !== '*' || mon !== '*' || !/^\d+$/.test(m ?? '') || !/^\d+$/.test(h ?? '')) return `Repeats (${cron})`
  const next = new Date(nextAt)
  const time = clock(next)
  if (dow === '*') return `Every day at ${time}`
  const days = (dow ?? '').split(',')
  if (days.length === 5) return `Weekdays at ${time}`
  if (days.length === 1) return `${DAYS[next.getDay()]}s at ${time}`
  return `Repeats (${cron})`
}

// The picker for any other time, opened from a menu; the host lives in the app shell.
// choice: the message goes to a thread whose agent may be working when it is due, and the thread
// can queue it: the dialog asks which (busy-contract.ts).
export type WhenSpec = { title: string; action: string; repeat: boolean; choice?: boolean; onPick: (when: ({ at: number } | { cron: string; at: number }) & { delivery?: 'queue' }) => Promise<void> }
export const whenPicker: { open?: (spec: WhenSpec) => void } = {}

// When a message is to go: the box's Send held, and one in Scheduled that could not be sent.
export function timesSheet(at: SheetAt, { now, repeat = false, choice, pick, onError }: { now?: () => void; repeat?: boolean; choice?: boolean; pick: WhenSpec['onPick']; onError: (text: string) => void }): SheetSpec {
  const today = new Date(hubNow())
  const nine = (days: number) => at9(addDays(today, days)).getTime()
  const options = [
    { label: 'In 1 Hour', at: today.getTime() + 3_600_000 },
    { label: 'Tomorrow', at: nine(1) },
    { label: 'Next Week', at: nine(((8 - today.getDay()) % 7) || 7) },
  ]
  return {
    at,
    title: 'Schedule message',
    groups: [
      ...(now ? [[{ label: 'Send Now', icon: 'send' as const, run: now }]] : []),
      options.map((o) => ({ label: o.label, sub: remindTime(o.at).replace(/^Tomorrow /, ''), icon: 'clock' as const, run: () => void pick({ at: o.at }).catch((e: Error) => onError(failureText(e))) })),
      [{ label: 'Pick a Time', icon: 'pencil', leads: true, run: () => whenPicker.open?.({ title: 'Schedule message', action: 'Schedule', repeat, choice, onPick: pick }) }],
    ],
  }
}
