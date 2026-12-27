import { describe, expect, test } from 'vitest'
import { footerModel, footerRun, RUN_FOOTER, threadModel } from '../src/thread-model.ts'

describe('thread model', () => {
  test('the settled retry and resume name the selection without rewriting an older run', () => {
    const footer = '-# *main ⋅ 5s ⋅ claude-opus-5-5#high*'
    const retry = '-# retrying <t:123:R>, <t:123:f> (attempt 2): busy\n-# Switched to GPT-6.3 Astra by Alex'
    expect(threadModel([footer, '-# Switched model to GPT-6.3 Astra'])).toEqual({ id: 'GPT-6.3 Astra', name: 'GPT-6.3 Astra' })
    expect(threadModel([footer, retry])).toEqual({ id: 'GPT-6.3 Astra', name: 'GPT-6.3 Astra' })
    expect(threadModel([footer, '-# ✗ busy\n-# Resumed on local/spare by Alex'])).toEqual({ provider: 'local', id: 'spare' })
    expect(threadModel([retry, footer])).toEqual(footerModel(footer))
    expect(threadModel([footer, 'Example\n-# Switched to another by Alex'])).toEqual(footerModel(footer))
  })
  test('a public switch without the private command receipt replaces the old model and effort', () => {
    const old = { provider: 'anthropic', id: 'claude-opus-5-5', effort: 'high', next: true as const }
    const line = '-# Switched model to GPT-6.3 Astra (max)'
    const expected = { id: 'GPT-6.3 Astra', name: 'GPT-6.3 Astra', effort: 'max' }
    expect(threadModel(['-# *main ⋅ 5s ⋅ claude-opus-5-5*', line, '-# ┣ read _notes_'], old)).toEqual(expected)
    expect(threadModel([line], old)).toEqual(expected)
    expect(threadModel(['-# Switched model to local/sample'], old)).toEqual({ id: 'sample', provider: 'local' })
    expect(threadModel(['-# Switched model to GPT-6.3 Astra'], expected)).toEqual({ id: expected.id, name: expected.name })
    expect(threadModel(['-# *main ⋅ 5s ⋅ claude-opus-5-5*'], old)).toEqual({ id: old.id, provider: old.provider })
  })
  test('a run footer names the model, its level and agent, after the time and context share', () => {
    expect(footerModel('-# *master ⋅ 30s ⋅ 61% ⋅ claude-opus-5-5 ⋅ 1 bg task*')).toEqual({ id: 'claude-opus-5-5' })
    expect(footerModel('-# *main ⋅ 12s ⋅ deterministic-thinker#high*')).toEqual({ id: 'deterministic-thinker', effort: 'high' })
    expect(footerModel('-# *main ⋅ 2m 3s ⋅ 12% ⋅ deterministic-v2 ⋅ plan*')).toEqual({ id: 'deterministic-v2', agent: 'plan' })
    expect(footerModel('> *kimaki ⋅ 12s ⋅ 4% ⋅ gpt-6.2-astra* <@1>')).toEqual({ id: 'gpt-6.2-astra' })
    expect(footerModel('-# ┣ general ⋅ shell _ls_')).toBeNull()
  })

  test('the start of a run gives the provider; a later footer for the same model keeps it', () => {
    expect(threadModel(['-# *using anthropic/claude-fable-5-2 high ⋅ build*', 'ok', '-# *main ⋅ 1m 2s ⋅ 9% ⋅ claude-fable-5-2#high*'])).toEqual({ id: 'claude-fable-5-2', provider: 'anthropic', effort: 'high', agent: 'build' })
  })

  test('/model after the last run is the model of the next step, with its friendly name', () => {
    const lines = [
      '-# *using anthropic/claude-opus-5-5 ⋅ build*',
      '-# *main ⋅ 5m ⋅ 11% ⋅ claude-opus-5-5*',
      'Model set for this session:\n**Anthropic** / **claude-fable-5-2** (high)\n`anthropic/claude-fable-5-2 (high)`\nApplies from the next step.',
      '-# Switched model to Claude Fable 5.2 (high)',
    ]
    expect(threadModel(lines)).toEqual({ id: 'claude-fable-5-2', provider: 'anthropic', effort: 'high', name: 'Claude Fable 5.2', next: true })
  })

  test('a fallback to another model is the newest word', () => {
    expect(threadModel(['-# *using anthropic/claude-fable-5-2 ⋅ build*', '-# *main ⋅ 3s ⋅ 2% ⋅ claude-opus-5-5*'])).toEqual({ id: 'claude-opus-5-5' })
  })

  test('nothing recent keeps what an older look found; the same model gains its provider', () => {
    const known = { id: 'local-fast', provider: 'gpu-box', agent: 'build' }
    expect(threadModel(['hello'], known)).toEqual(known)
    expect(threadModel(['-# *main ⋅ 3s ⋅ 2% ⋅ local-fast*'], known)).toEqual({ id: 'local-fast', provider: 'gpu-box', agent: 'build' })
    expect(threadModel([])).toBeNull()
  })
})

test('the line that closes a run is known in every form Kimaki gives it, and no line of an agent is taken for it', () => {
  // Its formatFooter: the folder and the branch when they are not the usual ones, the time, the share when the model tells
  // its limit, the model, the agent when it is not the usual one, and what still runs.
  for (const [line, took, used] of [
    ['-# *harbour ⋅ main ⋅ 3m 11s ⋅ 62% ⋅ claude-opus-5-6#high ⋅ build*', '3m 11s', 62],
    ['-# *41s ⋅ 12% ⋅ big-model*', '41s', 12],
    ['-# *master ⋅ <1s ⋅ one*', '<1s', undefined],
    ['-# *12s ⋅ one*', '12s', undefined],
    ['-# *1h 5m ⋅ maker/some\\_model:8b#high ⋅ My agent ⋅ 2 bg shells ⋅ 1 bg task*', '1h 5m', undefined],
    ['-# *my project ⋅ fix/5m ⋅ 1m 0s ⋅ one ⋅ 1 bg task*', '1m 0s', undefined],
    ['> *harbour ⋅ 12s ⋅ one* <@1>', '12s', undefined],
  ] as const) {
    for (const content of [line, `Done.\n${line}`]) expect(footerRun(content), content).toEqual({ took, ...(used && { used }) })
    expect(RUN_FOOTER.test(`${line}\nMore`)).toBe(true)
  }
  for (const line of [
    '-# *using maker/one ⋅ build*', '-# ┣ general ⋅ shell _sleep 5s ⋅ 5m ⋅ one_',
    '-# *Tests ⋅ 5m ⋅ all green*', '-# *Fence ⋅ gate ⋅ well*', '-# *12 files ⋅ 3 tests*', '-# *Covered ⋅ 81% of the lines*',
    '-# Tests ⋅ 5m ⋅ green', '*Tests ⋅ 5m ⋅ green*', '-# *Ready in ⋅ 5m*', '-# *12s*', '- *one ⋅ 5m ⋅ two*',
  ]) expect(RUN_FOOTER.test(line), line).toBe(false)
})
