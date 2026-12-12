import fs from 'node:fs/promises'
import path from 'node:path'

// The sender reports only completed copies. Compute age at request time so a
// stopped sender cannot leave a permanently green card. Never forward raw JSON.
export function replicaStatus(input: unknown, now: number) {
  const entries = input && typeof input === 'object' ? Object.entries(input) : []
  return Object.fromEntries(entries.map(([machine, point]) => {
    const cutAt = Number.isSafeInteger(point?.cutAt) && point.cutAt > 0 && point.cutAt <= now ? Number(point.cutAt) : null
    const ageSeconds = cutAt === null ? null : Math.floor((now - cutAt) / 1000)
    const v = point?.verify
    const verify = typeof v?.ok === 'boolean' && Number.isSafeInteger(v.at) && Number.isFinite(v.seconds)
      ? { ok: Boolean(v.ok), at: Number(v.at), seconds: Number(v.seconds) } : null
    const level = verify?.ok === false || ageSeconds === null || ageSeconds > 3600 ? 'red' : ageSeconds > 300 ? 'amber' : 'green'
    return [machine, { cutAt, ageSeconds, level, verify }] as const
  }))
}

export async function readReplicaStatus(root: string) {
  try {
    const text = await fs.readFile(path.join(root, 'replicas.json'), 'utf8')
    return replicaStatus(JSON.parse(text), Date.now())
  } catch {
    return undefined // A hub without an external backup monitor.
  }
}
