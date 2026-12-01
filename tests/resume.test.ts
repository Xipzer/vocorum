import { expect, test } from 'vitest'
import type { Component, Message } from '../web/src/api.ts'
import { errorText, rowMore, explain, isFailure, isRetryOnly, resumeCause, resumeControl, resumeParts, retryReason } from '../web/src/resume.ts'

const button = (custom_id: string, label = 'Resume'): Component => ({ type: 2, style: 1, label, custom_id })
const select = (custom_id: string): Component => ({ type: 3, custom_id, options: [{ label: 'GPT-5.2', value: 'openai/gpt-5.2' }] })
const row = (...components: Component[]): Component => ({ type: 1, components })
const bot = (content: string, components: Component[] = []) => ({ id: '1', content, author: { id: '1', username: 'kimaki', bot: true }, attachments: [], embeds: [], components, timestamp: '2026-11-30T10:00:00Z', type: 0 }) as unknown as Message

test('the cause and attempt come from the custom_id, a model button adds the model', () => {
  expect(resumeControl('run-resume:a7:network')).toEqual({ attempt: 'a7', cause: 'network', model: null })
  expect(resumeControl('run-resume:a7:login')).toEqual({ attempt: 'a7', cause: 'login', model: null })
  expect(resumeControl('run-resume:a7:request')).toEqual({ attempt: 'a7', cause: 'request', model: null })
  expect(resumeControl('run-resume:b2:blocked')).toEqual({ attempt: 'b2', cause: 'blocked', model: null })
  expect(resumeControl('run-resume:b2:blocked:openai/gpt-5.2')).toEqual({ attempt: 'b2', cause: 'blocked', model: 'openai/gpt-5.2' })
  expect(resumeControl('run-resume:b2:blocked:lmstudio/qwen3:8b')).toEqual({ attempt: 'b2', cause: 'blocked', model: 'lmstudio/qwen3:8b' })
})

test('any other id is not a Resume control', () => {
  for (const id of ['run-resume:network:a7', 'run-resume:a7', 'run-resume::network', 'run-resume:a7:other', 'resume:a7:network', 'retry:a7', 'Run-resume:a7:network', '', undefined, 42]) expect(resumeControl(id)).toBeNull()
})

test('the row takes the Resume controls out of their rows and leaves the rest', () => {
  const other = button('queue:remove:1', 'Remove')
  const parts = resumeParts([row(button('run-resume:a7:network'), other), row(select('run-resume:b1:blocked'))])
  expect(parts?.controls.map((c) => c['custom_id'])).toEqual(['run-resume:a7:network', 'run-resume:b1:blocked'])
  expect(parts?.rest).toEqual([row(other)])
  expect(resumeParts([row(other)])).toBeNull()
  expect(resumeParts(undefined)).toBeNull()
})

test('the explanation follows the cause; login before blocked before request before network', () => {
  expect(resumeCause([button('run-resume:a7:network')])).toBe('network')
  expect(resumeCause([select('run-resume:b1:blocked')])).toBe('blocked')
  expect(resumeCause([button('run-resume:b1:blocked:openai/gpt-5.2'), button('run-resume:b1:network')])).toBe('blocked')
  expect(resumeCause([button('run-resume:c3:login', 'How to log in')])).toBe('login')
  expect(explain('login')).toBe("The model's login expired. Log in again, then Resume here.")
  expect(explain('request', 'Resume after compacting')).toBe('The model can’t take the request as it was sent. “Resume after compacting” fixes that and carries on.')
})

test('the error line loses its subtext mark and cross; lines under it stay', () => {
  expect(errorText('-# ✗ ECONNREFUSED: Unable to connect.')).toEqual({ error: 'ECONNREFUSED: Unable to connect.', more: '' })
  expect(errorText('✗ Session aborted\n-# Resumed by Sam')).toEqual({ error: 'Session aborted', more: '-# Resumed by Sam' })
  // Kimaki's line explaining the controls on Discord: the row says it already.
  expect(rowMore(errorText('-# ✗ Blocked (cyber)\n-# The provider blocked this reply, so the same model would be blocked again. Pick another model to resume on.').more)).toBe('')
  expect(rowMore('Details follow\n-# The login expired. Log in again, then resume.')).toBe('Details follow')
})

test('retry lines in both forms, and the failure they lead to', () => {
  const now = bot('-# retrying in 4s (attempt 2): ECONNREFUSED: Unable to connect.')
  const old = bot('⬦ Overloaded - retrying in 4s (attempt #3)')
  expect([now, old].map(isRetryOnly)).toEqual([true, true])
  expect(isRetryOnly(bot('Retrying in a moment'))).toBe(false)
  expect(isRetryOnly(bot('-# retrying in 4s (attempt 2): x', [row(button('run-resume:a7:network'))]))).toBe(false)
  expect(retryReason(now.content)).toBe('ECONNREFUSED: Unable to connect.')
  expect(retryReason(old.content)).toBe('Overloaded')
  expect(isFailure(bot('-# ✗ ECONNREFUSED'))).toBe(true)
  expect(isFailure(bot('✗ ECONNREFUSED'))).toBe(true)
  expect(isFailure(bot('Done ✗'))).toBe(false)
})
