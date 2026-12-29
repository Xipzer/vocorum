// What people type for a message they remember: typed wrong, one or several, half a word, a number, an address. Words of a
// chat somebody may not open are never what is found for them.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, phone: TestDevice, general: string, secret: string
const ids: Record<string, string> = {}
const SAID = {
  lamps: 'The harbour lamps are lit from dusk', reminder: 'Set a reminder for the ferry', milk: 'Please don’t forget the milk', notes: 'The release-notes are ready', load: 'loadMessages reads src/store.ts twice',
  cafe: 'Lunch at the Café Büro', table: 'Timetable changes on Sunday', version: 'We are on v2.1 now', other: 'Отчёт готов', guest: 'message list is slow',
}
beforeAll(async () => {
  t = await startTestHub()
  phone = await pairedDevice(t.hub)
  const state = await phone.json('/client/state')
  general = state.channels.find((c: { name: string }) => c.name === 'general').id
  secret = (await phone.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'hidden-plans' } })).id
  for (const [key, content] of Object.entries(SAID)) ids[key] = (await phone.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content } })).id
  for (const content of ['The zeppelin lands on Monday', 'A harbor for zeppelins', '||pomegranate|| for the party']) ids[content] = (await phone.json(`/client/channels/${secret}/messages`, { method: 'POST', json: { content } })).id
  await t.hub.search.flush()
}, 60_000)
afterAll(() => t.cleanup())

const all = () => new Set([general, secret])
const search = (q: string, channels = all(), more = {}) => t.hub.search.search(q, { userId: '71', channels, ...more })
const named = async (q: string, channels?: Set<string>) => (await search(q, channels)).results.map((r) => Object.keys(ids).find((key) => ids[key] === r.messageId))

const TYPED: Array<[string, keyof typeof SAID]> = [
  ['harbour', 'lamps'], ['harb', 'lamps'], ['HARBOUR ', 'lamps'], ['lamps harbour', 'lamps'], ['harbuor', 'lamps'], ['harbour lapms', 'lamps'], ['harbour lamp', 'lamps'],
  ['reminders', 'reminder'], ['remindr', 'reminder'], ['reminder ferry', 'reminder'], ['dont forget', 'milk'], ["don't forget", 'milk'], ['don’t forget', 'milk'], ['forget milk', 'milk'], ['froget the milk', 'milk'],
  ['release notes', 'notes'], ['release-notes', 'notes'], ['releasenotes', 'notes'], ['release note', 'notes'], ['loadMessages', 'load'], ['load messages', 'load'], ['src/store.ts', 'load'], ['store.ts', 'load'],
  ['cafe', 'cafe'], ['cafe buro', 'cafe'], ['café', 'cafe'], ['time table', 'table'], ['timetabel', 'table'], ['v2.1', 'version'], ['отчет', 'other'], ['ОТЧЁТ', 'other'],
]
test('each of these finds its message', async () => {
  const lost: string[] = []
  for (const [typed, want] of TYPED) if (!(await named(typed)).slice(0, 3).includes(want)) lost.push(typed)
  expect(lost).toEqual([])
})
test('a message by its number or its address, and somebody who may not open it learns nothing', async () => {
  for (const typed of [ids['lamps']!, `https://hub.example.com/#/c/${general}/${ids['lamps']}`, ['https://discord.com', 'channels', '1', general, ids['lamps']].join('/')]) expect(await named(typed), typed).toEqual(['lamps'])
  const hidden = ids['The zeppelin lands on Monday']!
  expect(await search(hidden, new Set([general]))).toEqual(await search('1234567890123456789', new Set([general])))
})
test('a word that only a hidden chat has is neither found nor told', async () => {
  const mine = new Set([general])
  expect(await search('zepelin', mine)).toEqual(await search('qwertzuio', mine))
  // "harbor" stands only there: for him the near word is the other one, and is marked.
  expect((await search('harbor', mine)).results).toMatchObject([{ messageId: ids['lamps'], snippet: expect.stringContaining('**harbour**') }])
  expect(await search('lamps in:hidden', mine)).toMatchObject({ total: 0, results: [] })
  expect(await named('monday in:hiden')).toEqual(['The zeppelin lands on Monday'])
})
test('what is hidden from him changes nothing in what he is answered', async () => {
  const add = async (name: string) => (await phone.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name } })).id as string
  const say = async (channel: string, content: string) => (await phone.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content } })).id as string
  // A chat with half the name of his, and a person: "in:quay" and "from:robin" mean his all the same.
  const quays = await add('quay-lights'), quay = await add('quay'), mine = new Set([general, quays])
  const lit = await say(quays, 'Seen from the marmalade side')
  const only = async (q: string) => (await search(q, mine)).results.map((r) => r.messageId)
  expect(await only('in:quay')).toEqual([lit])
  const [near, far] = ['80000000000000011', '80000000000000012'], { prisma } = t.hub.twin
  await prisma.user.create({ data: { id: near, username: 'robin-lamplighter', bot: false } })
  await prisma.user.create({ data: { id: far, username: 'robin', bot: false } })
  await prisma.guildMember.create({ data: { guildId: t.config.guildId, userId: near } })
  await t.hub.twin.mirrorMessage({ id: '1587000000000000001', channelId: quays, authorId: near, content: 'All lit', timestamp: new Date() } as Parameters<typeof t.hub.twin.mirrorMessage>[0])
  await t.hub.search.flush()
  expect(await only('from:robin in:quay-lights')).toEqual(['1587000000000000001'])
  // More words near to what he typed than are tried, all of a hidden chat, and nearer than his own.
  for (let i = 0; i < 9; i++) await say(quay, [...'bcdefghijklnopqrstuvwxyz'].map((x) => `mar${x}alade`).join(' '))
  await t.hub.search.flush()
  expect(await only('maralaed')).toEqual([lit])
})
test('what a spoiler hides is found and not shown', async () => {
  const { results } = await search('pomegranat party')
  expect(results).toHaveLength(1)
  expect((await search('pomegranite')).results[0]!.snippet).not.toMatch(/pomegran|\*\*/)
})
test('exact stays exact, and what finds something asks for nothing more', async () => {
  for (const typed of ['"harbuor"', '99123', 'src/stroe.ts', 'harbour tomatoes', 'https://example.com/harbuor']) expect((await search(typed)).results, typed).toEqual([])
  const asked = vi.spyOn(t.hub.store.db, 'executeAside')
  await search('harbour')
  expect(asked.mock.calls.length).toBeLessThanOrEqual(2)
  asked.mockRestore()
})
test('a second page has the words of the first', async () => {
  for (let i = 0; i < 5; i++) await phone.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: `Orchard ${i}` } })
  await t.hub.search.flush()
  const one = await search('orchrad', all(), { limit: 3 }), two = await search('orchrad', all(), { limit: 3, offset: 3 })
  expect([one.total, two.total]).toEqual([5, 5])
  expect(new Set([...one.results, ...two.results].map((r) => r.messageId)).size).toBe(5)
})
