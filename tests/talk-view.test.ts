// What a thread's talk shows (web/src/talk-view.ts): the figure's phase and words, what he said last
// and what the agent has answered since, in its words only.
import { expect, test } from 'vitest'
import type { Message } from '../web/src/api.ts'
import { agentWords, talkView } from '../web/src/talk-view.ts'

const ME = '100'
const TALK = '200'
const AGENT = '300'
let n = 0
const msg = (author: string, content: string, extra: Partial<Message> = {}) => ({ id: String(++n), channel_id: '9', content, author: { id: author, username: author, bot: author !== ME }, attachments: [], embeds: [], ...extra }) as unknown as Message
const base = { meId: ME, botId: TALK, connecting: false, meSpeaking: false, botSpeaking: false, mute: false, deaf: false, listenOnly: false }

test('the agent words leave out tool lines, subtext and the footer, and say code as omitted', () => {
  expect(agentWords('-# ┣ shell _Read the plan_\nThe plan has two parts.\n```ts\nconst x = 1\n```\nThat is all.\n-# *main ⋅ 12s ⋅ 3% ⋅ claude ⋅ build*')).toEqual({ text: 'The plan has two parts.\nCode omitted.\nThat is all.', steps: 1, ended: true })
})

test('after his turn: thinking, then a step, then the reply; his typed messages and the Talk bot are not his turn', () => {
  const said = msg(ME, 'What is the plan?', { talk: true })
  const typed = msg(ME, 'typed, not said')
  expect(talkView({ ...base, messages: [msg(AGENT, 'Earlier.'), said] })).toMatchObject({ phase: 'thinking', label: 'Thinking', heard: 'What is the plan?', said: null, agentId: AGENT })
  expect(talkView({ ...base, messages: [said, msg(AGENT, '-# ┣ shell _Read the plan_')] })).toMatchObject({ phase: 'working', label: 'Working', sub: '1 step', steps: 1 })
  const answered = talkView({ ...base, messages: [said, msg(AGENT, '-# ┣ shell _Read_\nTwo parts.'), msg(TALK, 'ignored'), typed, msg(AGENT, 'That is all.\n-# *main ⋅ 1s ⋅ 1% ⋅ m ⋅ build*')] })
  expect(answered).toMatchObject({ phase: 'ready', label: 'Listening', heard: 'What is the plan?', said: 'Two parts.\nThat is all.' })
})

test('after "Let me look." it is still at work, until its run ends', () => {
  const messages = [msg(ME, 'How many files?', { talk: true }), msg(AGENT, 'Let me look.')]
  expect(talkView({ ...base, messages })).toMatchObject({ phase: 'working', label: 'Working', said: 'Let me look.' })
  expect(talkView({ ...base, messages, botSpeaking: true }).phase).toBe('speaking')
  expect(talkView({ ...base, messages: [...messages, msg(AGENT, 'Three.'), msg(AGENT, '-# *main ⋅ 9s ⋅ m*')] })).toMatchObject({ phase: 'ready', label: 'Listening' })
})

test('while the computer of the agent is away he is told, once he waits for it', () => {
  const messages = [msg(ME, 'What is the plan?', { talk: true })], away = 'Desk is asleep or off'
  expect(talkView({ ...base, messages, away })).toMatchObject({ phase: 'offline', label: away, sub: 'It answers when it is back' })
  expect(talkView({ ...base, messages: [...messages, msg(AGENT, 'Let me look.')], away }).label).toBe(away)
  expect(talkView({ ...base, messages, away, meSpeaking: true }).label).toBe('Hearing you')
  expect(talkView({ ...base, messages: [], away }).label).toBe('Listening')
})

test('a run that could not go on is over, and says why', () => {
  const messages = [msg(ME, 'What is the plan?', { talk: true }), msg(AGENT, '-# *using some/model ⋅ build*'), msg(AGENT, '-# ✗ Free usage limit reached. Connect a provider.')]
  expect(talkView({ ...base, messages })).toMatchObject({ phase: 'ready', ended: true, said: 'It could not go on: Free usage limit reached. Connect a provider.' })
})

test('the call state comes first: connecting, its voice, his voice; then muted, speaker off, no microphone', () => {
  const messages = [msg(ME, 'Hi', { talk: true })]
  expect(talkView({ ...base, messages, connecting: true }).label).toBe('Connecting')
  expect(talkView({ ...base, messages, botSpeaking: true }).phase).toBe('speaking')
  expect(talkView({ ...base, messages, meSpeaking: true }).phase).toBe('listening')
  expect(talkView({ ...base, messages: [], mute: true })).toMatchObject({ phase: 'muted', label: 'Muted', sub: 'Hold the mic to talk' })
  expect(talkView({ ...base, messages: [], deaf: true }).label).toBe('Speaker off')
  expect(talkView({ ...base, messages: [], listenOnly: true }).label).toBe('No microphone')
  expect(talkView({ ...base, messages: [] })).toMatchObject({ phase: 'ready', heard: null, said: null })
  // Before his first turn the thread's earlier answers are not captioned.
  expect(talkView({ ...base, messages: [msg(AGENT, 'Earlier answer.')] })).toMatchObject({ said: null, agentId: AGENT })
})

test('until it hears him it says so, unless he is muted, holds, or hears it speak', () => {
  expect(talkView({ ...base, messages: [], hears: 'yes' }).label).toBe('Listening')
  expect(talkView({ ...base, messages: [], hears: 'soon', connecting: true }).label).toBe('Connecting')
  expect(talkView({ ...base, messages: [], hears: 'soon' })).toMatchObject({ phase: 'offline', label: 'Getting ready', sub: null })
  expect(talkView({ ...base, messages: [], hears: 'soon', meSpeaking: true }).label).toBe('Getting ready')
  expect(talkView({ ...base, messages: [], hears: 'opens', meSpeaking: true })).toMatchObject({ phase: 'offline', label: 'Connecting' })
  expect(talkView({ ...base, messages: [], hears: 'soon', mute: true }).label).toBe('Muted')
  expect(talkView({ ...base, messages: [], hears: 'soon', open: { text: 'And', held: true } }).label).toBe('On hold')
  expect(talkView({ ...base, messages: [], hears: 'soon', botSpeaking: true }).label).toBe('Speaking')
  expect(talkView({ ...base, messages: [], hears: 'not' }).label).toBe('It does not hear you')
})

test('the words are plain: no markdown marks or list bullets', () => {
  expect(agentWords('**Question:** pick `one`\n- first\n2. second').text).toBe('Question: pick one\nfirst\nsecond')
  expect(agentWords('The pin is ||hunter2\nand more|| now.').text).toBe('The pin is Spoiler now.')
})

test('captions are this talk\'s: his turns from before it began are not heard again, and another bot is not the answer', () => {
  const old = msg(ME, 'From the last talk.', { talk: true })
  const answer = msg(AGENT, 'Old answer.\n-# *main ⋅ 1s ⋅ 1% ⋅ m ⋅ build*')
  const after = answer.id
  expect(talkView({ ...base, messages: [old, answer], after })).toMatchObject({ heard: null, said: null })
  const now = msg(ME, 'And now?', { talk: true })
  const reply = msg(AGENT, 'Now this.')
  const other = msg('400', 'Another bot says this.')
  const end = msg(AGENT, '-# *main ⋅ 1s ⋅ 1% ⋅ m ⋅ build*')
  expect(talkView({ ...base, messages: [old, answer, now, reply, other, end], after })).toMatchObject({ heard: 'And now?', said: 'Now this.', ended: true, agentId: AGENT })
})

test('what he is saying shows before it is sent, without the answer to the turn before; on hold it says so', () => {
  const open = { text: 'Move the', held: false }
  expect(talkView({ ...base, messages: [msg(ME, 'Earlier.', { talk: true }), msg(AGENT, 'Done.')], open, meSpeaking: true })).toMatchObject({ label: 'Hearing you', heard: 'Move the', said: null, open: true })
  expect(talkView({ ...base, messages: [], open: { ...open, held: true }, mute: true })).toMatchObject({ phase: 'muted', label: 'On hold', heard: 'Move the' })
})
