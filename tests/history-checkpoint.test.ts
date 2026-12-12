import { expect, test } from 'vitest'
import { pairedDevice, startTestHub } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'

type State = { history?: { instance: string; versions: Record<string, number> } }
type Page = { messages: Array<{ id: string; content: string }> }

test('with no open sockets, hub updates invalidate history and a private receipt invalidates only its viewer', async () => {
  const t = await startTestHub()
  try {
    const device = await pairedDevice(t.hub)
    const channel = (await device.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general')
    const channel_id = channel.id as string
    const { id } = await device.json(`/client/channels/${channel_id}/messages`, { method: 'POST', json: { content: 'Saved before disconnect' } })
    const version = async () => (await device.json<State>('/client/state')).history!.versions[channel_id]!
    const before = await version()
    expect(t.hub.events.connections()).toHaveLength(0)
    const audience = { channelId: channel_id }
    t.hub.events.send('MESSAGE_UPDATE', { channel_id, id }, audience)
    expect(await version()).toBe(before + 1)
    const mine = { ...audience, userId: t.config.ownerUserId }
    t.hub.events.send('MESSAGE_ACK', { channel_id, message_id: id }, mine)
    t.hub.events.send('MESSAGE_DELIVERY', { channel_id, id }, { ...audience, userId: 'someone-else' })
    expect(await version()).toBe(before + 1)
    t.hub.events.send('MESSAGE_DELIVERY', { channel_id, id }, mine)
    t.hub.events.send('PRIVATE_REPLY', { channel_id, id }, mine)
    t.hub.events.send('PRIVATE_REPLY_DELETE', { channel_id, id }, mine)
    expect(await version()).toBe(before + 4)
    expect(t.hub.events.history(() => false).versions).toEqual({})
  } finally { await t.cleanup() }
})

test('a history checkpoint repairs edits and deletions behind the newest id exactly as a fresh reader sees them', async () => {
  const t = await startTestHub()
  const bot = await startDemoBot(t.hub)
  try {
    const a = await pairedDevice(t.hub, 'before')
    const b = await pairedDevice(t.hub, 'fresh')
    const channels = [bot.thread.id, bot.website.id, bot.kimaki.id]
    const old = await bot.thread.send('First draft')
    const removed = await bot.website.send('Withdrawn')
    await bot.thread.send('Unchanged last message')
    await bot.website.send('Unchanged last message')
    const read = async (device: typeof a, id: string) => (await device.json<Page>(`/client/channels/${id}/messages`)).messages.map(({ id, content }) => ({ id, content }))
    const before = (await a.json<State>('/client/state')).history
    expect(before).toBeDefined()
    const cached = await Promise.all(channels.map((id) => read(a, id)))
    await old.edit('Final draft')
    await removed.delete()
    const after = (await a.json<State>('/client/state')).history!
    expect(after.instance).toBe(before!.instance)
    const changed = channels.filter((id) => before!.versions[id] !== after.versions[id])
    expect(changed).toEqual(channels.slice(0, 2))
    const repaired = await Promise.all(channels.map((id, i) => changed.includes(id) ? read(a, id) : cached[i]))
    const fresh = await Promise.all(channels.map((id) => read(b, id)))
    expect(repaired).toEqual(fresh)
    expect(fresh[0]).toContainEqual({ id: old.id, content: 'Final draft' })
    expect(fresh[1]!.some((m) => m.id === removed.id)).toBe(false)
  } finally {
    await bot.stop()
    await t.cleanup()
  }
})
