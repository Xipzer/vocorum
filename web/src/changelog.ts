// The hub's new versions as a change log: one entry per day, newest first, each with the
// lines people read. A release's own "- " notes are its lines; without them, its title.

// A hub release as api.ts has it (HubRelease); spelt out so the tests can load this file alone.
type Release = { commit: string; date: string; title: string; notes: string[] }

export type ChangeDay = { key: string; label: string; lines: Array<{ id: string; text: string }> }

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export function changeDays(releases: Release[]): ChangeDay[] {
  const days: ChangeDay[] = []
  const sorted = [...releases].sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
  for (const r of sorted) {
    const date = new Date(r.date)
    const key = dayKey(date)
    let day = days.at(-1)
    if (day?.key !== key) days.push((day = { key, label: date.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }), lines: [] }))
    const texts = r.notes.length ? r.notes : [r.title]
    texts.forEach((text, i) => day.lines.push({ id: `${r.commit}:${i}`, text }))
  }
  return days
}

// The first `count` lines, the days they fall in kept whole as headings.
export function firstLines(days: ChangeDay[], count: number): ChangeDay[] {
  const kept: ChangeDay[] = []
  for (const day of days) {
    if (count <= 0) break
    kept.push({ ...day, lines: day.lines.slice(0, count) })
    count -= day.lines.length
  }
  return kept
}
