import { expect, test } from 'vitest'
import { replicaStatus } from '../src/replica-status.ts'

test('age continues advancing when a replica stops reporting and a failed restore overrides freshness', () => {
  const cutAt = 1700000000000
  const data = { spare: { cutAt, secret: 'never returned' }, cold: { cutAt, verify: { ok: false, at: cutAt, seconds: 5 } } }
  expect(replicaStatus(data, cutAt + 300000)['spare']).toEqual({ cutAt, ageSeconds: 300, level: 'green', verify: null })
  expect(replicaStatus(data, cutAt + 301000)['spare']?.level).toBe('amber')
  expect(replicaStatus(data, cutAt + 3601000)['spare']?.level).toBe('red')
  expect(replicaStatus(data, cutAt)['cold']?.level).toBe('red')
  expect(replicaStatus({ cold: { cutAt: null } }, cutAt)['cold']?.level).toBe('red')
})
