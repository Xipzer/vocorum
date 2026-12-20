// A press held for a row in doubt goes on only if the row as the hub has it now asks what he was
// shown when he pressed (web/src/as-shown.ts): the words of the message, its embeds and its text
// displays, and the pressed control drawn the same, a select with the same options.
import { expect, test } from 'vitest'
import type { Component, Message } from '../web/src/api.ts'
import { asShown } from '../web/src/as-shown.ts'

const message = (over: Partial<Message>): Message => ({ id: '1', channel_id: 'c', content: '', timestamp: '2026-12-20T00:00:00Z', author: { id: 'b', username: 'bot', bot: true }, ...over } as Message)
const buttons = (label = 'Keep', disabled = false): Component[] => [{ type: 1, components: [{ type: 2, style: 4, label: 'Delete', custom_id: 'd' }, { type: 2, style: 2, label, custom_id: 'k', disabled, emoji: { name: '🗑️' } }] }]
const v2 = (question: string): Component[] => [{ type: 17, components: [{ type: 10, content: question }, ...buttons()] }]
const select = (labels: string[], extra: Record<string, unknown> = {}): Component[] => [{ type: 1, components: [{ type: 3, custom_id: 's', placeholder: 'Choose', min_values: 1, max_values: 1, options: labels.map((label, i) => ({ label, value: String.fromCharCode(97 + i) })), ...extra }] }]

test('the same row, edited again with the same words and controls, goes through', () => {
  const was = message({ content: 'Delete the voice note?', components: buttons() })
  expect(asShown(was, message({ content: 'Delete the voice note?', components: buttons() }), 'k')).toBe(true)
  // Keys in another order are the same control.
  const reordered = message({ content: 'Delete the voice note?', components: [{ type: 1, components: [{ type: 2, style: 4, label: 'Delete', custom_id: 'd' }, { custom_id: 'k', emoji: { name: '🗑️' }, label: 'Keep', style: 2, type: 2 }] }] })
  expect(asShown(was, reordered, 'k')).toBe(true)
})

test('the other button of the pair relabelled: his still asks the same, goes through', () => {
  const was = message({ content: 'Delete?', components: buttons() })
  const now = message({ content: 'Delete?', components: [{ type: 1, components: [{ type: 2, style: 4, label: 'Delete now', custom_id: 'd' }, (buttons()[0]!['components'] as Component[])[1]!] }] })
  expect(asShown(was, now, 'k')).toBe(true)
})

test('gone, disabled, relabelled, or under another question in the content: dropped', () => {
  const was = message({ content: 'Delete the voice note?', components: buttons() })
  expect(asShown(was, message({ content: '-# dismissed', components: [] }), 'k')).toBe(false)
  expect(asShown(was, message({ content: 'Delete the voice note?', components: buttons('Keep', true) }), 'k')).toBe(false)
  expect(asShown(was, message({ content: 'Delete the voice note?', components: buttons('Keep forever') }), 'k')).toBe(false)
  expect(asShown(was, message({ content: 'Delete the WHOLE THREAD?', components: buttons() }), 'k')).toBe(false)
})

test('a question in a Components V2 text display that changed: dropped', () => {
  const was = message({ components: v2('Delete the voice note?') })
  expect(asShown(was, message({ components: v2('Delete the voice note?') }), 'k')).toBe(true)
  expect(asShown(was, message({ components: v2('Delete the WHOLE THREAD and its files?') }), 'k')).toBe(false)
})

test("a question in an embed that changed: dropped", () => {
  const embed = (description: string) => [{ title: 'Cleanup', description, fields: [{ name: 'Size', value: '2 MB' }], footer: { text: 'kimaki' } }]
  const was = message({ embeds: embed('Delete the voice note?'), components: buttons() })
  expect(asShown(was, message({ embeds: embed('Delete the voice note?'), components: buttons() }), 'k')).toBe(true)
  expect(asShown(was, message({ embeds: embed('Delete the WHOLE THREAD and its files?'), components: buttons() }), 'k')).toBe(false)
  expect(asShown(was, message({ embeds: [{ ...embed('Delete the voice note?')[0]!, fields: [{ name: 'Size', value: '2 GB' }] }], components: buttons() }), 'k')).toBe(false)
})

test("a select whose options, placeholder or bounds changed under the same values: dropped", () => {
  const was = message({ content: 'What now?', components: select(['Keep', 'Archive']) })
  expect(asShown(was, message({ content: 'What now?', components: select(['Keep', 'Archive']) }), 's')).toBe(true)
  expect(asShown(was, message({ content: 'What now?', components: select(['Delete', 'Archive']) }), 's')).toBe(false)
  expect(asShown(was, message({ content: 'What now?', components: select(['Keep', 'Archive', 'Delete']) }), 's')).toBe(false)
  expect(asShown(was, message({ content: 'What now?', components: select(['Keep', 'Archive'], { placeholder: 'Pick one to delete' }) }), 's')).toBe(false)
  expect(asShown(was, message({ content: 'What now?', components: select(['Keep', 'Archive'], { max_values: 2 }) }), 's')).toBe(false)
  expect(asShown(was, message({ content: 'What now?', components: select(['Keep', 'Archive'], { disabled: true }) }), 's')).toBe(false)
})
