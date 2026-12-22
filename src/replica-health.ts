// Why a sender makes no copies now: switched off on purpose, our own size limit of the archive (which
// ends it), or, while it goes on trying, a disk without room at the other end, a computer that does
// not answer, or a fault on this one.
const REASONS = ['off', 'disk', 'away', 'failed'] as const
export type Stopped = { why: (typeof REASONS)[number] } | { why: 'limit'; bytes: number }

export function checkedStop(why: unknown, bytes: unknown): Stopped | null {
  const reason = REASONS.find((r) => r === why)
  if (reason) return { why: reason }
  return why === 'limit' && Number.isSafeInteger(bytes) && Number(bytes) > 0 ? { why, bytes: Number(bytes) } : null
}

export function replicaLevel(seconds: number | null, failed: boolean, stopped: Stopped | null = null) {
  if (stopped?.why === 'off') return 'off'
  if (failed || stopped?.why === 'limit' || seconds === null || seconds > 3600) return 'red'
  return stopped || seconds > 300 ? 'amber' : 'green'
}

type Proof = { ok: boolean; at: number; seconds: number }

export function checkedProof(proof: Proof | null | undefined, latest: number, hasCopy: boolean): Proof | null {
  if (!proof || typeof proof.ok !== 'boolean' || (proof.ok && !hasCopy)) return null
  if (!Number.isSafeInteger(proof.at) || proof.at <= 0 || proof.at > latest) return null
  if (!Number.isFinite(proof.seconds) || proof.seconds < 0) return null
  return { ok: proof.ok, at: proof.at, seconds: proof.seconds }
}

type Copy = {
  cutAt: number | null
  ageSeconds: number | null
  level: ReturnType<typeof replicaLevel>
  verify: Proof | null
  stopped?: Stopped
  /** The service that makes it, whose threads look after it. */
  unit?: string
}
type Sample = Copy & { received: number }
export type ReplicaReports = Record<string, Copy>
export type ReplicaSamples = Record<string, Sample>

const HOUR = 3600, DAY = 86_400
/** What is wrong with a copy, or null. One switched off on purpose is not a fault. A machine that is off cannot take a
 *  copy: it has a day before its copy counts as old. */
export function copyTrouble({ verify, stopped }: Pick<Copy, 'verify' | 'stopped'>, seconds: number | null, online: boolean): 'stopped' | 'old' | 'unproven' | 'none' | null {
  if (stopped?.why === 'off') return null
  if (stopped?.why === 'limit') return 'stopped'
  if (seconds === null) return 'none'
  if (seconds > (online ? HOUR : DAY)) return 'old'
  return verify?.ok === false ? 'unproven' : null
}

// Start with the hub's age. Only elapsed time comes from the client, so changing
// the device clock or reopening Services can't make a stopped copy look fresh.
export function replicaAge(copy: Sample, now: number) {
  return copy.ageSeconds === null ? null : copy.ageSeconds + Math.floor(Math.max(0, now - copy.received) / 1000)
}

// Cuts and restore results arrive independently. A new cut isn't evidence of a
// successful restore. Resolve proof by its own time, with failure winning ties.
export function sampleReplicas(previous: ReplicaSamples | undefined, reports: ReplicaReports | undefined, now: number): ReplicaSamples | undefined {
  if (!reports) return undefined
  return Object.fromEntries(Object.entries(reports).map(([name, report]) => {
    const last = previous?.[name]
    const { cutAt, ageSeconds, stopped, unit } = report
    // Older hubs also round age down to seconds. The end of that second is
    // the latest credible proof time, regardless of the device wall clock.
    const observed = cutAt !== null && ageSeconds !== null ? cutAt + ageSeconds * 1000 + 999 : null
    let verify = checkedProof(report.verify, observed ?? Infinity, observed !== null)
    const prior = last?.verify
    if (prior && verify && prior.at > verify.at) verify = prior
    if (prior?.ok === false && (!verify || prior.at === verify.at)) verify = prior
    // Replaying the same or an older cut must not reset time spent offline.
    // An explicit missing copy, however, always replaces the last observation.
    const elapsed = last ? replicaAge(last, now) : null
    const keepClock = last && last.cutAt !== null && cutAt !== null && last.cutAt >= cutAt &&
      elapsed !== null && ageSeconds !== null && elapsed >= ageSeconds
    const clock = keepClock ? last : { cutAt, ageSeconds: observed === null ? null : ageSeconds, received: now }
    const level = replicaLevel(keepClock ? elapsed : clock.ageSeconds, verify?.ok === false || (!verify && report.level === 'red'), stopped)
    return [name, { ...clock, verify, level, stopped, unit }]
  }))
}
