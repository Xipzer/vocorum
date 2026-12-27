// After a start the links between threads are read from every message there is, which takes seconds on
// a hub that is used. The app's first page does not wait for that: it comes without them, and
// they follow by themselves. What happens meanwhile is not lost, and does not stop the reading.
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { Links } from '../src/links.ts'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let device: TestDevice
const [A, B, C] = ['900000000000000201', '900000000000000202', '900000000000000203'] as const
const say = (thread: string, content: string) => t.hub.twin.simulateUserMessage({ channelId: thread, userId: t.config.botUserId, content })

beforeAll(async () => {
  t = await startTestHub()
  device = await pairedDevice(t.hub)
  const channel = (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: 'work', type: 0 })).id
  for (const id of [A, B, C]) await t.hub.twin.mirrorChannel({ id, guildId: t.config.guildId, type: 11, name: id, parentId: channel })
  await say(A, `see <#${B}>`)
})
afterEach(() => { vi.restoreAllMocks() })
afterAll(async () => { await t?.cleanup() })

// The links as they are right after a start, with the reading held until release(): before it reads, or with what it read in hand.
function started(when: 'before' | 'read' = 'before') {
  const sessions = t.hub.sessions as unknown as { links: Links; emit: (event: string, data: unknown) => void }
  sessions.links.stop()
  const links = new Links(t.hub, (counts) => sessions.emit('SESSION_LINKS', counts))
  sessions.links = links
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  let got = () => {}
  const read = new Promise<void>((resolve) => { got = resolve }), twin = t.hub.twin, beside = twin.readBeside.bind(twin)
  vi.spyOn(twin, 'readBeside').mockImplementation(async (sql, args) => {
    if (!/SELECT id, channelId, content, embeds/.test(sql)) return beside(sql, args)
    if (when === 'before') await held
    const page = await beside(sql, args)
    got()
    await held
    return page as never
  })
  void links.start()
  return { links, release, read }
}

test('the first page comes before the links are known, and they follow', async () => {
  const { release } = started()
  const send = vi.spyOn(t.hub.events, 'send')
  const state = await device.json('/client/state')
  expect(state.threads.map((c: { id: string }) => c.id)).toContain(A)
  expect(state).not.toHaveProperty('links')
  expect(state.sessionThreads).toEqual({})
  const told = () => send.mock.calls.filter(([event]) => event === 'SESSION_LINKS').map(([, counts]) => counts)
  expect(told()).toEqual([])
  release()
  await waitFor(() => told().length)
  expect(told()).toEqual([{ [A]: 1, [B]: 1 }])
  expect((await device.json('/client/state')).links).toEqual({ [A]: 1, [B]: 1 })
})

test('a message that names a thread during the reading does not stand in for all the others', async () => {
  const { links, release } = started()
  await say(C, `and <#${A}>`)
  await waitFor(() => (links as unknown as { candidates: Map<string, unknown> }).candidates.size > 0)
  release()
  await links.whenReady()
  expect(links.counts()).toEqual({ [A]: 2, [B]: 1, [C]: 1 })
})

test('a message deleted or edited while its page is on its way does not come back with its old link', async () => {
  const [D, E, F] = ['900000000000000204', '900000000000000205', '900000000000000206'] as const
  for (const id of [D, E, F]) await t.hub.twin.mirrorChannel({ id, guildId: t.config.guildId, type: 11, name: id })
  const [deleted, emptied, moved] = [await say(D, `see <#${E}>`), await say(E, `see <#${F}>`), await say(F, `see <#${D}>`)]
  const { links, release, read } = started('read')
  await read
  await t.hub.twin.simulateUserMessageDelete({ channelId: D, messageId: deleted.id })
  await t.hub.twin.simulateUserMessageEdit({ channelId: E, messageId: emptied.id, content: 'nothing to see' })
  await t.hub.twin.simulateUserMessageEdit({ channelId: F, messageId: moved.id, content: `see <#${E}>` })
  release()
  await links.whenReady()
  const counts = links.counts()!
  expect([counts[D], counts[E], counts[F]]).toEqual([undefined, 1, 1])
})
