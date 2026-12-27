import { expect, test } from 'vitest'
import { lineDiff } from '../web/src/friends/line-diff.ts'

test('lines that went and came, with three round them, and a sign where some are left out', () => {
  expect(lineDiff('a\nb\nc\n', 'a\nx\nc\n')).toBe(' a\n-b\n+x\n c')
  expect(lineDiff(null, 'one\ntwo\n')).toBe('+one\n+two')
  expect(lineDiff('one\n', null)).toBe('-one')
  expect(lineDiff('same\n', 'same\n')).toBe('')
  const far = Array.from({ length: 20 }, (_, i) => `l${i}`)
  expect(lineDiff(far.join('\n'), ['new', ...far.slice(0, 19), 'end'].join('\n'))).toBe('+new\n l0\n l1\n l2\n@@\n l16\n l17\n l18\n-l19\n+end')
})
