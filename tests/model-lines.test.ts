// The hub (a thread's model) and the app (the run footer's chip) read Kimaki's lines one way.
import { describe, expect, test } from 'vitest'
import { previewText } from '../src/preview-text.ts'
import { runWords } from '../src/run-words.ts'
import { footerModel, modelWords } from '../src/thread-model.ts'
import { allLines } from '../web/src/mention-fold.ts'
import { plain, summary } from '../web/src/text.ts'
import { footerModel as chip } from '../web/src/ModelBadge.tsx'

describe('one reading for the hub and the app', () => {
  test('the same footer lines give the same model to the thread card and the chat chip', async () => {
    const lines = [
      '-# *master ⋅ 30s ⋅ 61% ⋅ claude-opus-5-5 ⋅ 1 bg task*',
      '-# *main ⋅ 12s ⋅ deterministic-thinker#high*',
      '-# *kimaki ⋅ main ⋅ 2m 3s ⋅ 12% ⋅ gpt-6.2-astra#medium ⋅ plan*',
      '> *kimaki ⋅ 12s ⋅ 4% ⋅ claude-fable-5-2#max* <@1>',
    ]
    for (const line of lines) {
      const hub = footerModel(line)
      const items = /[*_]([^*\n]+)[*_]/.exec(line)![1]!.split(/\s+[⋅·•]\s+/)
      const app = chip(items)
      expect(app && { id: app.model.id, effort: app.model.effort }).toEqual(hub && { id: hub.id, effort: hub.effort })
    }
  })
})

// A card, a reply, a pin, an alert: the words the chat's chips say, by one rule (modelWords).
describe('a model by name wherever its message is shown as words', () => {
  const said: Array<[string, string]> = [
    ['-# *using anthropic/claude-opus-5-6 high ⋅ build*', 'using Claude Opus 5.6 high ⋅ build'],
    ['-# *using openrouter/anthropic/claude-opus-5-6*', 'using Claude Opus 5.6'],
    ['-# *using openrouter/vendor/some\\_model*', 'using some_model'],
    ['-# *kimaki ⋅ main ⋅ 2m 3s ⋅ 12% ⋅ gpt-6.2-astra#medium ⋅ plan*', 'kimaki ⋅ main ⋅ 2m 3s ⋅ 12% ⋅ GPT-6.2 Astra medium ⋅ plan'],
    ['Done.\n-# *main ⋅ 30s ⋅ 61% ⋅ claude-opus-5-6*', 'Done. main ⋅ 30s ⋅ 61% ⋅ Claude Opus 5.6'],
    ['Model set for this session:\n**Anthropic** / **claude-opus-5-6** (high)\n`anthropic/claude-opus-5-6 (high)`\nIt starts with the next message.', 'Switched to Claude Opus 5.6 high · this session'],
  ]
  test('a line of text, a reply, the Inbox, a list, an alert and a reminder say the same', () => {
    for (const [content, words] of said) {
      expect(plain(content)).toBe(words)
      expect(summary({ content, attachments: [], flags: 0, components: [] } as never)).toBe(words)
      expect(allLines(content).replace(/\n/g, ' ')).toBe(words)
      expect(plain(previewText(runWords([], content)))).toBe(words)
      expect(modelWords(modelWords(content))).toBe(modelWords(content))
    }
  })
  test('the ping at a run\'s end stays, and so does an id he or an agent writes in a sentence', () => {
    expect(modelWords('> *kimaki ⋅ 12s ⋅ 4% ⋅ claude-fable-5-2#max* <@1>')).toBe('> *kimaki ⋅ 12s ⋅ 4% ⋅ Claude Fable 5.2 max* <@1>')
    for (const words of ['Use claude-opus-5-6 for this, not gpt-6.2-astra', 'a ⋅ b ⋅ claude-opus-5-6', '-# ┣ shell _using anthropic/claude-opus-5-6_']) expect(modelWords(words)).toBe(words)
  })
})
