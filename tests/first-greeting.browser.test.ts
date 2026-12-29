// The app starts on a state it reads, and only then does its event connection greet it. What changed in between is in
// neither, so everything is asked for again at that greeting. What was asked for before it and is still on its way
// is shown when it lands all the same: put away, a person on a slow line waited for his first messages one answer
// longer. Any later greeting comes after a lost line, and there an older answer still counts for nothing.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Page } from 'playwright-core'
import type { TextChannel } from 'discord.js'
import { api, type HubState, type HubStateIn, type Message } from '../web/src/api.ts'
import { store } from '../web/src/store.ts'
import { isHeld } from '../src/held-line.ts'
import { behaviour, MODES, startFold, type Fold } from './fold-kit.ts'

describe('the store', () => {
  const row = (id: string, content = id) => ({ id, content, channel_id: '8', author: { id: '7' } } as Message)
  const page = () => Promise.withResolvers<Awaited<ReturnType<typeof api.messages>>>()
  const session = { id: '8', machine: 'desk', state: 'busy' } as never
  const chat = (permissions = '68608') => ({ id: '8', parent_id: '5', type: 11, permissions })
  beforeEach(() => vi.stubGlobal('window', globalThis))
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  function setup() {
    const s = new (store.constructor as new () => typeof store)()
    s.data.state = { bot: { id: '1' }, me: { id: '2' }, guilds: [], channels: [], threads: [chat()] } as unknown as HubState
    const state = Promise.withResolvers<void>()
    vi.spyOn(s, 'loadState').mockReturnValue(state.promise)
    const greet = () => { s.setOnline(true); return s.resync(true) }
    const shown = () => s.data.messages['8']?.list.map((m) => m.content), read = vi.spyOn(api, 'messages')
    // The question is out before this returns: what the device kept is looked for first.
    const ask = async (options?: Parameters<typeof s.loadMessages>[1]) => {
      const before = read.mock.calls.length, over = s.loadMessages('8', options)
      await vi.waitFor(() => expect(read.mock.calls.length).toBe(before + 1))
      return { over }
    }
    return { s, state, close: s.show('8'), read, ask, greet, shown }
  }

  test('the first messages show when they land, and are read again for what came before the greeting', async () => {
    const { s, state, close, read, ask, greet, shown } = setup()
    const first = page(), again = page()
    read.mockReturnValueOnce(first.promise).mockReturnValueOnce(again.promise)
    const opened = (await ask()).over
    const resume = greet()
    first.resolve({ messages: [row('11')], hasMore: false })
    await opened
    expect(shown()).toEqual(['11'])
    expect(read).toHaveBeenCalledOnce()
    state.resolve()
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    again.resolve({ messages: [row('11'), row('12', 'in the gap')], hasMore: false })
    await resume
    expect(shown()).toEqual(['11', 'in the gap'])
    close()
  })

  test('first messages that are slower than the state are waited for, not asked for anew', async () => {
    const { s, state, close, read, ask, greet, shown } = setup()
    const first = page(), again = page()
    read.mockReturnValueOnce(first.promise).mockReturnValueOnce(again.promise)
    const opened = (await ask()).over
    const resume = greet()
    state.resolve()
    await resume
    expect(read).toHaveBeenCalledOnce()
    expect(read.mock.calls[0]![2]?.aborted).toBe(false)
    first.resolve({ messages: [row('11')], hasMore: false })
    await opened
    expect(shown()).toEqual(['11'])
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    again.resolve({ messages: [row('12', 'in the gap')], hasMore: false })
    await vi.waitFor(() => expect(shown()).toEqual(['in the gap']))
    expect(s.data.messages['8']!.loading).toBe(false)
    close()
  })

  test('until they are read again he has read no further than they reach, and a second read that fails is tried again', async () => {
    vi.useFakeTimers()
    try {
      const { s, state, close, read, ask, greet, shown } = setup()
      const first = page()
      read.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error('the line'))
        .mockResolvedValue({ messages: [row('11'), row('12', 'in the gap'), row('13', 'live')], hasMore: false })
      vi.spyOn(api, 'markRead').mockResolvedValue({})
      const opened = (await ask()).over
      const resume = greet()
      first.resolve({ messages: [row('11')], hasMore: false })
      await opened
      s.apply('MESSAGE_CREATE', row('13', 'live'))
      s.reached('8', '13')
      expect(s.data.seen['8']).toBe('11')
      state.resolve()
      await resume
      expect(read).toHaveBeenCalledTimes(2)
      expect(shown()).toContain('11')
      await vi.advanceTimersByTimeAsync(2500)
      expect(read).toHaveBeenCalledTimes(3)
      expect(shown()).toEqual(['11', 'in the gap', 'live'])
      expect(s.data.messages['8']!.staleFrom).toBeUndefined()
      close()
    } finally { vi.useRealTimers() }
  })

  test('messages that came live while the first were on their way stand after them', async () => {
    const { s, close, read, ask, greet, shown } = setup()
    const first = page()
    read.mockReturnValueOnce(first.promise)
    const opened = (await ask()).over
    void greet()
    s.apply('MESSAGE_CREATE', row('13', 'live'))
    s.apply('MESSAGE_DELETE', { id: '11', channel_id: '8' })
    first.resolve({ messages: [row('11'), row('12')], hasMore: false })
    await opened
    expect(shown()).toEqual(['12', 'live'])
    close()
  })

  test.each(['no history', 'gone'] as const)('messages are not shown once the state has taken the right to them: %s', async (kind) => {
    const { s, state, close, read, ask, greet, shown } = setup()
    const first = page()
    read.mockReturnValueOnce(first.promise).mockRejectedValue(new Error('refused'))
    const opened = (await ask()).over
    const resume = greet()
    s.data.state = { ...s.data.state!, threads: kind === 'gone' ? [] : [chat('1024')] } as HubState
    state.resolve()
    await resume
    first.resolve({ messages: [row('11')], hasMore: false })
    await opened
    expect(shown() ?? []).toEqual([])
    close()
  })

  test('nor of a chat not known when they were asked for, and gone from the state that came since; nor its links', async () => {
    const { s, state, close, read, ask, greet, shown } = setup()
    const first = page(), links = Promise.withResolvers<Awaited<ReturnType<typeof api.links>>>()
    vi.spyOn(api, 'links').mockReturnValue(links.promise)
    s.data.state = { ...s.data.state!, threads: [] }
    read.mockReturnValueOnce(first.promise).mockRejectedValue(new Error('refused'))
    const opened = (await ask()).over, linked = s.loadLinks('8')
    const resume = greet()
    state.resolve()
    await resume
    first.resolve({ messages: [row('11')], hasMore: false })
    links.resolve({ links: [{ id: '1' }] } as never)
    await Promise.all([opened, linked])
    expect(shown() ?? []).toEqual([])
    expect(s.data.links['8']).toBeUndefined()
    close()
  })

  test('the page a device kept is caught up by the answer on its way, and then read again', async () => {
    const { s, state, close, read, ask, greet, shown } = setup()
    s.data.messages['8'] = { list: [row('10'), row('11')], staleFrom: '11', hasMore: true, kept: true, loading: false }
    const first = page()
    read.mockReturnValueOnce(first.promise).mockResolvedValue({ messages: [row('11'), row('12'), row('13', 'in the gap')], hasMore: true })
    const catchUp = (await ask({ refresh: true, inPlace: true })).over
    const resume = greet()
    first.resolve({ messages: [row('11'), row('12')], hasMore: true })
    await catchUp
    expect(shown()).toEqual(['10', '11', '12'])
    state.resolve()
    await resume
    expect(shown()).toEqual(['10', '11', '12', 'in the gap'])
    expect(s.data.messages['8']).toMatchObject({ loading: false, staleFrom: undefined })
    close()
  })

  test('the overview and the links asked for before the greeting stand', async () => {
    const { s, close, greet } = setup()
    const overview = Promise.withResolvers<Awaited<ReturnType<typeof api.overview>>>(), links = Promise.withResolvers<Awaited<ReturnType<typeof api.links>>>()
    vi.spyOn(api, 'overview').mockReturnValue(overview.promise)
    vi.spyOn(api, 'links').mockReturnValue(links.promise)
    const asked = [s.loadOverview(), s.loadLinks('8')]
    void greet()
    overview.resolve({ machines: [], sessions: [session] })
    links.resolve({ links: [{ id: '1' }] } as never)
    await Promise.all(asked)
    expect(s.data.sessions['8']).toMatchObject({ state: 'busy' })
    expect(s.data.links['8']).toBe(1)
    close()
  })

  test.each(['before the greeting', 'after it', 'after the state read at it', 'after a line that was lost', 'and it failed'] as const)('the chat in the address is asked for with the state; it opens %s', async (when) => {
    const { s, close, read, ask, greet, shown } = setup()
    const known = s.data.state, first = page(), counts = when === 'before the greeting' || when === 'after it'
    read.mockReturnValueOnce(first.promise).mockResolvedValue({ messages: [row('11'), row('12', 'asked anew')], hasMore: false })
    s.data.state = null
    s.askFirst('8', Promise.resolve())
    s.data.state = known
    expect(read).toHaveBeenCalledOnce()
    const signal = read.mock.calls[0]![2]!
    if (when !== 'before the greeting' && when !== 'and it failed') void greet()
    if (when === 'after the state read at it') s.data.presencePending = false
    if (when === 'after a line that was lost') { s.setOnline(false); void greet() }
    if (when === 'and it failed') first.reject(new Error('signed in only now'))
    const opened = counts ? s.loadMessages('8') : (await ask()).over
    if (when === 'before the greeting') void greet()
    if (when !== 'and it failed') first.resolve({ messages: [row('11')], hasMore: false })
    await opened
    expect(shown()).toEqual(counts ? ['11'] : ['11', 'asked anew'])
    expect(read).toHaveBeenCalledTimes(counts ? 1 : 2)
    expect(signal.aborted).toBe(!counts && when !== 'and it failed')
    // What came between that answer and the greeting is still missing after the last of it.
    expect(s.data.messages['8']!.staleFrom).toBe(counts ? '11' : undefined)
    close()
  })

  test('all that a device kept is read again, not only as much as the hub gives at a time', async () => {
    const { s, close, read, ask } = setup()
    const list = Array.from({ length: 150 }, (_, i) => row(String(1000 + i)))
    s.data.messages['8'] = { list, staleFrom: '1149', hasMore: true, kept: true, loading: false }
    const after = vi.spyOn(api, 'messagesAfter').mockImplementation(async (_channel, id) => {
      const rest = list.filter((m) => BigInt(m.id) > BigInt(id) && m.id !== '1120').map((m) => (m.id === '1130' ? { ...m, content: 'edited since' } : m))
      return { messages: rest.slice(0, 100), hasMore: rest.length > 100 } as never
    })
    read.mockResolvedValue({ messages: [row('2000')], hasMore: true })
    await (await ask({ refresh: true, inPlace: true })).over
    await vi.waitFor(() => expect(s.data.messages['8']!.list.find((m) => m.id === '1130')?.content).toBe('edited since'))
    expect(after).toHaveBeenCalledTimes(2)
    expect(s.data.messages['8']!.list.some((m) => m.id === '1120')).toBe(false)
    expect(s.data.messages['8']!.list).toHaveLength(150)
    close()
  })

  test.each(['a try that failed before it', 'a lost line', 'a missed frame', 'a change of access'] as const)('after %s an older answer counts for nothing', async (kind) => {
    const { s, close, read, ask, greet, shown } = setup()
    const overview = Promise.withResolvers<Awaited<ReturnType<typeof api.overview>>>()
    vi.spyOn(api, 'overview').mockReturnValue(overview.promise)
    const first = page()
    read.mockReturnValueOnce(first.promise).mockReturnValue(page().promise)
    if (kind === 'a try that failed before it') s.setOnline(false)
    else if (kind !== 'a change of access') void greet()
    const opened = (await ask()).over, asked = s.loadOverview()
    if (kind === 'a lost line') s.setOnline(false)
    if (kind === 'a missed frame') void s.resync()
    else void greet()
    if (kind === 'a change of access') s.apply('ACCESS_CHANGED', { guild_id: '*' })
    first.resolve({ messages: [row('11')], hasMore: false })
    overview.resolve({ machines: [], sessions: [session] })
    await Promise.all([opened, asked])
    window.clearTimeout(s['accessTimer'])
    window.clearTimeout(s['overviewRetry'])
    expect(shown() ?? []).toEqual([])
    expect(s.data.sessions['8']).toBeUndefined()
    close()
  })

  test('a message the state counted has ended what its writer typed, and nobody else\'s', () => {
    const { s, close } = setup()
    const line = { id: 'mine', last: () => 3, held: 0, whole: () => true }
    // What was heard before that state was in, each with its number: it was read after the third.
    const heard = [['TYPING_START', { channel_id: '8', user_id: '7' }, 1], ['TYPING_START', { channel_id: '8', user_id: '9' }, 2], ['MESSAGE_CREATE', row('11'), 3]]
    const own = s as unknown as { line: unknown; hearLine: (lines: Record<string, number>) => void }
    own.line = { close: () => {}, waits: true, greeted: { line }, heard }
    own.hearLine({ mine: 3 })
    expect(Object.keys(s.data.typing['8'] ?? {})).toEqual(['9'])
    close()
  })

  test('another person who signs in has a first greeting of his own, and nothing of the one before', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })
    const s = new (store.constructor as new () => typeof store)()
    const state = (me: string) => ({ bot: { id: '1' }, me: { id: me }, device: { id: me }, hub_owner: true, guilds: [], channels: [], threads: [chat()], read: { 8: '1' }, mentions: {} } as unknown as HubStateIn)
    const asked = vi.spyOn(api, 'state').mockResolvedValue(state('2'))
    for (const name of ['routines', 'bookmarks', 'schedules', 'services', 'requests', 'overview'] as const) vi.spyOn(api, name).mockReturnValue(new Promise(() => {}) as never)
    const read = vi.spyOn(api, 'messages').mockResolvedValue({ messages: [row('10')], hasMore: false }), former = page(), own = page()
    const close = s.show('8')
    await s.loadState()
    s.setOnline(true)
    await s.resync(true)
    read.mockClear().mockReturnValueOnce(former.promise).mockReturnValueOnce(own.promise).mockReturnValue(page().promise)
    const old = s.loadMessages('8', { refresh: true, inPlace: true })
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
    asked.mockResolvedValue(state('3'))
    await s.loadState()
    expect(s.data.online).toBe(false)
    s.setOnline(true)
    asked.mockReturnValue(new Promise(() => {}))
    void s.resync(true)
    former.resolve({ messages: [row('11', 'of the one before')], hasMore: false })
    await old
    expect(s.data.messages['8']?.list ?? []).toEqual([])
    own.resolve({ messages: [row('12', 'his own')], hasMore: false })
    await vi.waitFor(() => expect(s.data.messages['8']?.list.map((m) => m.content)).toEqual(['his own']))
    close()
  })

  test('nor the page asked for as the app started, of a chat the one before had not opened', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })
    const s = new (store.constructor as new () => typeof store)()
    const state = (me: string) => ({ bot: { id: '1' }, me: { id: me }, device: { id: me }, hub_owner: true, guilds: [], channels: [], threads: [chat()], read: { 8: '1' }, mentions: {} } as unknown as HubStateIn)
    const asked = vi.spyOn(api, 'state').mockResolvedValue(state('2'))
    for (const name of ['routines', 'bookmarks', 'schedules', 'services', 'requests', 'overview'] as const) vi.spyOn(api, name).mockReturnValue(new Promise(() => {}) as never)
    vi.spyOn(api, 'messages').mockResolvedValueOnce({ messages: [row('11', 'of the one before')], hasMore: false }).mockResolvedValue({ messages: [row('12', 'his own')], hasMore: false })
    s.askFirst('8', Promise.resolve())
    await s.loadState()
    s.setOnline(true)
    await s.resync(true)
    asked.mockResolvedValue(state('3'))
    await s.loadState()
    asked.mockReturnValue(new Promise(() => {}))
    s.setOnline(true)
    void s.resync(true)
    await s.loadMessages('8')
    expect(s.data.messages['8']?.list.map((m) => m.content)).toEqual(['his own'])
  })
})

describe('the app', () => {
  let f: Fold
  const hidden = new Set<string>()
  beforeAll(async () => {
    if (!behaviour) return
    f = await startFold()
    const view = f.hub.access.view.bind(f.hub.access)
    vi.spyOn(f.hub.access, 'view').mockImplementation(async (user) => {
      const before = await view(user)
      if (user !== f.owner || !hidden.size) return before
      const channels = new Map(before.channels), listed = new Map(before.listed)
      for (const id of hidden) { channels.delete(id); listed.delete(id) }
      return { ...before, channels, listed }
    })
  }, 120_000)
  afterEach(() => hidden.clear())
  afterAll(async () => { vi.restoreAllMocks(); await f?.stop() })

  /** An answer of the hub, held on its way: the hub has read what is in it, the page has nothing yet. */
  async function held(p: Page, url: RegExp, from = 1) {
    const go = Promise.withResolvers<void>()
    let asked = 0, read = 0
    await p.route(url, async (route) => {
      if (++asked < from || asked > from) return route.fallback()
      const response = await route.fetch()
      read++
      await go.promise
      await route.fulfill({ response }).catch(() => {})
    })
    return { asked: () => asked, read: () => read, release: () => go.resolve() }
  }
  /** The event connection, not open before `open`. In the app its shell had it open already, and greets the page with no number.
   *  The hub kept nothing for it meanwhile (held-line.ts), as one that started again in between: all is read again. */
  async function stream(p: Page, shell: boolean) {
    const go = Promise.withResolvers<void>(), state = p.waitForResponse(/\/client\/state$/)
    let greeted = 0
    await p.routeWebSocket('**/client/events', async (client) => {
      await go.promise
      // A state answered after it would count this line, and nothing would be read again.
      await state
      for (const [socket] of f.hub.events['sockets']) if (isHeld(socket)) socket.terminate()
      const server = client.connectToServer()
      server.onMessage((raw) => {
        const hello = String(raw).startsWith('{"t":"HELLO"')
        if (hello) greeted++
        client.send(hello && shell ? JSON.stringify({ t: 'HELLO', d: {} }) : raw)
      })
    })
    return { open: () => go.resolve(), greeted: () => greeted }
  }
  const messages = (id: string) => new RegExp(`/client/channels/${id}/messages`), said = (p: Page, words: string) => p.locator('.messages .message', { hasText: words })
  let n = 0
  const channel = async (read = true) => {
    const made = (await (f.demo.kimaki as TextChannel).guild.channels.create({ name: `first-greeting-${++n}` })) as TextChannel
    const { id } = await made.send('Before the start')
    if (read) await f.hub.store.markRead(f.owner, [[made.id, id]])
    return made
  }

  for (const [mode, app] of MODES) {
    test.skipIf(!behaviour)(`${mode}: the first messages do not wait for the state read at the greeting, and what came before it follows`, async () => {
      const at = await channel(), p = await f.page('phone', {}, app)
      const events = await stream(p, Boolean(app.ios)), first = await held(p, messages(at.id)), state = await held(p, /\/client\/state$/, 2)
      try {
        await p.goto(`${f.origin}/#/c/${at.id}`)
        await expect.poll(first.read).toBe(1)
        const gap = await at.send('Between the two')
        events.open()
        await expect.poll(state.read).toBe(1)
        first.release()
        await said(p, 'Before the start').waitFor()
        expect(await said(p, 'Between the two').count()).toBe(0)
        await at.send('After the greeting')
        state.release()
        await said(p, 'Between the two').waitFor()
        expect(await p.locator(`#m-${gap.id}`).count()).toBe(1)
        await expect.poll(() => p.locator('.messages .message').allInnerTexts().then((all) => all.map((t) => /Before the start|Between the two|After the greeting/.exec(t)?.[0]))).toEqual(['Before the start', 'Between the two', 'After the greeting'])
      } finally {
        events.open(); first.release(); state.release()
        await p.context().close()
      }
    }, 60_000)

    // How far he has read is taken from that state (Chat.tsx, told): one he never read waits for it, and no longer.
    test.skipIf(!behaviour)(`${mode}: a chat he has never read stands as that state lands, without another wait for its messages`, async () => {
      await channel() // On an account that has read nothing at all, everything counts as read.
      const at = await channel(false), p = await f.page('phone', {}, app)
      const events = await stream(p, Boolean(app.ios)), again = await held(p, messages(at.id)), first = await held(p, messages(at.id)), state = await held(p, /\/client\/state$/, 2)
      try {
        await p.goto(`${f.origin}/#/c/${at.id}`)
        await expect.poll(first.read).toBe(1)
        events.open()
        await expect.poll(state.read).toBe(1)
        // Open on the first state. A chat that opens after the one read at the greeting asks anew.
        await p.locator('.chat').waitFor()
        first.release()
        state.release()
        await said(p, 'Before the start').waitFor()
      } finally {
        events.open(); first.release(); again.release(); state.release()
        await p.context().close()
      }
    }, 60_000)

    test.skipIf(!behaviour)(`${mode}: opened on the messages the device kept, the newest do not wait for that state either`, async () => {
      const at = await channel(), p = await f.page('phone', {}, app)
      try {
        await f.go(p, `#/c/${at.id}`)
        await said(p, 'Before the start').waitFor()
        await expect.poll(() => p.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'vocorum-start')), { timeout: 15_000 }).toBe(true)
        await p.waitForTimeout(1800)
        await p.goto('about:blank')
        await at.send('While it was closed')
        const events = await stream(p, Boolean(app.ios)), first = await held(p, messages(at.id)), state = await held(p, /\/client\/state$/, 2)
        try {
          await p.goto(`${f.origin}/#/c/${at.id}`)
          await said(p, 'Before the start').waitFor()
          await expect.poll(first.read).toBe(1)
          await at.send('Between the two')
          events.open()
          await expect.poll(state.asked).toBe(2)
          first.release()
          await said(p, 'While it was closed').waitFor()
          expect(await said(p, 'Between the two').count()).toBe(0)
          state.release()
          await said(p, 'Between the two').waitFor()
          expect(await p.locator('.messages .message').count()).toBe(3)
        } finally { events.open(); first.release(); state.release() }
      } finally { await p.context().close() }
    }, 60_000)

    for (const late of [false, true]) test.skipIf(!behaviour)(`${mode}: a chat taken from him before the greeting is gone with that state${late ? ', and its messages that land later are never shown' : ''}`, async () => {
      const at = await channel(), p = await f.page('phone', {}, app)
      const events = await stream(p, Boolean(app.ios)), first = await held(p, messages(at.id)), state = await held(p, /\/client\/state$/, 2)
      const seen: string[] = []
      await p.exposeFunction('seenHere', (words: string) => { seen.push(words) })
      try {
        await p.goto(`${f.origin}/#/c/${at.id}`)
        await expect.poll(first.read).toBe(1)
        // The first state goes out beside that page: it still has the chat.
        await p.locator(`.sidebar [data-nav="${at.id}"]`).waitFor({ state: 'attached' })
        hidden.add(at.id)
        events.open()
        await expect.poll(state.read).toBe(1)
        if (!late) {
          first.release()
          await said(p, 'Before the start').waitFor()
          state.release()
          await said(p, 'Before the start').waitFor({ state: 'detached' })
        } else {
          state.release()
          await p.locator(`.sidebar [data-nav="${at.id}"]`).waitFor({ state: 'detached' })
          await p.evaluate(() => new MutationObserver(() => { if (document.body.textContent?.includes('Before the start')) void (window as unknown as { seenHere: (s: string) => void }).seenHere('shown') }).observe(document.body, { childList: true, subtree: true, characterData: true }))
          first.release()
          await p.waitForTimeout(600)
          expect(seen).toEqual([])
        }
        expect(await p.locator(`.sidebar [data-nav="${at.id}"]`).count()).toBe(0)
        expect(await said(p, 'Before the start').count()).toBe(0)
      } finally {
        events.open(); first.release(); state.release()
        await p.context().close()
      }
    }, 60_000)
  }

  test.skipIf(!behaviour)('the app asks for the live run of the chat he looks at as it starts, not of every row in the list', async () => {
    const { kimaki } = f.demo
    for (let i = 0; i < 4; i++) await (await kimaki.threads.create({ name: `Listed ${i}` })).send('Here')
    const open = await kimaki.threads.create({ name: 'Looked at' })
    await open.send('Here')
    const p = await f.page('phone', {}, { ios: true })
    const events = await stream(p, true), overview = await held(p, /\/client\/overview$/)
    const live: string[] = []
    p.on('request', (r) => { const id = /\/client\/threads\/(\d+)\/live$/.exec(new URL(r.url()).pathname)?.[1]; if (id) live.push(id) })
    try {
      await p.goto(`${f.origin}/#/c/${open.id}`)
      await p.locator('.sidebar .channel', { hasText: 'Listed 3' }).waitFor({ state: 'attached' })
      await expect.poll(overview.read).toBe(1)
      events.open()
      await expect.poll(events.greeted).toBe(1)
      await expect.poll(() => live).toContain(open.id)
      await p.waitForTimeout(500)
      expect(live.filter((id) => id !== open.id)).toEqual([])
    } finally {
      events.open(); overview.release()
      await p.context().close()
    }
  }, 60_000)
})
