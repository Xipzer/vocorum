// Access describes a route, not a promise about this account's remaining allowance.
export type Offer = { name: string; value: string | number; released?: number; access?: 'plan' | 'api' | 'unknown' }

// Said only when known: the same grey "Access unknown" under every model of a list said nothing.
export function accessName(m: Offer) {
  if (m.access === 'plan') return 'Plan'
  if (m.access === 'api') return 'API only'
  return undefined
}

// Old bots supply only the canonical id. Order comparable version numbers
// numerically (6.10 follows 6.9), but never infer access from the name.
function version(m: Offer) {
  const match = String(m.value).match(/^(?:openai\/gpt-|anthropic\/claude-(?:[a-z]+-)?)(\d{1,2})(?:[.-](\d{1,2})(?=-|$))?\b/i)
  return match ? Number(match[1]) * 100 + Number(match[2] || 0) : 0
}

export function frequent(history: string[]) {
  const counts = new Map<string, number>()
  for (const value of history) counts.set(value, (counts.get(value) ?? 0) + 1)
  return [...counts].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([value]) => value)
}

export function orderModels<T extends Offer>(offers: T[], favourites: string[], current?: string) {
  const priority = (m: T) => {
    if (current === m.value) return -10
    if (m.access === 'api') return 2
    const rank = favourites.indexOf(String(m.value))
    return rank >= 0 ? rank - 5 : m.access === 'plan' ? 0 : 1
  }
  const date = (m: T) => Number.isFinite(m.released) ? m.released! : 0
  return offers.slice().sort((a, b) => priority(a) - priority(b) || date(b) - date(a) || version(b) - version(a))
}
