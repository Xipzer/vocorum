import fs from 'node:fs/promises'
import path from 'node:path'
import { checkedProof, checkedStop, replicaLevel } from './replica-health.ts'

const UNIT = /^[A-Za-z0-9@._:-]{1,200}\.service$/

// The sender reports only completed copies. Compute age at request time so a
// stopped sender cannot leave a permanently green card. Never forward raw JSON.
export function replicaStatus(input: unknown, now: number) {
  const entries = input && typeof input === 'object' ? Object.entries(input) : []
  return Object.fromEntries(entries.map(([machine, point]) => {
    const cutAt = Number.isSafeInteger(point?.cutAt) && point.cutAt > 0 && point.cutAt <= now ? Number(point.cutAt) : null
    const ageSeconds = cutAt === null ? null : Math.floor((now - cutAt) / 1000)
    const v = point?.verify
    const verify = checkedProof(v, now, cutAt !== null)
    const stopped = checkedStop(point?.stopped, point?.limit)
    const unit = typeof point?.unit === 'string' && UNIT.test(point.unit) ? point.unit : null
    const level = replicaLevel(ageSeconds, v?.ok === false, stopped)
    return [machine, { cutAt, ageSeconds, level, verify, ...(stopped && { stopped }), ...(unit && { unit }) }] as const
  }))
}

export async function readReplicaStatus(root: string, now = Date.now()) {
  try {
    const text = await fs.readFile(path.join(root, 'replicas.json'), 'utf8')
    return replicaStatus(JSON.parse(text), now)
  } catch {
    return undefined // A hub without an external backup monitor.
  }
}
