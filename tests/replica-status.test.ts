import { expect, test } from 'vitest'
import { replicaStatus } from '../src/replica-status.ts'
import { copyTrouble, replicaAge, sampleReplicas } from '../src/replica-health.ts'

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

test('a copy that is switched off, over our limit or waiting for a disk says so, in its own colour', () => {
  const now = 1700000000000, days = now - 9 * 86400000
  const status = (point: object) => replicaStatus({ mac: point }, now)['mac']!
  expect(status({ cutAt: days, stopped: 'off' })).toMatchObject({ level: 'off', stopped: { why: 'off' }, cutAt: days })
  expect(status({ cutAt: now, stopped: 'limit', limit: 11500000000 })).toMatchObject({ level: 'red', stopped: { why: 'limit', bytes: 11500000000 } })
  // A disk without room is asked again: worse only once the copy has grown old.
  expect(status({ cutAt: now - 1000, stopped: 'disk' }).level).toBe('amber')
  expect(status({ cutAt: now - 3601000, stopped: 'disk' }).level).toBe('red')
  // A computer that does not answer and a fault here are tried again too.
  for (const why of ['away', 'failed']) {
    expect(status({ cutAt: now - 1000, stopped: why })).toMatchObject({ level: 'amber', stopped: { why } })
    expect(status({ cutAt: now - 3601000, stopped: why }).level).toBe('red')
  }
  // On purpose, so not a fault, whatever its last restore said.
  expect(status({ cutAt: days, stopped: 'off', verify: { ok: false, at: days, seconds: 1 } }).level).toBe('off')
  // Written by hand or by a later sender: an ordinary copy with its age.
  for (const point of [{ stopped: 'tired' }, { stopped: 'limit' }, { stopped: 'limit', limit: 'much' }, { stopped: null }]) {
    expect(status({ cutAt: days, ...point })).toEqual({ cutAt: days, ageSeconds: 9 * 86400, level: 'red', verify: null })
  }
  // The app: started again, the reason is gone with the next report, also when the copy is still the old one.
  const off = sampleReplicas(undefined, { mac: status({ cutAt: days, stopped: 'off' }) }, 0)
  expect(off!['mac']).toMatchObject({ level: 'off', stopped: { why: 'off' } })
  const again = sampleReplicas(off, { mac: status({ cutAt: days }) }, 1000)!['mac']!
  expect(again.level).toBe('red')
  expect(again.stopped).toBeUndefined()
})

test('a copy is old after an hour, after a day where its machine is off, and a failed restore counts at any age', () => {
  const copy = (verify: { ok: boolean; at: number; seconds: number } | null) => ({ verify })
  const passed = { ok: true, at: 1, seconds: 3 }, failed = { ok: false, at: 1, seconds: 3 }
  expect([3600, 3601].map((age) => copyTrouble(copy(passed), age, true))).toEqual([null, 'old'])
  expect([86_400, 86_401].map((age) => copyTrouble(copy(passed), age, false))).toEqual([null, 'old'])
  expect(copyTrouble(copy(null), 5, true)).toBeNull()
  expect(copyTrouble(copy(failed), 5, true)).toBe('unproven')
  expect(copyTrouble(copy(null), null, true)).toBe('none')
  // Off on purpose is no fault; our own limit is one at once; a full disk only once the copy is old.
  expect(copyTrouble({ verify: failed, stopped: { why: 'off' } }, 9 * 86_400, true)).toBeNull()
  expect(copyTrouble({ verify: passed, stopped: { why: 'limit', bytes: 1 } }, 5, true)).toBe('stopped')
  expect([5, 3601].map((age) => copyTrouble({ verify: passed, stopped: { why: 'disk' } }, age, true))).toEqual([null, 'old'])
})

test('a sender names its service; nothing else it says is passed on', () => {
  const cutAt = 1700000000000
  const said = (point: object) => replicaStatus({ spare: { cutAt, ...point } }, cutAt)['spare']
  expect(said({ unit: 'hub-copy@spare.service', note: 'mine' })).toEqual({ cutAt, ageSeconds: 0, level: 'green', verify: null, unit: 'hub-copy@spare.service' })
  expect(said({ unit: '../x' })).toEqual({ cutAt, ageSeconds: 0, level: 'green', verify: null })
})
