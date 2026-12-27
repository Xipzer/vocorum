// The line the hub adds under a message it gives to an agent later (note-under.ts), as the agent's program reads it.
import { expect, test } from 'vitest'
import { noteUnder } from '../vendor/discord-digital-twin/src/note-under.ts'

const FROM = '2030-01-01 05:27 UTC, before an agent was connected', LINE = `-# from ${FROM}`
type Given = Parameters<typeof noteUnder>[0]
const file = (filename: string, more: object = {}) => ({ id: '1', filename, size: 1, url: '', proxy_url: '', ...more }) as Given['attachments'][number]
const given = (content: string, ...attachments: Given['attachments']) => noteUnder({ content, attachments }, FROM)

// Kimaki's own rules: routes.ts (the word at the end) and sessions.ts with session-links.ts (the thread's name).
const read = (content: string) => {
  const text = content.trim(), way = /(?:[.!?,;:]|^|\n)\s*(btw(?:\s+(?:queue|q))?|fork|queue|q)\.?\s*$/i.exec(text)
  return { way: way?.[1]!.toLowerCase(), prompt: way ? text.slice(0, way.index).trimEnd() : text }
}
const title = (content: string) => read(content).prompt.replace(/\n\n-# from [^\n]+$/, '').replace(/\s+/g, ' ').slice(0, 80)

test('the thread is named after his words alone, and the agent reads when they were written', () => {
  for (const words of ['Hello, can you help me?', '<@123456789012345678> look at the fence', 'Two things:\n\n- the gate\n- the fence', 'Is this in the faq', 'Join the queue']) {
    expect(title(given(words))).toBe(words.replace(/\s+/g, ' '))
    expect(read(given(words))).toEqual({ way: undefined, prompt: `${words}\n\n${LINE}` })
  }
})

test('a word at the end that says how it is to be taken is still read, and is no part of the line', () => {
  for (const [said, words, way] of [['Paint the fence. queue', 'Paint the fence.', 'queue'], ['Paint the fence! Q.', 'Paint the fence!', 'q'], ['How high is it?\nbtw', 'How high is it?', 'btw'], ['How high is it? btw queue', 'How high is it?', 'btw queue'], ['Try blue\n\nfork ', 'Try blue', 'fork']] as const) {
    expect(read(given(said))).toEqual({ way, prompt: `${words}\n\n${LINE}` })
    expect(title(given(said))).toBe(words)
  }
})

test('files without words are called that, not by the line', () => {
  expect(given('', file('fence.png'))).toBe(`A file\n\n${LINE}`)
  expect(title(given(' ', file('fence.png'), file('gate.pdf')))).toBe('2 files')
  expect(given('The fence', file('fence.png'))).toBe(`The fence\n\n${LINE}`)
})

test('nothing is added to what is run, to what is only heard, or to nothing', () => {
  for (const said of ['!ls', '/review the fence', '/compact']) expect(given(said)).toBe(said)
  expect(given('/var/log/fence.txt is gone')).toContain(LINE)
  for (const voice of [file('voice-message.webm', { waveform: 'AAAA' }), file('note', { content_type: 'audio/mp4' }), file('note.ogg')]) expect(given('', voice)).toBe('')
  expect(given('Look at this', file('note.ogg'))).toBe('Look at this')
  expect(given('')).toBe('')
})

test('a long run of empty lines before the last word is read at once', () => {
  const began = performance.now()
  expect(given(`Paint${'\n'.repeat(200_000)}x queue`)).toContain(LINE)
  expect(performance.now() - began).toBeLessThan(1000)
})
