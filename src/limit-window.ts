// A provider's limit that is told by its length alone ("720_hour", "720 hour"): how long it is, and its words.
const HOUR = 3_600_000
const hoursOf = (name: string) => Number(/^(\d+)[_ ]hour$/.exec(name)?.[1] ?? 0)

export const limitWindow = (name: string) => hoursOf(name) * HOUR || undefined
/** "5-hour limit", "Weekly limit", "30-day limit"; undefined for a limit with a name of its own. */
export function limitWords(name: string): string | undefined {
  const hours = hoursOf(name)
  if (!hours) return undefined
  return hours === 168 ? 'Weekly limit' : hours >= 48 && hours % 24 === 0 ? `${hours / 24}-day limit` : `${hours}-hour limit`
}
