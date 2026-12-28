// The colours of an agent at work and of what waits for him: a pair he picked, saved on this device, or
// null, the usual pink and amber (01-tokens-base.css). /theme.js sets it before the first paint.
export const ACTIVITY_PAIRS = { 'pink-blurple': 'Pink and blurple', 'blurple-pink': 'Blurple and pink', 'pink-cyan': 'Pink and cyan' } as const
export type ActivityPair = keyof typeof ACTIVITY_PAIRS
const KEY = 'activityColours'

export function savedActivityPair(): ActivityPair | null {
  const saved = localStorage.getItem(KEY)
  return saved && saved in ACTIVITY_PAIRS ? (saved as ActivityPair) : null
}

export function saveActivityPair(value: ActivityPair | null) {
  if (value) localStorage.setItem(KEY, value)
  else localStorage.removeItem(KEY)
  if (value) document.documentElement.dataset['activity'] = value
  else delete document.documentElement.dataset['activity']
}
