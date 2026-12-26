// The chat says "using Claude Opus 5.6 high"; everywhere else that shows the same message said the model's id
// ("using anthropic/claude-opus-5-6", on a thread's card). One rule (modelWords) for them all.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const START = '-# *using anthropic/claude-opus-5-6 high ⋅ build*'
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)(`no short form of a message says a model's id (${engine})`, async () => {
  const owner = f.owner, channel = f.demo.website
  const starter = await channel.send('A run to look at from everywhere')
  const thread = await starter.startThread({ name: 'Named models' })
  const using = await thread.send(START)
  await using.pin()
  const footer = `> *website ⋅ 12s ⋅ 4% ⋅ claude-opus-5-6#high ⋅ plan* <@${owner}>`
  const ended = await thread.send(footer)
  await using.reply('The reply under it')
  await using.forward(channel)
  await ended.pin()
  await thread.send(`Shall I go on? <@${owner}>\n-# *website ⋅ 12s ⋅ 4% ⋅ claude-opus-5-6#high ⋅ plan*`)
  const last = await thread.send(START)
  await f.hub.search.flush()
  await f.hub.events.flush()
  const seen: Record<string, string> = {}
  const p = await f.page('desktop')
  const read = async (name: string, at: ReturnType<typeof p.locator>) => { await at.first().waitFor(); seen[name] = (await at.allInnerTexts()).join(' | ').replace(/\s+/g, ' ') }
  await f.go(p, `#/c/${channel.id}`)
  await read('the thread’s card', p.locator('.thread-card').filter({ hasText: 'Named models' }))
  await read('a forward', p.locator('.forwarded'))
  await f.go(p, `#/c/${thread.id}`)
  await read('a run’s end that calls him, in the chat', p.locator('blockquote').filter({ hasText: '12s' }))
  await read('the line over a reply', p.locator('.message').filter({ hasText: 'The reply under it' }).locator('.reply-text'))
  await p.locator(`#m-${last.id}`).getByText('Claude Opus 5.6').click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Delete Message' }).click()
  await p.getByText('Delete message?').waitFor()
  await read('the question before a delete', p.locator('.sheet-layer'))
  await p.keyboard.press('Escape')
  await p.locator('.chat-header').getByRole('button', { name: 'Pinned Messages' }).click()
  await read('the pins', p.locator('.pin-text:not(.outlines *)'))
  await p.keyboard.press('Escape')
  await f.go(p, '#/inbox')
  await read('the Inbox', p.locator('.inbox-words, .cm-text, .ov-line').filter({ hasText: 'Shall I go on?' }))
  await f.go(p, `#/c/${thread.id}`)
  await p.keyboard.press('Control+Shift+f')
  await p.getByPlaceholder('Search messages').fill('go on')
  await p.keyboard.press('Enter')
  await read('a hit of the search', p.locator('.snippet:not(.outlines *)'))
  // The Mentions page shows the first line alone.
  for (const [name, words] of Object.entries(seen)) {
    if (name !== 'the Inbox') expect.soft(words, name).toContain('Claude Opus 5.6 high')
    expect.soft(words, name).not.toMatch(/claude-opus/)
  }
  await p.context().close()
}, 90_000)
