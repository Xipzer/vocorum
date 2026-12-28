import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { ClientEvents, type DeviceConnection } from '../src/events.ts'
import type { PushPayload } from '../src/notifications.ts'
import { P } from '../src/access.ts'
import { memberDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

// Web Push destination checks themselves are in push-destinations.test.ts. Only the adapters are synthetic. No request goes to a push service.
const web = vi.hoisted(() => vi.fn(async (_t: { deviceId: string; endpoint: string }, _p: PushPayload) => 'sent'))
vi.mock('../src/push.ts', () => ({ loadVapidKeys: () => ({}), sendPush: web, isPushEndpoint: () => true }))

let t: Awaited<ReturnType<typeof startTestHub>>, sockets: ClientEvents
let owner: string, channel: string, browser: string, phone: string
let app: DeviceConnection
const local: Array<{ id: string; notice: PushPayload }> = []
const devices: string[] = []
const sub = (name = 'first') => ({ endpoint: `https://synthetic.invalid/${name}`, p256dh: 'unused', auth: 'unused' })
const counts = () => [local.length, web.mock.calls.length]
const bodies = () => [...local.map(x => x.notice.body), ...web.mock.calls.map(([, p]) => p.body)]
async function device(kind: 'app' | 'web', user: string | null = null) {
  const row = await t.hub.store.createDevice(`synthetic-${kind}`, user, kind)
  devices.push(row.id)
  return row.id
}
async function connect(id: string, userId = owner) {
  const login = await t.hub.store.createSession(id, 60_000, 'bearer')
  const c: DeviceConnection & { sequence: number } = {
    userId, deviceId: id, name: 'synthetic', kind: 'app', channelId: null, visible: false, front: true, sequence: 0,
    live: null, typing: null, takes: new Set(), session: { kind: 'bearer', token: login.token },
  }
  const socket = { readyState: 1, send: (frame: string) => {
    const { t: type, d } = JSON.parse(frame)
    if (type === 'NOTIFY') local.push({ id, notice: d })
  } }
  ;(sockets['sockets'] as unknown as Map<object, object>).set(socket, c)
  return c
}
beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = t.config.ownerUserId
})
beforeEach(async () => {
  channel = (await t.hub.twin.simulateChannelCreate({ name: 'garden', guildId: t.config.guildId })).id
  t.hub.access.invalidate()
  sockets = new ClientEvents(t.hub)
  vi.spyOn(t.hub.events, 'connections').mockImplementation(sockets.connections.bind(sockets))
  vi.spyOn(t.hub.events, 'notifyApps').mockImplementation(sockets.notifyApps.bind(sockets))
  vi.spyOn(t.hub.events, 'reading').mockImplementation(sockets.reading.bind(sockets))
  browser = await device('web')
  phone = await device('app')
  app = await connect(phone)
  await t.hub.store.setPushSubscription(browser, sub())
  local.length = 0
  web.mockClear()
})
afterEach(async () => {
  vi.restoreAllMocks()
  await t.hub.notifications.flush()
  await t.hub.presence.choose(owner, { status: 'online' })
  await t.hub.store.setNotificationSetting(owner, t.config.guildId, { level: null, muted_until: null })
  for (const id of devices.splice(0)) await t.hub.store.revokeDevice(id)
})
afterAll(async () => { await t?.cleanup() })
function barrier() {
  let resume!: () => void, ready!: () => void
  const entered = new Promise<void>(resolve => { ready = resolve })
  const release = new Promise<void>(resolve => { resume = resolve })
  return { entered, resume, wait: async () => { ready(); await release } }
}
function holding() {
  const b = barrier()
  const read = t.hub.store.pushSubscriptions.bind(t.hub.store)
  vi.spyOn(t.hub.store, 'pushSubscriptions').mockImplementationOnce(async () => {
    const snapshot = await read()
    await b.wait()
    return snapshot
  })
  return b
}
async function message(text = `<@${owner}> original`) {
  return t.hub.twin.simulateUserMessage({ channelId: channel, userId: t.config.botUserId, content: text })
}
async function during(change: (id: string) => Promise<unknown>, text?: string) {
  const b = holding()
  const m = await message(text)
  await b.entered
  try { await change(m.id) } finally { b.resume() }
  await t.hub.notifications.flush()
}
function page() {
  let open = true
  const close = () => { open = false }
  const notice = { extension: 'review', tag: 'review:1', title: 'Review', body: 'Choose',
    source: { current: () => open, check: async () => open } }
  return { close, notice, deliver: () => t.hub.notifications.pushOwnerPage(owner, notice) }
}
test('an owner page has only an internal route and reaches only valid owner devices', async () => {
  await connect(await device('app', 'other'), 'other')
  await t.hub.store.setPushSubscription(await device('web', 'other'), sub('other'))
  await t.hub.store.setPushSubscription(phone, sub('same-device'))
  const { deliver } = page()
  expect(await deliver()).toEqual({ sent: 2, failed: 0 })
  expect(counts()).toEqual([1, 1])
  expect(local[0]?.id === phone && web.mock.calls[0]?.[0].deviceId === browser).toBe(true)
  for (const p of [local[0]?.notice, web.mock.calls[0]?.[1]]) {
    expect(p).toEqual({ title: 'Review', body: 'Choose', tag: 'review:1', kind: 'needs_you',
      channel_id: '', guild_id: null, message_id: null, url: '/#/x/review' })
  }
})
test('the page API refuses another user, a retired source, or a path masquerading as an extension', async () => {
  const { notice, close, deliver } = page()
  const read = vi.spyOn(t.hub.store, 'pushSubscriptions')
  await t.hub.notifications.pushOwnerPage('other', notice)
  await t.hub.notifications.pushOwnerPage(owner, { ...notice, extension: '../review?channel=1' })
  close()
  await deliver()
  expect(read).not.toHaveBeenCalled()
  expect(counts()).toEqual([0, 0])
})
test.each(['owner', 'visibility', 'DND', 'retired', 'rejected', 'revoked', 'expired', 'replaced'])('owner page rechecks after final read: %s', async change => {
  const { notice, close, deliver } = page()
  const b = barrier()
  notice.source.check = async () => { await b.wait(); return change !== 'rejected' }
  const operation = deliver()
  await b.entered
  try {
    if (change === 'owner') vi.spyOn(t.hub.access, 'isHubOwner').mockReturnValue(false)
    if (change === 'visibility') app.visible = true
    if (change === 'DND') await t.hub.presence.choose(owner, { status: 'dnd' })
    if (change === 'retired') close()
    if (change === 'expired') await t.hub.store.deleteSession(app.session!.token)
    if (change === 'revoked') await t.hub.store.revokeDevice(browser)
    if (change === 'replaced') {
      await t.hub.store.revokeDevice(phone)
      await connect(await device('app'))
      await t.hub.store.setPushSubscription(browser, sub('replacement'))
    }
  } finally { b.resume() }
  await operation
  expect(counts()).toEqual(change === 'expired' ? [0, 1] : change === 'revoked' ? [1, 0] : [0, 0])
})
test('a stalled source cannot silence a current question or deliver a second copy', async () => {
  const older = page(), fresh = page()
  const where = (await t.hub.notifications.chain(channel))!
  const b = holding()
  const send = (body: string, source: typeof fresh.notice.source) => t.hub.notifications.deliver(owner, where,
    { kind: 'needs_you', title: 'New question', body, message_id: null, source })
  const pending = send('earlier', older.notice.source)
  await b.entered
  try {
    await send('current', fresh.notice.source)
    expect(bodies()).toEqual(['current', 'current'])
  } finally { b.resume(); await pending }
  await send('repeated', fresh.notice.source)
  expect(bodies()).toEqual(['current', 'current'])
})
test('ordinary dispatch hides spoilers and notifies each device just once', async () => {
  await connect(phone)
  await t.hub.store.setPushSubscription(phone, sub('also-web'))
  await message(`<@${owner}> read ||hidden||`)
  await t.hub.notifications.flush()
  expect(counts()).toEqual([1, 1])
  expect(bodies()).toEqual(['@you read Spoiler', '@you read Spoiler'])
  expect(web.mock.calls[0]![0].deviceId === browser).toBe(true)
  for (const notice of [local[0]!.notice, web.mock.calls[0]![1]]) {
    expect(Object.keys(notice).sort()).toEqual(['alert_id', 'body', 'channel_id', 'guild_id', 'kind', 'message_id', 'picture', 'tag', 'title', 'url'])
  }
})
test('only the device now reading is quiet; a sibling and the browser remain eligible', async () => {
  const second = await device('app')
  await connect(second)
  await during(async () => { app.visible = true; app.channelId = channel })
  expect(counts()).toEqual([1, 1])
  expect(local[0]?.id === second).toBe(true)
})
test.each(['revoked', 'ended', 'changed owner'])('a still-open app is rechecked: %s', async change => {
  await during(async () => {
    if (change === 'revoked') await t.hub.store.revokeDevice(phone)
    if (change === 'ended') await t.hub.store.deleteSession(app.session!.token)
    if (change === 'changed owner') await t.hub.store.db.execute({ sql: 'UPDATE devices SET user_id = ? WHERE id = ?', args: ['different', phone] })
  })
  expect(counts()).toEqual([0, 1])
})
test('a replacement app pairing cannot inherit the original notice', async () => {
  await during(async () => {
    await t.hub.store.revokeDevice(phone)
    await connect(await device('app'))
  })
  expect(counts()).toEqual([0, 1])
})
test('an app that connects again during the lookup is told', async () => {
  await during(async () => {
    ;(sockets['sockets'] as unknown as Map<object, object>).clear()
    await connect(phone)
  })
  expect(counts()).toEqual([1, 1])
})
test('one reading browser leaves the non-reading app eligible', async () => {
  await during(async () => {
    const tab = { deviceId: browser, userId: owner, kind: 'web', channelId: channel, visible: true, front: true }
    ;(sockets['sockets'] as unknown as Map<object, object>).set({ readyState: 1 }, tab)
  })
  expect(counts()).toEqual([1, 0])
})
test.each(['DND', 'parent nothing', 'channel nothing', 'mute plain', 'mentions only', 'withdrawn'])('fresh eligibility at handoff: %s', async change => {
  const plain = change === 'mute plain' || change === 'mentions only'
  if (plain) await t.hub.store.setNotificationSetting(owner, channel, { level: 'all', muted_until: null })
  await during(async () => {
    if (change === 'DND') await t.hub.presence.choose(owner, { status: 'dnd' })
    else if (change === 'withdrawn') await t.hub.twin.simulateChannelDelete({ channelId: channel })
    else await t.hub.store.setNotificationSetting(owner, change === 'parent nothing' ? t.config.guildId : channel, {
      level: change === 'mute plain' ? 'all' : change === 'mentions only' ? 'mentions' : 'nothing',
      muted_until: change === 'mute plain' ? Date.now() + 60_000 : null,
    })
  }, plain ? 'ordinary' : undefined)
  expect(counts()).toEqual([0, 0])
})
test('a muted mention still qualifies', async () => {
  await during(() => t.hub.store.setNotificationSetting(owner, channel, { level: 'mentions', muted_until: Date.now() + 60_000 }))
  expect(counts()).toEqual([1, 1])
})
test('preferences follow a channel moved under a silent category', async () => {
  const category = await t.hub.twin.simulateChannelCreate({ name: 'quiet', type: 4, guildId: t.config.guildId })
  await t.hub.store.setNotificationSetting(owner, category.id, { level: 'nothing', muted_until: null })
  await during(() => t.hub.twin.simulateChannelUpdate({ channelId: channel, parentId: category.id }))
  expect(counts()).toEqual([0, 0])
})
test('a DM muted during lookup stays quiet, even though it qualifies as a mention', async () => {
  const peer = await memberDevice(t.hub, 'sender')
  const dm = await peer.device.json('/client/dms', { method: 'POST', json: { recipient_id: owner } })
  await t.hub.notifications.flush()
  const b = holding()
  await peer.device.json(`/client/channels/${dm.id}/messages`, { method: 'POST', json: { content: 'hello' } })
  await b.entered
  await t.hub.store.setNotificationSetting(owner, dm.id, { level: 'all', muted_until: Date.now() + 60_000 })
  b.resume()
  await t.hub.notifications.flush()
  expect(counts()).toEqual([0, 0])
})
test('withdrawn access is scoped to that reader and both their routes', async () => {
  const peer = await memberDevice(t.hub, 'reader')
  const admin = await pairedDevice(t.hub)
  await connect(await device('app', peer.userId), peer.userId)
  await t.hub.store.setPushSubscription(await device('web', peer.userId), sub('peer'))
  await t.hub.notifications.flush()
  await during(() => admin.json(`/client/channels/${channel}/permissions/${peer.userId}`, {
    method: 'PUT', json: { type: 1, deny: String(P.VIEW_CHANNEL), allow: '0' },
  }), `<@${owner}> <@${peer.userId}> both`)
  expect(counts()).toEqual([1, 1])
  expect(local[0]?.id === phone && web.mock.calls[0]?.[0].deviceId === browser).toBe(true)
})
test.each(['edit', 'delete', 'edit back', 'quiet edit', 'quiet removal', 'controls'])('do not hand off an obsolete message: %s', async change => {
  await during(async messageId => {
    const twin = t.hub.twin
    const source = { channelId: channel, messageId }
    if (change === 'edit' || change === 'edit back') await twin.simulateUserMessageEdit({ ...source, content: 'new' })
    if (change === 'edit back') await twin.simulateUserMessageEdit({ ...source, content: `<@${owner}> original` })
    if (change === 'delete') await twin.simulateUserMessageDelete(source)
    if (change === 'quiet edit') await twin.prisma.message.update({ where: { id: messageId }, data: { content: 'new' } })
    if (change === 'quiet removal') await twin.prisma.message.delete({ where: { id: messageId } })
    if (change === 'controls') await twin.prisma.message.update({ where: { id: messageId }, data: { components: '[{"type":10,"content":"new"}]' } })
  })
  // What it says at the handoff is told, never what it said before; nothing when it no longer names them.
  const now = change === 'edit back' ? ['@you original', '@you original'] : change === 'controls' ? ['@you original new', '@you original new'] : []
  expect(bodies()).toEqual(now)
  local.length = 0
  web.mockClear()
  await message(`<@${owner}> fresh`)
  await t.hub.notifications.flush()
  expect(bodies()).toEqual(now.length ? [] : ['@you fresh', '@you fresh'])
})
// The push service takes its time with one notice; the next ones wait behind it.
async function behind(act: () => Promise<unknown>) {
  const b = barrier()
  web.mockImplementationOnce(async () => { await b.wait(); return 'sent' })
  const elsewhere = await t.hub.twin.simulateChannelCreate({ name: 'elsewhere', guildId: t.config.guildId })
  await t.hub.twin.simulateUserMessage({ channelId: elsewhere.id, userId: t.config.botUserId, content: `<@${owner}> first` })
  await b.entered
  try { await act() } finally { b.resume() }
  await t.hub.notifications.flush()
  const told = [...local.map(x => x.notice), ...web.mock.calls.map(([, p]) => p)].filter(p => p.channel_id !== elsewhere.id)
  return told.map(p => `${p.title}: ${p.body}`)
}
test.each(['corrected', 'pinned', 'starts a thread'])('a mention that waits behind another notice is told as it now is: %s', async change => {
  const told = await behind(async () => {
    const { id: messageId } = await message()
    const its = { channelId: channel, messageId, userId: t.config.botUserId }
    if (change === 'corrected') await t.hub.twin.simulateUserMessageEdit({ ...its, content: `<@${owner}> corrected` })
    if (change === 'pinned') await t.hub.twin.simulateUserPin({ ...its, pinned: true })
    if (change === 'starts a thread') await t.hub.twin.simulateUserThreadFromMessage({ ...its, name: 'from it' })
  })
  expect(told).toHaveLength(2)
  expect(told[0]).toMatch(change === 'corrected' ? /: @you corrected$/ : /: @you original$/)
})
test.each(['its words', 'a second question', 'the name of its thread'])('a question that waits behind another notice is told with what came later: %s', async change => {
  const thread = await t.hub.twin.simulateChannelCreate({ name: 'new', type: 11, guildId: t.config.guildId, parentId: channel })
  t.hub.access.invalidate()
  const its = { channelId: thread.id, userId: t.config.botUserId }
  const told = await behind(async () => {
    const m = await t.hub.twin.simulateUserMessage({ ...its, content: '**Question:** which' })
    await waitFor(() => t.hub.sessions.summaryOf(thread.id)?.state === 'waiting')
    if (change === 'its words') await t.hub.twin.simulateUserMessageEdit({ channelId: thread.id, messageId: m.id, content: '**Question:** which one?' })
    if (change === 'a second question') {
      const second = await t.hub.twin.simulateUserMessage({ ...its, content: '**Question:** and when?' })
      await waitFor(() => t.hub.sessions.summaryOf(thread.id)?.ask?.messageId === second.id)
    }
    if (change === 'the name of its thread') await t.hub.twin.simulateThreadRename({ ...its, name: 'Garden plan' })
  })
  // A second question never hides the first, which is still open.
  const lines = { 'its words': ['new: Question: which one?'], 'a second question': ['new: Question: which', 'new: Question: and when?'], 'the name of its thread': ['Garden plan: Question: which'] }[change]!.map((l) => `Needs you: ${l}`)
  expect(told).toEqual([...lines, ...lines])
})
test('of two questions that wait behind another notice, one that is gone by then is told to nobody', async () => {
  const thread = await t.hub.twin.simulateChannelCreate({ name: 'new', type: 11, guildId: t.config.guildId, parentId: channel })
  t.hub.access.invalidate()
  const its = { channelId: thread.id, userId: t.config.botUserId }
  const ask = (content: string) => t.hub.twin.simulateUserMessage({ ...its, content: `**Question:** ${content}` })
  const newest = (id: string) => waitFor(() => t.hub.sessions.summaryOf(thread.id)?.ask?.messageId === id)
  for (const gone of ['first', 'second']) {
    const told = await behind(async () => {
      const first = await ask('which')
      await newest(first.id)
      const second = await ask('and when?')
      await newest(second.id)
      await t.hub.twin.simulateUserMessageDelete({ channelId: thread.id, messageId: gone === 'first' ? first.id : second.id })
      if (gone === 'second') await newest(first.id)
    })
    const line = `Needs you: new: Question: ${gone === 'first' ? 'and when?' : 'which'}`
    expect(told).toEqual([line, line])
    await t.hub.twin.simulateUserMessage({ channelId: thread.id, userId: owner, content: 'done' })
    await waitFor(() => t.hub.sessions.summaryOf(thread.id)?.state !== 'waiting')
    local.length = 0
    web.mockClear()
  }
})
test('an edit between two readers tells the first once and the second as it now is', async () => {
  const peer = await memberDevice(t.hub, 'second')
  await t.hub.store.setPushSubscription(await device('web', peer.userId), sub('peer'))
  await t.hub.notifications.flush()
  const b = barrier()
  web.mockImplementationOnce(async () => { await b.wait(); return 'sent' })
  const m = await message(`<@${owner}> <@${peer.userId}> before`)
  await b.entered
  await t.hub.twin.simulateUserMessageEdit({ channelId: channel, messageId: m.id, content: `<@${owner}> <@${peer.userId}> after` })
  b.resume()
  await t.hub.notifications.flush()
  expect(web.mock.calls.map(([, p]) => p.body).sort()).toEqual(['@owner @you after', '@you @second before'])
})
const question = (text: string, state = 'waiting', removed = false) => t.hub.notifications.hubEvent('SESSION_STATE', {
  id: channel, title: 'Decision', state, removed, since: '2099-01-01T00:00:00Z', ask: { text, messageId: '1' },
})
test.each(['resolved', 'removed', 'changed', 'reopened'])('a pending question is invalidated: %s', async change => {
  const b = holding()
  question('original')
  await b.entered
  if (change === 'changed') question('updated')
  else question('original', 'idle', change === 'removed')
  if (change === 'reopened') question('new question')
  b.resume()
  await t.hub.notifications.flush()
  expect(bodies()).not.toContain('original')
  if (change === 'reopened') expect(bodies()).toEqual(['new question', 'new question'])
  if (change !== 'changed' && change !== 'reopened') expect(counts()).toEqual([0, 0])
})
test('an unchanged question survives a repeated state report and hides spoilers', async () => {
  const b = holding()
  question('choose ||private||')
  await b.entered
  question('choose ||private||')
  b.resume()
  await t.hub.notifications.flush()
  expect(bodies()).toEqual(['choose Spoiler', 'choose Spoiler'])
})
test.each(['unchanged', 'answered', 'immediate reply', 'deleted'])('a question derived from actual thread history: %s', async change => {
  const thread = await t.hub.twin.simulateChannelCreate({ name: 'test', type: 11, guildId: t.config.guildId, parentId: channel })
  t.hub.access.invalidate()
  const b = holding()
  const m = await t.hub.twin.simulateUserMessage({ channelId: thread.id, userId: t.config.botUserId, content: '**Question:** choose ||hidden||' })
  await b.entered
  try {
    expect(t.hub.sessions.summaryOf(thread.id)?.state).toBe('waiting')
    if (change === 'answered' || change === 'immediate reply') await t.hub.twin.simulateUserMessage({ channelId: thread.id, userId: owner, content: 'done' })
    if (change === 'deleted') await t.hub.twin.simulateUserMessageDelete({ channelId: thread.id, messageId: m.id })
    if (change === 'answered' || change === 'deleted') await waitFor(() => t.hub.sessions.summaryOf(thread.id)?.state !== 'waiting')
  } finally { b.resume() }
  await t.hub.notifications.flush()
  expect(counts()).toEqual(change === 'unchanged' ? [1, 1] : [0, 0])
  if (change === 'unchanged') expect(bodies().every(b => b.includes('Spoiler') && !b.includes('hidden'))).toBe(true)
})
test('an adapter rejection is not retried and its error is not logged verbatim', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  web.mockRejectedValueOnce(new Error('synthetic transport detail'))
  await message()
  await t.hub.notifications.flush()
  expect(counts()).toEqual([1, 1])
  expect(errors.mock.calls.some(args => args.some(arg => String(arg).includes('synthetic transport detail')))).toBe(false)
})
test('last device selection, grant and preference checks apply after a delayed access read', async () => {
  const b = holding()
  await message()
  await b.entered
  const view = t.hub.access.view.bind(t.hub.access)
  vi.spyOn(t.hub.access, 'view').mockImplementationOnce(async user => {
    const v = await view(user)
    await t.hub.store.revokeDevice(browser)
    await t.hub.store.setNotificationSetting(owner, channel, { level: 'nothing', muted_until: null })
    return v
  })
  b.resume()
  await t.hub.notifications.flush()
  expect(counts()).toEqual([0, 0])
})
test.each(['once', 'still'])('a permission view that ended authorises no handoff; it is read again: %s', async change => {
  await during(async () => {
    const view = await t.hub.access.view(owner)
    t.hub.access.invalidate()
    const read = vi.spyOn(t.hub.access, 'view')
    if (change === 'once') read.mockResolvedValueOnce(view)
    else read.mockResolvedValue(view)
  })
  expect(counts()).toEqual(change === 'once' ? [1, 1] : [0, 0])
})
test('a reminder that comes due while a channel changes is still told', async () => {
  const admin = await pairedDevice(t.hub)
  const at = Date.now() + 3_600_000
  const { id } = await admin.json('/client/reminders', { method: 'POST', json: { channel_id: channel, at, note: 'My note' } })
  const view = t.hub.access.view.bind(t.hub.access)
  const b = holding()
  const due = t.hub.schedules.runDue(at)
  await b.entered
  vi.spyOn(t.hub.access, 'view').mockImplementationOnce(async user => {
    const read = await view(user)
    t.hub.access.invalidate()
    return read
  })
  b.resume()
  await due
  expect(bodies()).toEqual(['My note', 'My note'])
  const { schedules } = await admin.json('/client/schedules')
  expect(schedules.find((s: { id: string }) => s.id === id)?.status).toBe('done')
})
test('a late loss of reminder history access keeps a generic body on both routes', async () => {
  const b = holding()
  const payload: PushPayload = { channel_id: channel, guild_id: t.config.guildId, tag: channel, kind: 'reminder', title: 'Reminder', body: 'excerpt', message_id: '1', url: '/' }
  const only = { userId: owner, reminderExcerpt: true, refreshExcerpt: async () => payload.body }
  const pending = t.hub.notifications.pushAll(payload, only)
  await b.entered
  const view = await t.hub.access.view(owner)
  const listed = new Map(view.listed)
  listed.set(channel, listed.get(channel)! & ~P.READ_MESSAGE_HISTORY)
  vi.spyOn(t.hub.access, 'view').mockResolvedValue({ ...view, listed })
  b.resume()
  await pending
  expect(bodies()).toEqual(['Reminder', 'Reminder'])
})
test('an edit while the final reminder read is returning invalidates its old projection', async () => {
  const target = await t.hub.twin.simulateUserMessage({ channelId: channel, userId: owner, content: 'old' })
  await t.hub.notifications.flush()
  const payload: PushPayload = { channel_id: channel, guild_id: t.config.guildId, tag: channel, kind: 'reminder', title: 'Reminder', body: 'old', message_id: target.id, url: '/' }
  const refreshExcerpt = async () => {
    await t.hub.twin.simulateUserMessageEdit({ channelId: channel, messageId: target.id, content: 'changed' })
    return 'old'
  }
  await t.hub.notifications.pushAll(payload, { userId: owner, reminderExcerpt: true, refreshExcerpt })
  expect(bodies()).toEqual(['Reminder', 'Reminder'])
})
test.each(['unchanged', 'edit', 'delete', 'note'])('a due reminder rechecks the excerpt and keeps a deliberate note: %s', async change => {
  const admin = await pairedDevice(t.hub)
  const target = await t.hub.twin.simulateUserMessage({ channelId: channel, userId: owner, content: 'read ||hidden||' })
  const at = Date.now() + 3_600_000
  const note = change === 'note' ? 'My note' : ''
  await admin.json('/client/reminders', { method: 'POST', json: { channel_id: channel, message_id: target.id, at, note } })
  await t.hub.notifications.flush()
  const b = holding()
  const pending = t.hub.schedules.runDue(at)
  await b.entered
  const source = { channelId: channel, messageId: target.id }
  try {
    if (change === 'edit') await t.hub.twin.simulateUserMessageEdit({ ...source, content: 'changed' })
    if (change === 'delete' || change === 'note') await t.hub.twin.simulateUserMessageDelete(source)
  } finally { b.resume() }
  await pending
  const expected = note || (change === 'unchanged' ? 'read Spoiler' : 'Reminder')
  expect(bodies()).toEqual([expected, expected])
})
