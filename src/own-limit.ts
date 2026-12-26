// A login's own limit: the share of its week its owner lets agents use before they go on with another login
// (docs/plan-usage.md). The hub and the page read "how much of the week" here, so both mean the same number.

/** Limits over every model of an account; any other one the provider names caps one model family. */
export const EVERY_MODEL = /^(five_hour|seven_day|\d+_hour|overage)$/

/** The one limit a login's own limit is counted on: the longest window over the whole account. */
export const theWeek = <L extends { id: string; window?: number }>(limits: readonly L[]): L | undefined =>
  limits.filter((l) => l.window && l.id !== 'overage' && EVERY_MODEL.test(l.id)).reduce<L | undefined>((most, l) => (!most || l.window! > most.window! ? l : most), undefined)

/** What is set for a login: one number for every machine, and a machine's own, which goes before it. */
export type OwnLimit = { all?: number; on?: Record<string, number> }
export const ownLimitOn = (own: OwnLimit | undefined, machine: string) => Object.entries(own?.on ?? {}).find(([m]) => m.toLowerCase() === machine.toLowerCase())?.[1] ?? own?.all
