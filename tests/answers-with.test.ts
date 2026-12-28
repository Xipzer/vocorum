import { expect, test, vi } from 'vitest'

// By a name the types do not follow: the module is a page's, and this folder's types know no window.
const { answersWith } = await import('../web/src/own-press.ts' as string) as { answersWith: (e: object, since: number) => boolean }
const card = {}, key = (more: object = {}) => ({ key: 'Enter', repeat: false, nativeEvent: { isComposing: false }, target: card, currentTarget: card, ...more })

test('a new Enter on the question answers it, not one that came at once, is held, or is on a control in it', () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
  expect(answersWith(key(), 700)).toBe(true)
  expect(answersWith(key(), 701)).toBe(false)
  expect(answersWith(key({ repeat: true }), 0)).toBe(false)
  expect(answersWith(key({ target: {} }), 0)).toBe(false)
  expect(answersWith(key({ key: ' ' }), 0)).toBe(false)
  expect(answersWith(key({ shiftKey: true }), 0)).toBe(false)
  now.mockRestore()
})
