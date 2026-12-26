import { test, expect } from 'vitest'
import { snowflake } from '../src/config.ts'
import { behaviour, startFold } from './fold-kit.ts'

// The built client, with controlled frames on its own socket. Keep sequence gaps
// distinct from logical replays, which can also arrive on a fresh sequence.
test.skipIf(!behaviour)('agent receipt, replayed system lines and live activity across a hub switch', async () => {
  const f = await startFold()
  try {
    const p = await f.page()
    const id = f.demo.website.id
    let switched = false
    let seq = 0
    let emit!: (t: string, d: unknown, s?: number) => void
    const connected = Promise.withResolvers<void>()
    await p.routeWebSocket('**/client/events', ws => {
      emit = (t, d, s = ++seq) => ws.send(JSON.stringify({ t, d, s }))
      emit('HELLO', {}, 0)
      connected.resolve()
    })
    const bot = snowflake(), replacement = snowflake()
    await p.route('**/client/state*', async route => {
      const headers = { ...route.request().headers() }
      headers['x-vocorum-state'] = ''
      const response = await route.fetch({ headers })
      const state = await response.json()
      state.features = [...(state.features ?? []), 'delivery-state']
      if (switched) state.bot = { id: replacement }
      state.users.push({id: bot, username: switched ? 'SecondBot' : 'FirstBot', bot: true})
      state.channels.find((c: { id: string }) => c.id === id).name = switched ? 'after-switch' : 'before-switch'
      await route.fulfill({ json: state })
    })
    await p.route('**/client/overview', r => r.fulfill({ json: { sessions: [], machines: [] } }))
    await p.route('**/client/threads/*/live', r => r.abort())
    const author = { id: f.owner, username: 'Fixture' }
    const inbox = { state: 'committed', machine: 'queued-machine', revision: 1, at: Date.now() }
    const row = (type: number, content: string) => ({ id: snowflake(), channel_id: id, timestamp: new Date().toISOString(), type, author, content, attachments: [], embeds: [], mentions: [] })
    const prompt = { ...row(0, 'Queued request'), inbox }
    const other = { ...row(0, 'Another request'), inbox }
    const join = { ...row(7, ''), author: { id: snowflake(), username: 'JoiningMember' } }
    const rename = row(4, 'distinct-new-name')
    const rows = [join, rename, prompt]
    await p.route(`**/client/channels/${id}/messages*`, r => r.fulfill({ json: { messages: switched ? [other] : rows, hasMore: false } }))
    await f.go(p, `#/c/${id}`)
    await connected.promise
    const chat = p.locator('.chat').last()
    const status = chat.locator('.footer-line')
    const receipt = chat.locator('.send-waiting')
    await expect.poll(() => receipt.allTextContents()).toEqual(['Waiting for Queued-machine'])
    for (const msg of [join, rename, join, rename]) emit('MESSAGE_CREATE', msg)
    const deliver = (revision: number, state: string, machine: string) => emit('MESSAGE_DELIVERY', { id: prompt.id, channel_id: id, inbox: { ...inbox, state, machine, revision } })
    deliver(1, 'accepted', 'queued-machine')
    await expect.poll(() => receipt.allTextContents()).toEqual(['Received by Queued-machine'])
    deliver(2, 'committed', 'replacement')
    deliver(1, 'accepted', 'queued-machine')
    await expect.poll(() => receipt.allTextContents()).toEqual(['Waiting for Replacement'])
    expect(await chat.locator('.message.system').filter({ hasText: 'JoiningMember' }).count()).toBe(1)
    expect(await chat.locator('.message.system').filter({ hasText: 'distinct-new-name' }).count()).toBe(1)
    deliver(2, 'failed', 'replacement')
    await chat.getByText('Not received by Replacement').waitFor()
    // Its answer says what went wrong: beside that, "not received" was a second error, and not true.
    const answer = { ...row(0, '-# ✗ This voice note could not be read'), author: { id: snowflake(), username: 'Replacement', bot: true }, message_reference: { message_id: prompt.id, channel_id: id } }
    emit('MESSAGE_CREATE', answer)
    await expect.poll(() => receipt.allTextContents()).toEqual(['Received by Replacement'])
    expect(await chat.getByText('Not received by').count()).toBe(0)
    emit('MESSAGE_DELETE', { id: answer.id, channel_id: id })
    await chat.getByText('Not received by Replacement').waitFor()
    const activity = (working: boolean) => emit('SESSION_STATE', {id, state: working ? 'busy' : 'idle', activity: { source: 'agent', working, workers: false }})
    activity(true)
    await status.filter({ hasText: 'is working' }).waitFor()
    emit('TYPING_START', {channel_id: id, user_id: bot})
    activity(false)
    await expect.poll(() => status.filter({ hasText: 'is working' }).count()).toBe(0)
    expect.soft(await status.filter({ hasText: 'is typing' }).count()).toBe(0)
    emit('SESSION_STATE', {id, removed: true})
    const live = { thread_id: id, run: 'first-run', seq: 1, reasoning: null, tools: [] }
    emit('THREAD_LIVE', live)
    emit('MESSAGE_CREATE', { ...row(0, 'Bot finished typing'), author: { id: bot, username: 'FirstBot', bot: true } })
    await chat.getByText('Bot finished typing').waitFor()
    await status.filter({ hasText: 'is working' }).waitFor()
    emit('THREAD_LIVE', { thread_id: id, run: null })
    await expect.poll(() => status.count()).toBe(0)
    emit('THREAD_LIVE', live)
    emit('MESSAGE_DELIVERY', {channel_id: id, id: other.id, inbox: {...inbox, machine: 'first-hub', state: 'accepted'}})
    emit('MESSAGE_CREATE', row(0, 'Replay barrier'))
    await chat.getByText('Replay barrier').waitFor()
    expect.soft(await status.count()).toBe(0)
    emit('THREAD_LIVE', {...live, run: 'new-run', seq: 2})
    await status.filter({ hasText: 'is working' }).waitFor()
    switched = true
    // A lost frame causes a real state and history refresh on the same page.
    seq++
    emit('PRESENCE_UPDATE', { user_id: bot, status: 'online' })
    await p.locator('.sidebar').getByText('after-switch', { exact: true }).click()
    await chat.getByText('Another request').waitFor()
    expect.soft(await receipt.allTextContents()).toEqual(['Waiting for Queued-machine'])
    expect.soft(await status.count()).toBe(0)
    expect.soft(await chat.innerText()).not.toMatch(/before-switch|JoiningMember|FirstBot|first-hub/)
  } finally { await f.stop() }
})
