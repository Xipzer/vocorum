// The Talk bot on a real hub (src/talk/bot.ts): what he says is posted as his, the agent's answer is said
// in his talk room and nowhere else, and speaking over it ends it.

import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test } from 'vitest'
import type { TextBasedChannel } from 'discord.js'
import { postTurn } from '../src/talk/bot.ts'
import { waitFor } from './helpers.ts'
import { agent, answers, bot, comesIn, deskToken, ears, earsClosed, FOOTER, HIS_FOOTER, messages, options, posted, said, says, t, talk, thread, voiceTakes, wait } from './talk-bot-kit.ts'

test('his turn is his own message, and the answer is said to him', async () => {
  const room = await talk()
  says('How is the shop doing?')
  await posted('How is the shop doing?')
  const mine = (await messages()).find((m) => m.content === 'How is the shop doing?')!
  expect(mine.talk).toBe(true)
  expect(mine.author.id).toBe(t.config.ownerUserId)
  await answers('-# ┣ shell _count orders_', 'Forty-two orders. All paid', FOOTER)
  await waitFor(() => said.length === 2)
  expect(said).toEqual(['Forty-two orders.', 'All paid'])
  await waitFor(() => room.heard.frames > 150)
  await room.leave()
  expect(earsClosed).toBe(1)
}, 60_000)

test('speaking over the answer ends it, and the rest of it is not said', async () => {
  const room = await talk()
  says('Tell me everything.')
  await posted('Tell me everything.')
  await answers('The first part.')
  await waitFor(() => room.heard.frames > 25)
  await room.loud(1440)
  await waitFor(() => Date.now() - room.heard.last > 400)
  // His device: quieter as he begins, and then it lets go of what it holds.
  expect(room.heard.voice).toEqual(['low', 'cut'])
  await answers('The second part.', FOOTER)
  await wait(500)
  expect(said).toEqual(['The first part.'])
  // His next turn is answered again.
  says('Go on then please.')
  await posted('Go on then please.')
  await answers('Here it is.', FOOTER)
  await waitFor(() => said.includes('Here it is.'))
  await room.leave()
}, 60_000)

test('"mhm" along with the answer neither ends it nor is posted', async () => {
  const room = await talk()
  says('What did you change?')
  await posted('What did you change?')
  await answers('One thing. Another thing. A third thing.')
  await waitFor(() => room.heard.frames > 25)
  says('Mhm.')
  await answers('And a fourth.', FOOTER)
  await waitFor(() => said.includes('And a fourth.'))
  await wait(800)
  expect((await messages()).some((m) => m.content === 'Mhm.')).toBe(false)
  await room.leave()
}, 60_000)

test('a long "mhm", "yes" or cough silences the answer, and it goes on; a "yes" to a question is posted', async () => {
  const room = await talk()
  says('What else did you change?')
  await posted('What else did you change?')
  await answers('One thing. Another thing. A third thing. A fourth thing. A fifth thing. A sixth thing. A seventh thing.', FOOTER)
  await waitFor(() => room.heard.frames > 25)
  for (const word of ['MMH UM', 'Right?', '']) {
    const { frames } = room.heard
    await room.loud(760)
    await waitFor(() => Date.now() - room.heard.last > 300)
    if (word) says(word)
    await waitFor(() => room.heard.frames > frames + 60)
  }
  await waitFor(() => Date.now() - room.heard.last > 1500, { timeout: 25_000 })
  expect((await messages()).filter((m) => m.talk).slice(-1).map((m) => m.content)).toEqual(['What else did you change?'])
  // Said on its own it is an answer.
  says('Yes.')
  await posted('Yes.')
  // So it is to a question he has heard.
  const before = room.heard.frames
  await answers('Shall I delete the old ones? They are of no use. Nobody reads them.', HIS_FOOTER)
  await waitFor(() => room.heard.frames > before + 90)
  await room.loud(760)
  says('Yeah.')
  await posted('Yeah.')
  await room.leave()
}, 90_000)

test('"no" while the agent works or speaks reaches it', async () => {
  const room = await talk()
  says('Tidy up the folder')
  await posted('Tidy up the folder')
  await answers('I will delete the old files now.')
  await waitFor(() => room.heard.frames > 25)
  await room.loud(760)
  says('No.')
  await posted('No.')
  await room.leave()
}, 60_000)

test('he pauses and goes on before the answer is heard: one message, and only the answer to that is spoken', async () => {
  const room = await talk()
  const mine = async () => (await messages()).filter((m) => m.talk).map((m) => m.content)
  says('Move the yellow lamps')
  await posted('Move the yellow lamps')
  await answers('-# *using some/model ⋅ build*')
  await wait(300)
  says('to the second page.')
  await posted('Move the yellow lamps to the second page.')
  await waitFor(async () => !(await mine()).includes('Move the yellow lamps'))
  expect(await mine()).not.toContain('to the second page.')
  await answers('Moved.', HIS_FOOTER)
  await waitFor(() => said.includes('Moved.'))

  // A hub that answers slowly, and a connection that breaks between the halves, after the hub took the words. He
  // goes on twice meanwhile.
  await waitFor(() => room.heard.frames > 25 && Date.now() - room.heard.last > 400)
  const real = options.hub
  let lost = 0
  const taken: string[] = []
  const between = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk)).on('end', async () => {
      const answer = await fetch(real + req.url, { method: 'POST', headers: { authorization: req.headers.authorization!, 'content-type': 'application/json' }, body })
      const text = await answer.text()
      if (!req.url!.endsWith('/messages')) return void res.writeHead(answer.status).end(text)
      taken.push(JSON.parse(body).content)
      await wait(700)
      if (taken.at(-1) === 'the red ones' && !lost++) return void res.destroy()
      res.writeHead(answer.status).end(text)
    })
  })
  await new Promise<void>((resolve) => between.listen(0, '127.0.0.1', resolve))
  options.hub = `http://127.0.0.1:${(between.address() as AddressInfo).port}`
  try {
    says('Paint the chairs')
    await waitFor(() => taken.length === 1)
    says('the red ones')
    await waitFor(() => taken.length === 2)
    says('and only on Monday.')
    await posted('Paint the chairs the red ones and only on Monday.')
    await wait(1500)
    expect(taken).toEqual(['Paint the chairs', 'the red ones', 'the red ones', 'and only on Monday.'])
    expect((await mine()).filter((m) => /chairs|red|Monday/.test(m))).toEqual(['Paint the chairs the red ones and only on Monday.'])
  } finally {
    options.hub = real
    between.close()
  }
  await answers('Painted.', HIS_FOOTER)
  await waitFor(() => said.includes('Painted.'))

  // The agent has shown work: that stays under the words that asked for it.
  await waitFor(() => room.heard.frames > 25 && Date.now() - room.heard.last > 400)
  says('Tidy the list')
  await posted('Tidy the list')
  await answers('-# ┣ shell _ls_')
  await wait(300)
  says('but keep the first one.')
  await posted('but keep the first one.')
  expect(await mine()).toEqual(expect.arrayContaining(['Tidy the list', 'but keep the first one.']))
  await room.leave()
}, 60_000)

// Kimaki says of no message what it answers: a stopped run's last words can come after his new turn is in the thread.
test('an answer to a turn that was replaced or stopped is shown, never spoken; the answer to his last one is', async () => {
  const footer = (since: number) => `-# *main ⋅ ${Math.floor((Date.now() - since) / 1000)}s ⋅ 1% ⋅ some-model ⋅ build*`
  const room = await talk()
  // Replaced: he went on, and the answer to the half comes in that moment.
  says('Book a table for two')
  await posted('Book a table for two')
  await wait(1500)
  says('no, for six.')
  await posted('Book a table for two no, for six.')
  let began = Date.now()
  await answers('A table for two is booked.')
  await wait(2300)
  await answers('For six then.', '-# ┣ shell _book 6_', 'A table for six is booked.')
  expect(said).toEqual([])
  await answers(footer(began + 1000))
  await waitFor(() => said.length === 2)
  await wait(300)
  expect(said).toEqual(['For six then.', 'A table for six is booked.'])
  expect((await messages()).some((m) => m.content === 'A table for two is booked.')).toBe(true)

  // The run before ends by itself just after his next turn: what it said is not the answer, what follows is, at once.
  await waitFor(() => room.heard.frames > 25 && Date.now() - room.heard.last > 400)
  says('How many chairs are there?')
  await posted('How many chairs are there?')
  began = Date.now()
  await answers('-# ┣ shell _count_')
  await wait(1500)
  says('And how many lamps?')
  await posted('And how many lamps?')
  await answers('There are ten chairs.', footer(began))
  await answers('There are four lamps.')
  await waitFor(() => said.includes('There are four lamps.'))
  await answers(footer(Date.now()))

  // The run before ends while his next turn is still on its way to the hub: its words are not said either.
  await waitFor(() => room.heard.frames > 25 && Date.now() - room.heard.last > 400)
  says('How many trees are there?')
  await posted('How many trees are there?')
  began = Date.now()
  await answers('-# ┣ shell _count_')
  const real = options.hub
  let coming = false
  const slowly = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk)).on('end', async () => {
      if (req.url!.endsWith('/messages')) {
        coming = true
        await wait(1500)
      }
      const answer = await fetch(real + req.url, { method: 'POST', headers: { authorization: req.headers.authorization!, 'content-type': 'application/json' }, body })
      res.writeHead(answer.status).end(await answer.text())
    })
  })
  await new Promise<void>((resolve) => slowly.listen(0, '127.0.0.1', resolve))
  options.hub = `http://127.0.0.1:${(slowly.address() as AddressInfo).port}`
  try {
    says('And how many benches?')
    await waitFor(() => coming)
    await answers('There are three trees.')
    const channel = (await agent.channels.fetch(thread)) as TextBasedChannel & { send(m: object): Promise<unknown> }
    // A Kimaki that says which message it answers: that is his last one the hub has, and no more what he waits for.
    await channel.send({ content: 'The trees are green.', nonce: `a${(await messages()).findLast((m) => m.content === 'How many trees are there?')!.id}.abcd`, enforceNonce: true })
    await answers(footer(began))
    await posted('And how many benches?')
  } finally {
    options.hub = real
    slowly.close()
  }
  await answers('There are nine benches.')
  await waitFor(() => said.includes('There are nine benches.'))
  await answers(footer(Date.now()))

  // Nothing was at work: no wait for the end.
  await wait(2500)
  says('And tables?')
  await posted('And tables?')
  await answers('One table.')
  await waitFor(() => said.includes('One table.'))
  expect(said.join(' ')).not.toMatch(/chairs|trees|for two/)
  await answers(FOOTER)
  await room.leave()
}, 60_000)

test('a Kimaki that says which message it answers: the new answer is spoken at once, the old one never', async () => {
  const room = await talk()
  const channel = (await agent.channels.fetch(thread)) as TextBasedChannel & { send(m: { content: string; nonce: string; enforceNonce: boolean }): Promise<unknown> }
  const answer = async (content: string, to: string) => channel.send({ content, nonce: `a${(await messages()).findLast((m) => m.content === to)!.id}.${Math.random().toString(36).slice(2, 6).padEnd(4, 'x')}`, enforceNonce: true })
  says('How many doors are there?')
  await posted('How many doors are there?')
  await answers('-# ┣ shell _count_')
  await wait(300)
  says('And how many windows?')
  await posted('And how many windows?')
  await answer('There are three doors.', 'How many doors are there?')
  // No end of a run yet.
  await answer('There are nine windows.', 'And how many windows?')
  await answer('Two are open.', 'And how many windows?')
  await waitFor(() => said.includes('Two are open.'))
  // Late, when nothing is held any more.
  await answer('One door is locked.', 'How many doors are there?')
  await answers(HIS_FOOTER)
  await wait(500)
  expect(said).toEqual(['There are nine windows.', 'Two are open.'])
  await room.leave()
}, 60_000)

test('while he speaks the answer waits; after a cough or a "mhm" it is spoken, whole', async () => {
  const room = await talk()
  says('Is it done?')
  await posted('Is it done?')
  voiceTakes(300)
  await answers('It is done.', FOOTER)
  await room.loud(1500)
  expect(room.heard.frames).toBe(0)
  says('Mhm.')
  await waitFor(() => room.heard.frames > 80)
  expect(said).toEqual(['It is done.'])
  expect((await messages()).some((m) => m.content === 'Mhm.')).toBe(false)
  await room.leave()
}, 60_000)

test('a thought that breaks off is one turn with what comes after it', async () => {
  const room = await talk()
  says('Put it on the')
  await wait(900)
  says('front page.')
  await posted('Put it on the front page.')
  await room.leave()
}, 60_000)

test('what looks like a secret is refused by the hub, and he is told', async () => {
  const room = await talk()
  says(`My key is ghp_${'a1B2c3D4e5'.repeat(4).slice(0, 36)} okay.`)
  await waitFor(() => said.length)
  expect(said).toEqual(['I could not send that to the thread.'])
  await room.leave()
}, 60_000)

test('an answer that comes while the last of it is being made is said too', async () => {
  const room = await talk()
  says('Is it ready now?')
  await posted('Is it ready now?')
  voiceTakes(600)
  await answers('It is ready.', FOOTER)
  await waitFor(() => said.length === 1)
  await answers('One more thing.', FOOTER)
  await waitFor(() => said.length === 2)
  voiceTakes(0)
  // Both, whole: two sentences of two seconds each.
  await waitFor(() => room.heard.frames >= 195)
  await room.leave()
}, 60_000)

test('with his next turn the agent learns what he has not heard, from where the voice stopped, and only once', async () => {
  const told: Array<string[] | undefined> = []
  const post = t.hub.api.postMessage.bind(t.hub.api)
  t.hub.api.postMessage = (v, channel, body, how) => (told.push(how?.unheard), post(v, channel, body, how))
  const room = await talk()
  try {
    says('What is new today?')
    await posted('What is new today?')
    await answers('This one he hears to the end.', FOOTER)
    await waitFor(() => room.heard.frames > 90)
    await waitFor(() => Date.now() - room.heard.last > 300)
    await answers('This is said. Here he speaks over it, and what comes from here on until its end he does not hear at all.')
    await waitFor(() => said.length === 3)
    await waitFor(() => room.heard.frames > 130 && Date.now() - room.heard.last < 100)
    await wait(2300)
    await room.loud(1440)
    await answers('-# ┣ shell _Run the tests_', 'The shop is down since noon.', FOOTER)
    await wait(300)
    says('And what about the lamps?')
    await posted('And what about the lamps?')
    says('Are you still there now?')
    await waitFor(() => told.length === 3)
    expect(told).toEqual([[], ['Here he speaks over it, and what comes from here on until', 'The shop is down since noon.'], expect.anything()])
    // He paused only: both halves are one message, and it brings the same.
    expect(told[2]).toEqual(told[1])
  } finally {
    t.hub.api.postMessage = post
    await room.leave()
  }
}, 60_000)

// The agent's Kimaki tells the hub its answer as it writes it (live-runs.ts).
let told = 0
const writes = (run: string, block: string, offset: number, text: string) => liveRun({ run, answer: { block, offset, text } })
const stops = (run: string) => liveRun({ run, reasoning: null, tools: [] })
async function liveRun(body: object) {
  const response = await fetch(`http://127.0.0.1:${t.hub.port}/hub/live/${thread}`, { method: 'PUT', headers: { authorization: `Bot ${deskToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ seq: ++told, ...body }) })
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`)
}

test('the answer is said as it is written, once, and what the posted messages add to it as well', async () => {
  const room = await talk()
  try {
    says('How are the lamps doing?')
    await posted('How are the lamps doing?')
    await writes('r1', 'a', 0, 'All forty are packed. The van')
    await waitFor(() => said.length === 1)
    await writes('r1', 'a', 29, ' comes at two. Anything')
    await waitFor(() => said.length === 2)
    // Its first part is posted, and it goes on after some work.
    await answers('All forty are packed. The van comes at two. Anything else?')
    await writes('r1', 'a', 0, 'All forty are packed. The van comes at two. Anything else?')
    await writes('r1', 'b', 0, 'I call him now:')
    await answers('I call him now:', '-# ┣ shell _call the van_')
    await waitFor(() => said.length === 4)
    await writes('r1', 'c', 0, 'He is on his way')
    await stops('r1')
    await answers('He is on his way', HIS_FOOTER)
    await waitFor(() => said.length === 5)
    await wait(400)
    expect(said).toEqual(['All forty are packed.', 'The van comes at two.', 'Anything else?', 'I call him now,', 'He is on his way'])
    // A run he asked for by typing, which tells nothing while it writes: its messages are said, and why it stopped.
    await answers('This one is only posted.', FOOTER)
    await waitFor(() => said.length === 6)
    await writes('r2', 'a', 0, 'I begin now.')
    await waitFor(() => said.length === 7)
    await stops('r2')
    await answers('I begin now.', '-# ✗ The model is not there. Try again later')
    await waitFor(() => said.length === 8)
    expect(said.slice(5)).toEqual(['This one is only posted.', 'I begin now.', 'The agent could not go on, The model is not there.'])
  } finally {
    await room.leave()
  }
}, 60_000)

test('the run is over before its last words are told: they are said from its last message, once, and what he heard counts', async () => {
  const unheard: Array<string[] | undefined> = []
  const post = t.hub.api.postMessage.bind(t.hub.api)
  t.hub.api.postMessage = (v, channel, body, how) => (unheard.push(how?.unheard), post(v, channel, body, how))
  const room = await talk()
  try {
    says('How many legs has a spider?')
    await posted('How many legs has a spider?')
    await writes('e1', 'a', 0, '')
    await stops('e1')
    await wait(200)
    await answers('A spider has eight legs.', HIS_FOOTER)
    await waitFor(() => said.length === 1)
    says('And where does it live?')
    await posted('And where does it live?')
    // Cut off in a word; the message comes first, the news of the end after it.
    await writes('e2', 'a', 0, 'It lives in a web. It is ma')
    await answers('It lives in a web. It is made of silk.', HIS_FOOTER)
    await stops('e2')
    await waitFor(() => said.length === 3)
    await wait(3500)
    expect(said).toEqual(['A spider has eight legs.', 'It lives in a web.', 'It is made of silk.'])
    await waitFor(() => Date.now() - room.heard.last > 1000)
    says('Thank you.')
    await posted('Thank you.')
    expect(unheard.at(-1) ?? []).toEqual([])
    // One word, and a long answer that lacks its last one.
    await writes('e4', 'a', 0, '')
    await stops('e4')
    await answers('Gladly.', HIS_FOOTER)
    await waitFor(() => said.at(-1) === 'Gladly.')
    says('Tell me more of them.')
    await posted('Tell me more of them.')
    const long = `${'They sit in a corner and wait for a fly. '.repeat(12)}Most of them are harmless.`
    await writes('e5', 'a', 0, long.slice(0, -9))
    await stops('e5')
    await answers(long, HIS_FOOTER)
    await waitFor(() => said.at(-1) === 'Most of them are harmless.')
    expect(said).toHaveLength(4 + 13)
    said.splice(3)
    says('Thanks again.')
    await posted('Thanks again.')
    // No message comes: what was written is said all the same.
    await writes('e3', 'a', 0, 'You are welcome')
    await stops('e3')
    await waitFor(() => said.length === 4)
    expect(said[3]).toBe('You are welcome')
  } finally {
    t.hub.api.postMessage = post
    await answers(FOOTER)
    await room.leave()
  }
}, 60_000)

test('a short answer after a look is in no writing, and is said; the next run does not take the last words of the one before it', async () => {
  const room = await talk()
  try {
    says('Is the door shut?')
    await posted('Is the door shut?')
    await writes('k1', 'a', 0, 'Let me look:')
    await answers('Let me look:')
    await stops('k1')
    await answers('It is.', HIS_FOOTER)
    await waitFor(() => said.length === 2)
    expect(said).toEqual(['Let me look,', 'It is.'])
    says('And the window?')
    await posted('And the window?')
    await writes('k2', 'a', 0, 'That one is open')
    await stops('k2')
    await writes('k3', 'a', 0, 'Now it is shut. ')
    await waitFor(() => said.length === 4)
    expect(said.slice(2)).toEqual(['That one is open', 'Now it is shut.'])
    await stops('k3')
    await answers('Now it is shut.', FOOTER)
    // Why it stopped is said once, also where nothing was written yet, whichever is told first.
    await writes('k4', 'a', 0, '')
    await stops('k4')
    await answers('-# ✗ The model is not there. Try again later')
    await waitFor(() => said.length === 5)
    await writes('k5', 'a', 0, 'I begin now.')
    await waitFor(() => said.length === 6)
    await answers('I begin now.', '-# ✗ The model is not there. Try again later')
    await stops('k5')
    await wait(3500)
    expect(said.slice(4)).toEqual(['The agent could not go on, The model is not there.', 'I begin now.', 'The agent could not go on, The model is not there.'])
  } finally {
    await answers(FOOTER)
    await room.leave()
  }
}, 60_000)

test('written on after his turn stopped it: not said; and the agent learns what of it he has not heard', async () => {
  const unheard: Array<string[] | undefined> = []
  const post = t.hub.api.postMessage.bind(t.hub.api)
  t.hub.api.postMessage = (v, channel, body, how) => (unheard.push(how?.unheard), post(v, channel, body, how))
  const room = await talk()
  try {
    says('Tell me about the garden.')
    await posted('Tell me about the garden.')
    await writes('g1', 'a', 0, 'The roses are cut. The hedge and the lawn come next week, and after that the pond and the old shed by the wall are to be done.')
    await waitFor(() => room.heard.frames > 130 && Date.now() - room.heard.last < 100)
    await room.loud(1440)
    await answers('The roses are cut. The hedge and the lawn come next week, and after that the pond and the old shed by the wall are to be done.')
    await waitFor(async () => (await messages()).some((m) => m.content.startsWith('The roses')))
    await wait(200)
    says('And who pays for it?')
    await posted('And who pays for it?')
    expect(unheard.at(-1)).toEqual(['The hedge and the lawn come next week, and after that the'])
    const before = said.length
    await writes('g1', 'b', 0, 'This is still the garden.')
    await stops('g1')
    await writes('g2', 'a', 0, 'You do.')
    await stops('g2')
    await waitFor(() => said.length > before)
    await wait(300)
    expect(said.slice(before)).toEqual(['You do.'])
  } finally {
    t.hub.api.postMessage = post
    await room.leave()
  }
}, 60_000)

test('he comes while an answer is being written: what stands already is not said, the sentence he comes in on is, whole', async () => {
  await answers(FOOTER, 'Working on it.')
  await writes('m1', 'a', 0, 'This was before him. He comes in')
  const ws = comesIn()
  try {
    await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject))
    await waitFor(() => bot.openRooms.includes(thread) && ears)
    await wait(300)
    await writes('m1', 'a', 32, ' here')
    await writes('m1', 'a', 37, '. And this is new.')
    await stops('m1')
    await waitFor(() => said.length === 2)
    expect(said).toEqual(['He comes in here.', 'And this is new.'])
  } finally {
    ws.close()
    await waitFor(() => bot.openRooms.length === 0)
    await answers(FOOTER)
  }
}, 60_000)

test('each turn tells that what stands under a line is not said', async () => {
  const bodies: unknown[] = []
  const hub = http.createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    bodies.push(JSON.parse(body))
    res.end('{"id":"7"}')
  })
  await new Promise<void>((resolve) => hub.listen(0, '127.0.0.1', resolve))
  try {
    const at = { hub: `http://127.0.0.1:${(hub.address() as AddressInfo).port}`, token: 'x' }
    expect(await postTurn(at, { threadId: '1', userId: '2' }, 'Go on')).toEqual({ id: '7' })
    expect(await postTurn(at, { threadId: '1', userId: '2' }, 'and on', [], '7')).toEqual({ id: '7' })
    expect(bodies).toMatchObject([{ content: 'Go on', line: true }, { content: 'and on', line: true, joins: '7' }])
  } finally {
    hub.close()
  }
})
