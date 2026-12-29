// The emoji he used last, his favourites and his skin tone, as this device keeps them.

export type Item = [emoji: string, name: string]
export const RECENT_KEY = 'emoji:recent'
export const FAVORITES_KEY = 'emoji:favorites'
export const TONE_KEY = 'emoji:tone'
export const TONES = [['', 'Default'], ['🏻', 'Light'], ['🏼', 'Medium-light'], ['🏽', 'Medium'], ['🏾', 'Medium-dark'], ['🏿', 'Dark']] as const
export const savedTone = () => {
  try {
    const tone = localStorage.getItem(TONE_KEY)
    return TONES.find(([value]) => value === tone)?.[0] ?? ''
  } catch { return '' }
}

// A single modifier goes on the person, before any joined profession or
// gender. Families and multi-person sequences don't take a single tone.
export function withTone([emoji, name]: Item, tone: string): Item {
  if (emoji === '👪' || /\u200d\p{EBase}/u.test(emoji)) return [emoji, name]
  return [emoji.replace(/^(\p{EBase})\uFE0F?/u, `$1${tone}`), name]
}
export function savedEmoji(key: string): string[] {
  try {
    const items: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(items)) return [...new Set(items.filter((e): e is string => typeof e === 'string' && e.length > 0))]
  } catch {
    // Invalid or inaccessible history must not prevent opening the picker.
  }
  return []
}
export const recentEmoji = () => savedEmoji(RECENT_KEY).slice(0, 24)
export function rememberEmoji(emoji: string) {
  const next = [emoji, ...recentEmoji().filter((e) => e !== emoji)].slice(0, 24)
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {
    // Saving recents is optional. The pick itself still goes into the draft.
  }
}
