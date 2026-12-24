const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [['year', 31536000], ['month', 2592000], ['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]]

/** An instant as it stands to now, "in 2 hours", "3 days ago": the same words on every clock. */
export function relativeTime(date: Date, locale?: string, now = Date.now()): string {
  const diff = (date.getTime() - now) / 1000
  const [unit, size] = UNITS.find(([, s]) => Math.abs(diff) >= s) ?? ['second', 1]
  return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(Math.round(diff / size), unit)
}

/** The instant of a `<t:…>` stamp, the same range for the chat, its lists and an alert; null outside it: the tag stays text,
 *  never an invalid Date for Intl or toISOString. */
export function timestampDate(seconds: string) {
  const date = new Date(Number(seconds) * 1000)
  return Number.isFinite(date.getTime()) ? date : null
}

/** `text` with its `<t:…>` stamps said from now, for words that leave without the reader's clock: an alert. An instant told
 *  twice in a row, `<t:9:R>, at <t:9:f>`, is said once. */
export const relativeTimes = (text: string, now = Date.now()) => text
  .replace(/(<t:(-?\d+)(?::[tTdDfFR])?>)(?:, (?:at )?<t:\2(?::[tTdDfFR])?>| \(<t:\2(?::[tTdDfFR])?>\))/g, '$1')
  .replace(/<t:(-?\d+)(?::[tTdDfFR])?>/g, (tag, s: string) => {
    const date = timestampDate(s)
    return date ? relativeTime(date, 'en', now) : tag
  })
