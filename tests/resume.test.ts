import { expect, test } from 'vitest'
import type { Component, Message } from '../web/src/api.ts'
import { tryWords } from '../src/run-words.ts'
import { errorText, rowMore, explain, isFailure, isRetryOnly, isWaiting, planCause, resumeCause, resumeControl, resumeParts, retryReason, triesOver, tryingSince, waitFor, waitLine, waitOver } from '../web/src/resume.ts'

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
  expect(explain('request', 'Resume after compacting')).toBe('The model refused the request as sent. “Resume after compacting” fixes that and carries on.')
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
  // One plain line: the marks it was sent with do not stand in it.
  expect(retryReason('-# retrying in 3s (attempt 2): No answer (getaddrinfo EAI\\_AGAIN api.example.com), pass \\`verbose\\`')).toBe('No answer (getaddrinfo EAI_AGAIN api.example.com), pass `verbose`')
  expect(isFailure(bot('-# ✗ ECONNREFUSED'))).toBe(true)
  expect(isFailure(bot('✗ ECONNREFUSED'))).toBe(true)
  expect(isFailure(bot('Done ✗'))).toBe(false)
})

test('a run waiting to retry: Retry now and Switch model share the wait id; login comes first', () => {
  expect(resumeControl('run-resume:a9:wait')).toEqual({ attempt: 'a9', cause: 'wait', model: null })
  const parts = resumeParts([row(button('run-resume:a9:wait', 'Retry now')), row(select('run-resume:a9:wait'))])
  expect(parts?.controls.map((c) => [c.type, c['custom_id']])).toEqual([[2, 'run-resume:a9:wait'], [3, 'run-resume:a9:wait']])
  expect(isWaiting(parts!.controls)).toBe(true)
  expect(resumeCause(parts!.controls)).toBe('wait')
  expect(explain('wait')).toBe('It retries by itself then. Retry now, or carry on with another model.')
  const login = [button('run-resume:a9:login', 'How to log in'), button('run-resume:a9:wait', 'Retry now'), select('run-resume:a9:wait')]
  expect(resumeCause(login)).toBe('login')
  expect(isWaiting(login)).toBe(true)
  expect(explain('login', undefined, true)).toBe("The model's login expired. Log in again, then Retry now, or carry on with another model.")
  expect(isWaiting([button('run-resume:a7:network')])).toBe(false)
})

test('a long retry line, with its time as markup or as text; a short one is not a wait', () => {
  expect(waitLine('-# retrying <t:1796385900:R>, at <t:1796385900:f> (attempt 2): This request would exceed your account\'s rate limit')).toEqual({ at: 1796385900000, relative: '', when: '', attempt: 2, error: 'This request would exceed your account\'s rate limit' })
  expect(waitLine('-# retrying in 58h 39m, at 4 Dec 12:05 UTC (attempt 2): Rate limited')).toEqual({ at: null, relative: 'in 58h 39m', when: '4 Dec 12:05 UTC', attempt: 2, error: 'Rate limited' })
  expect(waitLine('-# retrying in 9s (attempt 10): ECONNREFUSED')).toBeNull()
  expect(waitLine('-# ✗ ECONNREFUSED')).toBeNull()
})

test('a wait is over an hour after its time, and only a wait', () => {
  const at = 1796385900000, hour = 60 * 60_000, line = `-# retrying <t:${at / 1000}:R>, at <t:${at / 1000}:f> (attempt 2): Rate limited`
  const wait = [button('run-resume:a9:wait', 'Retry now')]
  expect(waitOver(line, wait, at + 2 * hour)).toBe(true)
  expect(waitOver(line, wait, at + hour / 2)).toBe(false)
  expect(waitOver(line, [button('run-resume:a9:network')], at + 2 * hour)).toBe(false)
})

test('the wait reads short and stays honest once due', () => {
  const m = 60_000
  expect([0, -5, 20_000, 39 * m, 60 * m, 159 * m, 10 * 60 * m, 58 * 60 * m + 39 * m, 80 * 60 * m].map(waitFor)).toEqual(['now', 'now', 'in under a minute', 'in 39m', 'in 1h', 'in 2h 39m', 'in 10h', 'in 2d 11h', 'in 3d 8h'])
  expect([waitFor(-60_000), waitFor(-3_600_000)]).toEqual(['now', 'overdue'])
})

test('long waits still fold with the short retries before a failure, but never on their own while live', () => {
  expect(isRetryOnly(bot('-# retrying in 58h 39m, at 4 Dec 12:05 UTC (attempt 2): Rate limited'))).toBe(true)
  expect(isRetryOnly(bot('-# retrying <t:1796385900:R>, at <t:1796385900:f> (attempt 2): Rate limited'))).toBe(true)
  expect(isRetryOnly(bot('-# retrying <t:1796385900:R>, at <t:1796385900:f> (attempt 2): Rate limited', [row(button('run-resume:a9:wait', 'Retry now'))]))).toBe(false)
  expect(isRetryOnly(bot('-# retrying in 58h 39m, at 4 Dec 12:05 UTC (attempt 2): Rate limited\n-# Retried now by Sam'))).toBe(false)
})


test('an account out of credit and a model that is not there: their own causes and words', () => {
  expect(resumeControl('run-resume:a3:account')).toEqual({ attempt: 'a3', cause: 'account', model: null })
  expect(resumeControl('run-resume:a4:model')).toEqual({ attempt: 'a4', cause: 'model', model: null })
  expect(explain('account')).toBe('Out of credit or at its limit. Resume once that has changed, or pick another model.')
  expect(explain('model')).toBe('This model is not available. Pick another model to carry on.')
  // A Resume button and a Switch model select of the same account failure read as account, not network.
  const controls = [{ type: 2, custom_id: 'run-resume:a3:account', label: 'Resume' }, { type: 3, custom_id: 'run-resume:a3:account', options: [] }] as unknown as Component[]
  expect(resumeCause(controls)).toBe('account')
  expect(resumeCause([{ type: 3, custom_id: 'run-resume:a4:model', options: [] }] as unknown as Component[])).toBe('model')
})

test('a run that ended because of the AI plan is known by its own words, from a bot, as a failure', () => {
  const said = (content: string, bot = true) => planCause({ content, author: { bot } } as never)
  expect(said('-# ✗ Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.')).toBe('free')
  expect(said('✗ Free usage limit reached')).toBe('free')
  for (const words of ['invalid x-api-key', 'Incorrect API key provided: sk-ab**cd. You can find your API key at https://platform.openai.com.', 'API key not valid. Please pass a valid API key.', 'User not found.']) expect(said(`-# ✗ ${words}`), words).toBe('key')
  expect(said('-# ✗ AI_APICallError: Invalid bearer token')).toBe('signin')
  expect(said('✗ Model unavailable: anthropic/claude-opus-5-6')).toBe('model')
  // His own plan at its limit, another failure, words in an answer, and a person's message are not it.
  expect(said('-# ✗ Usage limit reached. Resets at 14:00.')).toBeNull()
  expect(said('-# ✗ ECONNREFUSED: connection refused')).toBeNull()
  expect(said('-# ✗ User not found. in guild')).toBeNull()
  expect(said('It said "Free usage limit reached" before.')).toBeNull()
  expect(said('-# ✗ Free usage limit reached', false)).toBeNull()
})

test('a failed try says in plain words why, and that the next one comes; the rest stays in the message', () => {
  const says = (why: string) => tryWords(`-# retrying in 4s (attempt 2): ${why}`)
  for (const why of ['ECONNREFUSED: Unable to connect. Is the computer able to access the url?', "Can't reach api.example.com. Check the network connection. (getaddrinfo EAI\\_AGAIN api.example.com)", 'ECONNRESET: The socket connection was closed unexpectedly.', 'WebSocket closed with code 1006'])
    expect(says(why), why).toBe('No connection to the AI. Trying again')
  for (const why of ["This request would exceed your account's rate limit. Please try again later.", 'Provider request failed with HTTP 529', 'Tokens per minute limit exceeded for model', 'server\\_is\\_overloaded: Our servers are currently overloaded.'])
    expect(says(why), why).toBe('The AI is busy. Trying again')
  for (const why of ['Timed out waiting for response headers', 'Provider request failed with HTTP 500', 'stopped after 1,503 characters'])
    expect(says(why), why).toBe('The AI did not answer. Trying again')
  expect(tryWords('⬦ Overloaded - retrying in 4s (attempt #3)')).toBe('The AI is busy. Trying again')
  expect(tryWords('-# retrying in 2s (attempt #3)')).toBe('The AI did not answer. Trying again')
  for (const other of ['-# retrying in 58h 39m, at 4 Dec 12:05 UTC (attempt 2): Rate limited', 'It is retrying in 4s (attempt 2): x', 'Done.\n-# retrying in 4s (attempt 2): x', '']) expect(tryWords(other), other).toBeNull()
})

test('a failed try is over once the agent went on or its run ended; before a failure it stays with it', () => {
  let n = 0
  const from = (id: string, content: string) => ({ id: String(++n), author: { id, bot: id !== 'me' }, content, attachments: [], embeds: [] }) as unknown as Message
  const again = (id = 'a') => from(id, '-# retrying in 4s (attempt 2): ECONNREFUSED')
  const left = (list: Message[], working: boolean) => { const over = triesOver(list, working, (a, b) => a.author.id === b.author.id, (m) => m.content.startsWith('»')); return list.flatMap((m, i) => over.has(m.id) ? [] : [i]) }
  const live = [from('me', 'q'), again(), again()]
  expect(left(live, true)).toEqual([0, 1, 2])
  expect(left(live, false)).toEqual([0])
  expect(left([...live, from('a', 'The answer')], true)).toEqual([0, 3])
  // Something he or another agent said comes between: the newest try alone speaks for the wait.
  expect(left([...live, from('me', 'and this')], true)).toEqual([0, 1, 2, 3])
  expect(left([...live, from('a', '» another agent')], true)).toEqual([0, 1, 2, 3])
  expect(left([...live, from('me', 'and this'), again()], true)).toEqual([0, 3, 4])
  expect(left([...live, from('b', 'another')], true)).toEqual([0, 1, 2, 3])
  // The wait began with the first of them, whatever others say meanwhile.
  const since = (list: Message[]) => tryingSince(list.map((m, i) => ({ ...m, timestamp: new Date(i * 1000).toISOString() })), (a, b) => a.author.id === b.author.id, (m) => m.content.startsWith('»'))
  expect(since([...live, from('me', 'and this'), from('a', '» another agent'), again()])).toBe(1000)
  expect(since([...live, from('a', 'The answer')])).toBeNull()
  expect(since([...live, from('a', 'The answer'), again()])).toBe(4000)
  const failed = [...live, from('a', '-# ✗ ECONNREFUSED')]
  expect(left(failed, false)).toEqual([0, 1, 2, 3])
  expect(left([again(), from('a', '-# ┣ shell'), ...failed, from('a', 'Went on')], true)).toEqual([1, 2, 3, 4, 5, 6])
})
