// The hub's new versions as a change log: one entry per day, newest first, each with the
// lines people read: its news. Where nobody wrote any (an older hub, a fork): its "- " notes, else its title.
import type { News, Release } from '../../src/release-types.ts'

type Line = News & { id: string }
export type ChangeDay = { key: string; label: string; lines: Line[] }

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export function changeDays(releases: Release[]): ChangeDay[] {
  const days: ChangeDay[] = []
  const sorted = [...releases].sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
  for (const r of sorted) {
    const date = new Date(r.date)
    const key = dayKey(date)
    let day = days.at(-1)
    if (day?.key !== key) days.push((day = { key, label: date.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }), lines: [] }))
    const news: News[] = r.news ?? (r.notes.length ? r.notes : [r.title]).map((text) => ({ text }))
    news.forEach((line, i) => day.lines.push({ ...line, id: `${r.commit}:${i}` }))
  }
  return days.filter((day) => day.lines.length)
}

/** What the hub offers and what the signed desktop app does, as one list: both can describe the same release. One copy of a
 *  note is kept, with the most recent changes first. The app's notes stay plain text. */
export function changesOf(releases: Release[], app: { version: string; notes?: string } | null): ChangeDay[] {
  const days = changeDays(releases)
  if (app?.notes) days.push({
    key: 'desktop', label: `Version ${app.version}`,
    lines: app.notes.split('\n').map((text, i) => ({ id: String(i), text: text.trim().replace(/^- /, '') })),
  })
  const seen = new Set<string>()
  for (const day of days) day.lines = day.lines.filter(line => {
    const key = line.text.trim().toLowerCase()
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
  return days.filter(day => day.lines.length)
}

/** The `count` lines that matter most, then the newest. */
export function topLines(days: ChangeDay[], count: number): Line[] {
  const lines = days.flatMap((day) => day.lines)
  return [...lines.filter((line) => line.top), ...lines.filter((line) => !line.top)].slice(0, count)
}
