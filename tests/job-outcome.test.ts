// Old bots reported a finished job as text alone. Only a whole report of theirs becomes a job's line (job-outcome.ts).
import { expect, test } from 'vitest'
import { historicalJobText, legacyOutcome } from '../web/src/job-outcome.ts'

test('the reports the old bots wrote are read', () => {
  expect(legacyOutcome('✓ **Pages: order** · 4 of 4 stages · 100% ▰▰▰▰▰▰▰▰▰▰ · Running 6 test files · 76s · done in 1m 37s'))
    .toMatchObject({ label: 'Pages: order', state: 'done', value: 4, max: 4, unit: 'stages', detail: 'Running 6 test files · 76s', stamp: 'Done in 1m 37s' })
  expect(legacyOutcome('✗ **Windows test** · isolated profile · failed after 11m 39s: Check windows log\nMissing files: a · b'))
    .toMatchObject({ state: 'failed', error: 'Check windows log\nMissing files: a · b', stamp: 'Failed after 11m 39s' })
  expect(legacyOutcome('✓ **Package** · done')).toMatchObject({ state: 'done', stamp: 'Done' })
  expect(legacyOutcome('✗ **Build** · failed: Not enough space')).toMatchObject({ state: 'failed', error: 'Not enough space' })
})

test('an answer that only looks like one stays an answer', () => {
  for (const text of [
    '✗ **Build** · failed: The linker ran out of space.\n\nI freed 4 GB and started it again. Next I look at the cache.',
    `✗ **Build** · failed: ${'The linker ran out of space, so I freed some and started it again. '.repeat(3)}`,
    '✓ **Checks** · done in 90s', '✓ **Checks** ·  · done in 5s', '✗ **Checks** · failed: ',
  ]) expect(legacyOutcome(text), text.slice(0, 40)).toBeNull()
})

test('a message with controls is never read as one', () => {
  expect(historicalJobText({ content: '✗ **Build** · failed: No space', components: [{ type: 1, components: [] }] })).toBeUndefined()
  expect(historicalJobText({ content: '✗ **Build** · failed: No space', components: [] })).toBe('✗ **Build** · failed: No space')
})
