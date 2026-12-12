// The hub (a thread's model) and the app (the run footer's chip) read Kimaki's lines one way.
import { describe, expect, test } from 'vitest'
import { footerModel } from '../src/thread-model.ts'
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
