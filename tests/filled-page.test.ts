// The newest page of a chat fills the screen: an agent's steps fold into one row (tool-line.ts), and fifty of them opened
// the chat with outlines over it, and a second question.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startDemoBot } from './demo-bot.ts'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let demo: Awaited<ReturnType<typeof startDemoBot>>
let phone: TestDevice
beforeAll(async () => {
  t = await startTestHub()
  demo = await startDemoBot(t.hub)
  phone = await pairedDevice(t.hub)
}, 60_000)
afterAll(async () => {
  await demo?.stop()
  await t?.cleanup()
})

test('a newest page of steps that fold to a few rows brings the page above it', async () => {
  const channel = await demo.kimaki.guild.channels.create({ name: 'steps', parent: demo.kimaki.parentId })
  const sent: string[] = []
  const say = async (n: number, text: (i: number) => string) => { for (let i = 0; i < n; i++) sent.push((await channel.send(text(i))).id) }
  const asked = async (query: string) => {
    const page = await phone.json(`/client/channels/${channel.id}/messages${query}`) as { messages: Array<{ id: string }>; hasMore: boolean }
    return { ids: page.messages.map((m) => m.id), hasMore: page.hasMore }
  }
  await say(60, (i) => `Said ${i}`)
  expect(await asked('?limit=50')).toEqual({ ids: sent.slice(-50), hasMore: true })
  await say(45, (i) => `-# ┣ shell _check ${i}_`)
  expect(await asked('?limit=50')).toEqual({ ids: sent.slice(-100), hasMore: true })
  expect(await asked('?limit=50&read=0')).toEqual({ ids: sent.slice(-100), hasMore: true })
  // What is asked for by number, or from a place on, is what comes.
  expect(await asked('?limit=40')).toEqual({ ids: sent.slice(-40), hasMore: true })
  expect(await asked(`?before=${sent.at(-1)}`)).toEqual({ ids: sent.slice(-51, -1), hasMore: true })
}, 60_000)
