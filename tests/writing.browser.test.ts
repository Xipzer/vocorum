import { expect, test } from 'vitest'
import { behaviour, engine, signedContext, startEmptyFold, startFold, watchSockets } from './fold-kit.ts'
import { memberDevice, pairedDevice, waitFor } from './helpers.ts'

// The default app fixture forwards incoming events only. Carry the actual
// set_focus argument over its existing socket as the desktop shell does.
const forwardFocus = `(() => {
  let socket, focus, retained
  const flush = () => {
    if (socket?.readyState !== 1 || !focus) return
    const frame = JSON.stringify({ op: 'focus', d: focus })
    if (focus.writing?.pulse > 0) retained = frame
    socket.send(frame)
  }
  window.replayFocus = () => socket.send(retained)
  window.WebSocket = new Proxy(WebSocket, { construct(Target, args) {
    const ws = new Target(...args)
    if (ws.url.endsWith('/client/events')) { socket = ws; ws.addEventListener('open', flush) }
    return ws
  } })
  const hook = bridge => {
    const invoke = bridge.invoke
    bridge.invoke = (cmd, args) => {
      if (cmd !== 'set_focus') return invoke(cmd, args)
      focus = args.focus
      flush()
      return Promise.resolve(null)
    }
    return bridge
  }
  let app = window.__TAURI_INTERNALS__ && hook(window.__TAURI_INTERNALS__)
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, get: () => app, set: v => { app = hook(v) } })
})()`

for (const mode of ['browser', 'windows', 'ios']) test.skipIf(!behaviour)(`only direct input tells the other human in a DM, ${engine} ${mode}`, async () => {
  const f = await startEmptyFold()
  const { hub } = f
  try {
    const owner = await pairedDevice(hub)
    const peer = await memberDevice(hub, 'robin')
    const dm: string = (await owner.json('/client/dms', { method: 'POST', json: { user_id: peer.userId } })).id
    await owner.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: 'Quoted line' } })
    const login = peer.device.tailscaleLogin
    const context = await f.browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': login } })
    await signedContext(context, peer.device.cookie!, peer.device.origin, login)
    const reader = await context.newPage()
    reader.setDefaultTimeout(10_000)
    const phone = mode === 'ios'
    const writer = await f.page(phone ? 'phone' : 'desktop', { theme: phone ? 'vocorum' : 'dark' }, { ios: phone, windows: mode === 'windows' })
    if (mode !== 'browser') await writer.addInitScript(forwardFocus)
    let starts = 0, stops = 0, messages = 0, requests = 0, ready = 0, leaked = false
    const pulses = new Set<number>()
    let clears = 0
    watchSockets(reader, { received(frame, url) {
      if (!url.endsWith('/client/events')) return
      const { t, d } = JSON.parse(frame)
      if (d?.channel_id !== dm) return
      if (t === 'TYPING_START' && d.user_id === f.owner) starts++
      if (t === 'TYPING_STOP' && d.user_id === f.owner) stops++
      if (t === 'MESSAGE_CREATE' && d.author.id === f.owner) messages++
    } })
    watchSockets(writer, {
      received(frame, url) {
        if (url.endsWith('/client/events') && JSON.parse(frame).t === 'WRITING_READY') ready++
      },
      sent(frame, url) {
        if (!url.endsWith('/client/events')) return
        const { op, d } = JSON.parse(frame)
        const signal = d?.writing
        if (op !== 'focus' || /quoted|private|invite|候補|決定/i.test(frame)) leaked = true
        if (!signal) return
        if (Object.keys(signal).sort().join(',') !== 'pulse,scope') leaked = true
        if (signal.pulse > 0) pulses.add(signal.pulse)
        if (signal.pulse < 0) clears++
      },
    })
    writer.on('request', req => { if (/typing/i.test(new URL(req.url()).pathname)) requests++ })
    await Promise.all([f.go(reader, `#/c/${dm}`), f.go(writer, `#/c/${dm}`)])
    await waitFor(() => ready > 0 && hub.events.connections().some(c => c.userId === peer.userId && c.typing?.has(dm)))
    const box = writer.locator('.composer textarea')
    const status = reader.locator('.footer-line').filter({ hasText: /is typing/i })
    await box.waitFor()
    await writer.locator('.messages .message[tabindex]').filter({ hasText: 'Quoted line' }).first().press('q')
    await expect.poll(() => box.inputValue()).toContain('> Quoted line')
    await box.fill('')
    await box.pressSequentially('/invite local')
    await box.fill('')
    await box.blur()
    expect([starts, pulses.size]).toEqual([0, 0])
    // A short animation makes the app coalesce focus writes.
    await writer.evaluate(() => document.body.animate([{ opacity: 1 }, { opacity: 1 }], 520).playState)
    await box.pressSequentially('Private draft')
    await status.waitFor()
    expect([starts, pulses.size]).toEqual([1, 1])
    await box.blur()
    await status.waitFor({ state: 'detached' })
    expect(stops).toBe(1)
    if (mode !== 'browser') {
      const previousClears = clears
      await writer.evaluate(() => (window as unknown as { replayFocus(): void }).replayFocus())
      // Stop while this input is still in the shell's coalescing window.
      await writer.evaluate(() => document.body.animate([{ opacity: 1 }, { opacity: 1 }], 600).playState)
      await box.press('x')
      await box.press('Backspace')
      await box.blur()
      await waitFor(() => clears > previousClears)
      expect([starts, pulses.size]).toEqual([1, 1])
    }
    const previous = ready
    await writer.reload()
    await waitFor(() => ready > previous)
    await expect.poll(() => box.inputValue()).toBe('Private draft')
    await box.focus()
    expect(starts).toBe(1)
    await box.pressSequentially(' continued')
    await status.waitFor()
    await box.fill('')
    await status.waitFor({ state: 'detached' })
    await box.pressSequentially('New line')
    await status.waitFor()
    await box.press('Enter')
    await waitFor(() => messages === 1)
    await status.waitFor({ state: 'detached' })
    expect([starts, stops, requests, leaked]).toEqual([3, 3, 0, false])
    if (engine === 'chromium' && mode === 'browser') {
      await expect.poll(() => box.inputValue()).toBe('')
      await box.focus()
      const cdp = await writer.context().newCDPSession(writer)
      const mark = (text: string) => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
      const before = pulses.size
      await box.evaluate((el: HTMLTextAreaElement) => {
        el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        el.setRangeText('候補', 0, 0, 'end')
        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: '候補', inputType: 'insertCompositionText', isComposing: true }))
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '候補' }))
      })
      expect(await box.inputValue()).toBe('候補')
      await box.fill('')
      await mark('候補')
      expect(await box.inputValue()).toBe('候補')
      await mark('')
      expect(await box.inputValue()).toBe('')
      await mark('候補')
      expect([starts, pulses.size]).toEqual([3, before])
      await cdp.send('Input.insertText', { text: '決定' })
      expect(await box.inputValue()).toBe('決定')
      await status.waitFor()
      await box.blur()
      await status.waitFor({ state: 'detached' })
      expect([starts, stops, pulses.size, requests, leaked]).toEqual([4, 4, before + 1, 0, false])
    }
  } finally { await f.stop() }
}, 60_000)

// R100. In a channel and in an agent's thread: two people at once, each told of the other, and the agent's work beside it.
test.skipIf(!behaviour)(`two people and an agent: each sees who else types, and the agent hears nothing of it, ${engine}`, async () => {
  const f = await startFold()
  const { hub, demo } = f
  try {
    const his = await f.page('desktop', {})
    const pulses: string[] = []
    watchSockets(his, { sent(frame, url) {
      if (!url.endsWith('/client/events')) return
      const d = JSON.parse(frame).d
      if (d?.writing?.pulse > 0) pulses.push(d.channel_id)
    } })
    // The agent's own connection: what a bot is told.
    const told: string[] = []
    demo.bot.on('raw', (p: { t: string; d?: { user_id?: string } }) => { if (p.t === 'TYPING_START' && p.d?.user_id !== demo.bot.user!.id) told.push(p.d?.user_id ?? '') })
    const line = (p: typeof his) => p.locator('.footer .footer-line:not([inert])').allInnerTexts().then(all => all.join(' ').replace(/\s+/g, ' ').trim())
    const box = (p: typeof his) => p.locator('.composer textarea')

    // Only he and the agent can read the thread: he types and nothing leaves his window.
    const thread = demo.thread.id
    await f.go(his, `#/c/${thread}`)
    await box(his).pressSequentially('Only the agent reads this')
    await his.waitForTimeout(400)
    expect(pulses).toEqual([])
    await box(his).fill('')

    const peer = await memberDevice(hub, 'robin')
    const login = peer.device.tailscaleLogin
    const context = await f.browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': login } })
    await signedContext(context, peer.device.cookie!, peer.device.origin, login)
    const theirs = await context.newPage()
    theirs.setDefaultTimeout(10_000)
    const channel = (await peer.device.json('/client/state')).channels.find((c: { id: string; type: number }) => c.type === 0 && c.id !== demo.kimaki.id).id
    for (const id of [channel, thread]) {
      await Promise.all([f.go(his, `#/c/${id}`), f.go(theirs, `#/c/${id}`)])
      const busy = hub.sessions.summaryOf(id)?.state
      await box(his).pressSequentially('Ship it')
      await expect.poll(() => line(theirs)).toContain('owner is typing')
      await box(theirs).pressSequentially('Wait')
      await expect.poll(() => line(his)).toContain('robin is typing')
      expect(await line(theirs)).toContain('owner is typing')
      // Neither is told of himself, and no thread is called busy by it.
      expect([await line(his), await line(theirs)].filter(text => /owner.*robin|robin.*owner/.test(text))).toEqual([])
      expect(hub.sessions.summaryOf(id)?.state).toBe(busy)
      if (id === thread) {
        await demo.thread.sendTyping()
        await expect.poll(() => line(his)).toMatch(/ is working.* · robin is typing$/)
        await expect.poll(() => line(theirs)).toMatch(/ is working.* · owner is typing$/)
      }
      // Sent, it is over at once; the other goes on.
      await box(his).press('Enter')
      await expect.poll(() => line(theirs)).not.toContain('is typing')
      expect(await line(his)).toContain('robin is typing')
      await box(theirs).fill('')
      await expect.poll(() => line(his)).not.toContain('is typing')
    }
    expect(told).toEqual([])
  } finally { await f.stop() }
}, 60_000)
