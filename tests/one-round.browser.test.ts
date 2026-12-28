// The line to the hub is opened with the app's first questions, and its first state says that nothing fell between the two:
// so a start asks for each thing once. Before, all of it was asked for again as the line greeted, and drawn again.
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import type { Page } from 'playwright-core'
import type { TextChannel } from 'discord.js'
import { api, type HubState, type Line, type Message } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

// Read a second time (the hub had forgotten what this device has), the state covers more than it holds.
test('what was said before the state was read is said all the same where the state does not count it', () => {
  const said: string[] = [], off = store.onEvent((t, d) => { if (d?.id) said.push(`${t} ${d.id}`) })
  const line: Line = { id: 'page', held: 0, last: () => 4, whole: () => true }
  const heard = [['THREAD_JOB', 1], ['MESSAGE_CREATE', 2], ['THREAD_COUNT', 3], ['THREAD_JOB', 4]].map(([t, s]) => [t, { id: String(s), thread_id: '8', channel_id: '8' }, s])
  store['line'] = { close: () => {}, waits: true, heard, greeted: { line } } as never
  store['hearLine']({ page: 3 })
  off()
  store.closeLine()
  expect(said).toEqual(['THREAD_JOB 1', 'THREAD_JOB 4'])
})

describe('the page asked for with the first state', () => {
  // Another chat for each: the store knows of the last one what was told of it.
  let id = '800'
  const at = (n: number) => String(BigInt(n) << 22n)
  const row = (n: number, content: string) => ({ id: at(n), channel_id: id, content, timestamp: new Date(n).toISOString(), author: { id: '2', username: 'Sam' } }) as Message
  const counted = (n: number) => ({ instance: 'one', versions: { [id]: n } })
  /** The first state and the page beside it, each with what the hub had counted in the chat by then. */
  function start(state: number, page: number) {
    id = String(Number(id) + 1)
    store['data'].messages = {}
    store['data'].state = { me: { id: '1' }, bot: { id: '3' }, guild: { id: '4' }, users: [], channels: [{ id, type: 0, guild_id: '4', name: 'one' }], threads: [], history: counted(state) } as unknown as HubState
    store['first'] = store['wholeStart'] = undefined
    store['early'].set(id, { page: Promise.resolve({ messages: [row(1, 'before')], hasMore: false, history: counted(page) }), stop: new AbortController() })
    vi.stubGlobal('window', globalThis)
    const again = vi.spyOn(api, 'messages').mockResolvedValue({ messages: [row(1, 'before'), row(2, 'since')], hasMore: false, history: counted(9) })
    store['line'] = { close: () => {}, waits: true, heard: [], greeted: { line: { id: 'page', held: 0, last: () => 0, whole: () => true } } } as never
    return again
  }
  const shows = () => store['data'].messages[id]?.list.map((m) => m.content)
  const greet = () => store['hearLine']({ page: 0 })
  afterEach(() => {
    store.closeLine()
    store['dropEarly']()
    store['data'].messages = {}
    store['data'].state = null
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  test('told between the greeting and his opening of the chat, a message is in it', async () => {
    const again = start(1, 1)
    greet()
    store.apply('MESSAGE_CREATE', row(2, 'since'))
    await store.loadMessages(id)
    await vi.waitFor(() => expect(shows()).toEqual(['before', 'since']))
    expect(again).toHaveBeenCalledTimes(1)
  })
  test('told and changed before he opened the chat, a message is in it too, and one deleted asks for nothing', async () => {
    let again = start(1, 1)
    greet()
    store.apply('MESSAGE_CREATE', row(2, 'sinc'))
    store.apply('MESSAGE_UPDATE', { ...row(2, 'since'), edited_timestamp: new Date(3).toISOString() })
    await store.loadMessages(id)
    await vi.waitFor(() => expect(shows()).toEqual(['before', 'since']))
    expect(again).toHaveBeenCalledTimes(1)
    vi.restoreAllMocks()
    again = start(1, 1)
    greet()
    store.apply('MESSAGE_CREATE', row(2, 'since'))
    store.apply('MESSAGE_DELETE', { id: at(2), channel_id: id })
    await store.loadMessages(id)
    expect(shows()).toEqual(['before'])
    expect(again).toHaveBeenCalledTimes(0)
  })
  for (const [when, first] of [['before he opened the chat', true], ['after it', false]] as const) {
    test(`the line greeted ${when}: read again only where the state counts what the page does not have`, async () => {
      for (const [page, asks] of [[1, 0], [0, 1]] as const) {
        const again = start(1, page)
        if (first) greet()
        await store.loadMessages(id)
        if (!first) greet()
        await vi.waitFor(() => expect(shows()).toEqual(asks ? ['before', 'since'] : ['before']))
        expect(again).toHaveBeenCalledTimes(asks)
        vi.restoreAllMocks()
      }
    })
  }
})

describe('a start', () => {
  let f: Fold
  beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
  afterAll(async () => { await f?.stop() })

  const ONCE = ['/client/state', '/client/overview', '/client/schedules', '/client/bookmarks', '/client/routines', '/client/services', '/client/requests', '/client/hub/update', '/messages']
  /** Of messages those of the chat he opens: the next unread ones are read behind it (next-chats.ts). */
  const asks = (p: Page, { id }: TextChannel) => {
    const all: string[] = []
    p.on('request', (r) => { const { pathname } = new URL(r.url()); if (r.method() === 'GET' && (!pathname.endsWith('/messages') || pathname.includes(id))) all.push(ONCE.find((one) => (one.startsWith('/client') ? pathname === one : pathname.endsWith(one))) ?? '') })
    return () => ONCE.map((one) => `${one} ${all.filter((a) => a === one).length}`)
  }
  /** The line, not open before `open`. In an app it is the shell's: `long` open before its page, which it greets by itself,
   *  or as late as a page's own. */
  const stream = async (p: Page, long: boolean) => {
    const go = Promise.withResolvers<void>()
    if (!long) {
      await p.routeWebSocket('**/client/events', async (client) => {
        await go.promise
        client.connectToServer()
      })
      return go.resolve
    }
    const shell = await p.context().newPage(), heard: string[] = []
    let page: { send: (raw: string) => void } | undefined
    await shell.exposeFunction('told', (raw: string) => { page ? page.send(raw) : heard.push(raw) })
    await shell.goto(`${f.origin}/theme.js`)
    await shell.evaluate(`new WebSocket(location.origin.replace('http', 'ws') + '/client/events').onmessage = (m) => told(m.data)`)
    await expect.poll(() => heard.length).toBeGreaterThan(0)
    // What it heard before its page is not told to it.
    await p.routeWebSocket('**/client/events', (client) => {
      client.send(JSON.stringify({ t: 'HELLO', d: {} }))
      page = client
    })
    return go.resolve
  }
  const said = (p: Page, words: string) => p.locator('.messages .message', { hasText: words })
  let n = 0
  const channel = async (words: string) => {
    const made = (await (f.demo.kimaki as TextChannel).guild.channels.create({ name: `one-round-${++n}` })) as TextChannel
    await f.hub.store.markRead(f.owner, [[made.id, (await made.send(words)).id]])
    return made
  }

  test.skipIf(!behaviour)('beside more windows of this device: asks for each thing once', async () => {
    const at = await channel('Before the start'), p = await f.page('desktop'), others = await p.context().newPage()
    await others.goto(`${f.origin}/theme.js`)
    await others.evaluate(`Promise.all(Array.from({ length: 6 }, () => new Promise((open) => { new WebSocket(location.origin.replace('http', 'ws') + '/client/events').onmessage = open })))`)
    const asked = asks(p, at), state = p.waitForResponse((r) => r.url().endsWith('/client/state'))
    await p.goto(`${f.origin}/#/c/${at.id}`)
    // So many are said as a piece of the state, not beside it.
    expect(Object.keys((await (await state).json()).checkpoint.pieces.lines[0][1]).length).toBeGreaterThan(6)
    await said(p, 'Before the start').waitFor()
    await p.waitForTimeout(2500)
    expect(asked()).toEqual(ONCE.map((one) => `${one} 1`))
    await p.context().close()
  }, 60_000)

  const WAYS = [['a browser', {}, false], ['an app whose line was open long before', { ios: true }, true], ['an app whose line opens later', { ios: true }, false]] as const
  for (const [mode, app, long] of WAYS) {
    test.skipIf(!behaviour)(`${mode}: asks for each thing once`, async () => {
      const at = await channel('Before the start'), p = await f.page('desktop', {}, app)
      ;(await stream(p, long))()
      // The first start of a device, and one that knows what to ask before its script is read.
      for (const start of [() => p.goto(`${f.origin}/#/c/${at.id}`), () => p.reload()]) {
        const asked = asks(p, at)
        await start()
        await said(p, 'Before the start').waitFor()
        await p.waitForTimeout(2500)
        expect(asked()).toEqual(ONCE.map((one) => `${one} 1`))
        p.removeAllListeners('request')
      }
      // And the line speaks.
      await at.send('Told by the line')
      await said(p, 'Told by the line').waitFor()
      await p.context().close()
    }, 60_000)

    test.skipIf(!behaviour)(`${mode}: what happens between its state and its line is there, and counted once`, async () => {
      const at = await channel('Before the start'), other = await channel('Read'), p = await f.page('desktop', {}, app)
      const open = await stream(p, long), asked = asks(p, at), state = p.waitForResponse((r) => r.url().endsWith('/client/state'))
      await p.goto(`${f.origin}/#/c/${at.id}`)
      await state
      await said(p, 'Before the start').waitFor()
      await at.send('Between the two')
      const mention = await other.send(`<@${f.owner}> between the two`)
      open()
      await said(p, 'Between the two').waitFor()
      const row = p.locator(`.sidebar [data-nav="${other.id}"]`)
      await expect.poll(() => row.locator('.count, .badge').allInnerTexts()).toEqual(['1'])
      expect(await said(p, 'Between the two').count()).toBe(1)
      await p.waitForTimeout(1500)
      expect(asked().slice(0, 2)).toEqual(['/client/state 1', '/client/overview 1'])
      // Read on another device: it hears of that too.
      await f.hub.store.markRead(f.owner, [[other.id, mention.id]])
      await p.context().close()
    }, 60_000)
  }
})
