import { expect, test } from 'vitest'
import { replicaStatus } from '../src/replica-status.ts'
import { replicaAge, sampleReplicas } from '../src/replica-health.ts'

test('age continues advancing when a replica stops reporting and a failed restore overrides freshness', () => {
  const cutAt = 1700000000000
  const data = { spare: { cutAt, secret: 'never returned' }, cold: { cutAt, verify: { ok: false, at: cutAt, seconds: 5 } } }
  expect(replicaStatus(data, cutAt + 300000)['spare']).toEqual({ cutAt, ageSeconds: 300, level: 'green', verify: null })
  expect(replicaStatus(data, cutAt + 301000)['spare']?.level).toBe('amber')
  expect(replicaStatus(data, cutAt + 3601000)['spare']?.level).toBe('red')
  expect(replicaStatus(data, cutAt)['cold']?.level).toBe('red')
  expect(replicaStatus({ cold: { cutAt: null } }, cutAt)['cold']?.level).toBe('red')
})

test('a missing or future cut cannot claim a successful restore; proof uses the hub clock', () => {
  const now = 1700000000000
  const verify = { ok: true, at: now, seconds: 3 }
  for (const cutAt of [null, 0, now + 1]) {
    expect(replicaStatus({ copy: { cutAt, verify } }, now)['copy']).toEqual({ cutAt: null, ageSeconds: null, level: 'red', verify: null })
  }
  for (const invalid of [{ at: now + 1 }, { at: 0 }, { seconds: -1 }]) {
    expect(replicaStatus({ copy: { cutAt: now, verify: { ...verify, ...invalid } } }, now)['copy']?.verify).toBeNull()
  }
  expect(replicaStatus({ copy: { cutAt: now - 3600000, verify } }, now)['copy']?.level).toBe('amber')
})

test('repeated copies never rewind age; a lost or clock-skewed proof cannot clear failure', () => {
  const cutAt = 1700000000000
  const fail = { ok: false, at: cutAt, seconds: 3 }
  const initial = { cutAt, ageSeconds: 25, level: 'red' as const, verify: fail }
  const snapshot = sampleReplicas(undefined, { spare: initial }, 500)
  for (const verify of [null, { ...fail, ok: true, at: cutAt + 86400000 }]) {
    const replay = sampleReplicas(snapshot, { spare: { ...initial, ageSeconds: 2, level: 'green', verify } }, 100500)!
    expect(replicaAge(replay['spare']!, 102500)).toBe(127)
    expect(replay['spare']!.verify).toEqual(fail)
  }
  const delayed = { ...initial, cutAt: cutAt - 1000, ageSeconds: 1, verify: { ok: true, at: cutAt - 1, seconds: 4 } }
  const replay = sampleReplicas(snapshot, { spare: delayed }, 100500)!
  expect(replay['spare']).toMatchObject({ cutAt, verify: fail, level: 'red' })
  const missing = { ...delayed, cutAt: null, ageSeconds: null }
  expect(sampleReplicas(replay, { spare: missing }, 100600)?.['spare']).toMatchObject({ cutAt: null, ageSeconds: null, level: 'red' })
  expect(sampleReplicas(snapshot, undefined, 100500)).toBeUndefined()
})
