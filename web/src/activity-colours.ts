// The colours of an agent at work and of what waits for him: a pair he picked, saved on this device, or
// null, the usual one (01-tokens-base.css). /theme.js sets it before the first paint.
import { fromOtherWindow } from './other-window.ts'

/** In the order they are offered: an agent at work, then what waits for him. */
export const ACTIVITY_PAIRS = ['pink-orange', 'blurple-orange', 'cyan-orange', 'pink-blurple', 'pink-cyan', 'blurple-pink', 'blurple-cyan', 'cyan-blurple'] as const
export type ActivityPair = (typeof ACTIVITY_PAIRS)[number]
const KEY = 'activityColours'

/** With nothing picked. Beside a pink accent an agent at work is cyan, so the two never read as one (accent.ts). */
export const usualPair = (accent: string): ActivityPair => (accent === 'pink' ? 'cyan-orange' : 'pink-orange')
/** Its two colours as words, an agent at work first. */
export const pairWords = (pair: ActivityPair) => {
  const [work, waits] = pair.split('-') as [string, string]
  return { work: `${work[0]!.toUpperCase()}${work.slice(1)}`, waits }
}

export function savedActivityPair(): ActivityPair | null {
  const saved = localStorage.getItem(KEY)
  return ACTIVITY_PAIRS.find((pair) => pair === saved) ?? null
}

export function saveActivityPair(value: ActivityPair | null) {
  if (value) localStorage.setItem(KEY, value)
  else localStorage.removeItem(KEY)
  apply(value)
}
function apply(value: ActivityPair | null) {
  if (value) document.documentElement.dataset['activity'] = value
  else delete document.documentElement.dataset['activity']
}
fromOtherWindow([KEY], () => apply(savedActivityPair()))
