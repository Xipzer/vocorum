// Connect: two people, each with his own Vocorum, write to each other (connect.ts, connect-box.ts).
import crypto from 'node:crypto'
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { connected, side, type Side } from './connect-kit.ts'
import { P } from '../src/access.ts'
import { withoutPass } from '../src/passes.ts'
import { connectLink } from '../src/connect.ts'
import { connectLinkIn, connectPageLink } from '../src/connect-words.ts'
import { maskSecrets } from '../src/mask-secrets.ts'
import { pairedDevice, startTestHub, waitFor } from './helpers.ts'
import { fakeRelay } from './pass-kit.ts'
import { roadFolders } from './road-kit.ts'

const folders = roadFolders()
let relay: Awaited<ReturnType<typeof fakeRelay>>, sam: Side, robin: Side, link = ''
beforeAll(async () => {
  relay = await fakeRelay()
  ;({ sam, robin, link } = await connected(relay.url, folders.dir))
}, 90_000)
afterAll(async () => { await Promise.all([sam?.t.cleanup(), robin?.t.cleanup()]); await relay.stop(); folders.clean() })
const put = (s: Side, name: string, data: Buffer) => s.device.json('/client/uploads', { method: 'POST', body: new Uint8Array(data), headers: { 'content-type': 'application/octet-stream', 'x-filename': name } })
const reads = (s: Side, words: string) => waitFor(async () => (await s.chat()).includes(words), { timeout: 20_000 })

test('one link, one yes: both have the other by name in their messages, and write', async () => {
  const [here] = (await sam.device.json('/client/friends')).friends, [there] = (await robin.device.json('/client/friends')).friends
  expect(here).toMatchObject({ name: 'Robin', state: 'on', waiting: [] })
  expect(there).toMatchObject({ name: 'Sam', state: 'on' })
  expect((await sam.device.json('/client/dms')).channels).toMatchObject([{ id: here.channel_id, recipients: [{ id: here.user_id, global_name: 'Robin' }] }])
  await robin.device.json(`/client/channels/${there.channel_id}/messages`, { method: 'POST', json: { content: 'the bench is green' } })
  await reads(sam, 'friend: the bench is green')
  await sam.say('which bench')
  await reads(robin, 'friend: which bench')
  expect(relay.carried()).not.toMatch(/bench|Robin/)
  // Unread for him, as from anybody.
  expect(await sam.hub.store.readIn(sam.me, here.channel_id)).not.toBe((await sam.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: here.channel_id } })).lastMessageId)
})

test('the link is for one, for a day, and says no more than that it is over', async () => {
  const max = await side('Max', relay.url, folders.dir)
  try {
    const yes = (json: object) => max.device.fetch('/client/friends', { method: 'POST', json })
    expect(await (await max.device.fetch('/client/friends/look', { method: 'POST', json: { link: `from Sam: ${link} bye` } })).json()).toMatchObject({ name: 'Sam' })
    expect((await yes({ link })).status).toBe(410)
    expect((await yes({ link: 'vocorum://connect/abc' })).status).toBe(400)
    expect(sam.hub.friends.all()).toHaveLength(1)
    const own = await max.device.json('/client/friends/link', { method: 'POST', json: {} })
    expect((await yes({ link: own.link })).status).toBe(409)
  } finally { await max.t.cleanup() }
}, 60_000)

test('the link is found in what was copied with it, and what is none says so', () => {
  const made = (name: string, ago = 0) => connectLink({ peer: 'ab'.repeat(32), secret: crypto.randomBytes(32).toString('base64url'), madeAt: Date.now() - ago, relay: 'https://relay.example.com/', name })
  const link = made('Sam'), folded = (n: number, before = '') => link.match(new RegExp(`.{1,${n}}`, 'g'))!.map((l) => before + l)
  for (const text of [link, `Paste this:\n${link}\nSee you`, `“${link}”`, `‘${link}’.`, `(${link})`, `<${link}>`, link.replace('vocorum', 'Vocorum'), `${made('Sam', 3_600_000)}\n${link}`, `${link} ${made('Sam', 3_600_000)}`,
    folded(76).join('\n'), [...folded(70, '> '), '> See you'].join('\r\n'), [...folded(64), '', 'Sent from a phone'].join('\n')]) expect(connectLinkIn(text), text).toBe(link)
  // By way of the page, alone and in the whole message; folded, and an older one beside it.
  const page = connectPageLink(link)
  for (const text of [page, page.replace('connect#', 'connect/#'), page.replace('#', '?fbclid=Ab_1&x=2#'), `Open this:\n${page}\n\nOr paste it.\n${link}`, `${page} ${made('Sam', 3_600_000)}`, `${connectPageLink(made('Sam', 3_600_000))}\n${page}`, page.match(/.{1,70}/g)!.map((l) => `> ${l}`).join('\r\n')]) expect(connectLinkIn(text), text).toBe(link)
  for (const text of [`Here ${page} and ${link}`, page, `${page.replace('#', '?fbclid=Ab_1&x=2#')}.`]) {
    expect(maskSecrets(text)).not.toContain(page.slice(60))
    expect(withoutPass(text)).not.toContain(page.slice(60))
  }
  for (const text of ['', 'Paste this in Vocorum', page.slice(0, 110), page.replace('xipzer', 'somebody'), link.slice(0, 90), 'vocorum://pair?h=hub.example', `vocorum://connect/a${'\na'.repeat(3_000_000)}`, `https://example.com/${link.slice(18)}`]) expect(connectLinkIn(text), text.slice(0, 99)).toBeNull()
})

test('on for everybody: nothing is fetched and no relay is spoken to before he makes a link or says yes, nor after the last one is over', { timeout: 90_000 }, async () => {
  const meets = await fakeRelay(), t = await startTestHub(), ann = await side('Ann', meets.url, folders.dir)
  let fetched = 0
  const on = async () => {
    delete t.hub.options.config.connect
    t.hub.friends.forAll = meets.url
    t.hub.friends.program = async () => { fetched++; return folders.dir }
    await t.hub.friends.start()
  }
  const spoken = async (n: number) => { await new Promise((r) => setTimeout(r, 1000)); expect([fetched, meets.here().length]).toEqual([n, n ? expect.any(Number) : 0]) }
  try {
    // Off, as it is for everybody today, and by the word of the config whatever holds for everybody.
    await t.hub.friends.start(); expect(t.hub.friends.on).toBe(false)
    t.hub.friends.forAll = meets.url; t.hub.options.config.connect = null
    await t.hub.friends.start(); expect(t.hub.friends.on).toBe(false)
    await on(); expect(t.hub.friends.on).toBe(true)
    const me = await pairedDevice(t.hub, 'phone'), yes = (link: string) => me.fetch('/client/friends', { method: 'POST', json: { link } })
    await me.json('/client/friends'); await me.json('/client/friends/link')
    const old = connectLink({ peer: 'ab'.repeat(32), secret: crypto.randomBytes(32).toString('base64url'), madeAt: Date.now() - 2 * 86_400_000, relay: meets.url, name: 'Old' })
    expect((await yes(old)).status).toBe(410)
    await spoken(0)
    // Looked at is not yes. A yes that comes to nothing leaves nothing behind.
    const { link, id } = await ann.device.json('/client/friends/link', { method: 'POST', json: {} })
    await me.json('/client/friends/look', { method: 'POST', json: { link } })
    expect(fetched).toBe(0)
    await ann.device.json(`/client/friends/link/${id}`, { method: 'DELETE' })
    await waitFor(() => meets.here().length === 0, { timeout: 20_000 })
    expect([410, 504]).toContain((await yes(link)).status)
    expect(fetched).toBe(1)
    await waitFor(() => meets.here().length === 0, { timeout: 20_000 })
    // His own link holds the road for its day, and not longer.
    await me.json('/client/friends/link', { method: 'POST', json: {} })
    await waitFor(() => meets.here().length === 1, { timeout: 20_000 })
    await t.hub.store.db.execute({ sql: 'UPDATE friend_links SET until = ?', args: [Date.now() + 1500] })
    Object.assign(t.hub.friends, { linked: Date.now() + 1500 }); (t.hub.friends as unknown as { owes(): void }).owes()
    await waitFor(() => meets.here().length === 0, { timeout: 20_000 })
    await t.hub.friends.stop(); await on()
    await spoken(2)
    expect(meets.here()).toEqual([])
  } finally { await t.cleanup(); await ann.t.cleanup(); await meets.stop() }
})

type Inside = { needed(): Promise<boolean>; make(...a: unknown[]): Promise<unknown>; rest(): Promise<void>; linked: number }
const inside = (s: Side) => s.hub.friends as unknown as Inside
const over = async (s: Side) => { await s.hub.store.db.execute({ sql: 'UPDATE friend_links SET until = ?', args: [Date.now() - 1] }); inside(s).linked = 0 }
const linkOf = async (s: Side) => (await s.device.json('/client/friends/link', { method: 'POST', json: {} })) as { link: string; id: string }

test('the road does not go from under who is just coming in, or a link just being made', { timeout: 90_000 }, async () => {
  const meets = await fakeRelay(), [ann, ben] = await Promise.all([side('Ann', meets.url, folders.dir), side('Ben', meets.url, folders.dir)])
  try {
    // The link's day ends while the database is asked, and there he makes another.
    await linkOf(ann); await over(ann)
    const at = inside(ann), { needed, make } = at
    let made: Promise<{ link: string }> | null = null
    at.needed = async () => {
      const is = await needed.call(at)
      if (!made) { made = linkOf(ann); await made }
      return is
    }
    await at.rest()
    at.needed = needed
    const { link } = await made!
    // A road begun anew has its line to the relay a moment after the link.
    await waitFor(() => meets.here().length === 1)
    // And while Ben is being written down.
    at.make = async (...a) => { await over(ann); await at.rest(); return make.apply(at, a) }
    await ben.device.json('/client/friends', { method: 'POST', json: { link } })
    expect([ann, ben].map((s) => s.friend().state)).toEqual(['on', 'on'])
    await ann.say('still here')
    await waitFor(async () => (await ben.chat()).includes('friend: still here'), { timeout: 20_000 })
  } finally { await Promise.all([ann.t.cleanup(), ben.t.cleanup()]); await meets.stop() }
})

test('no road comes up for a link that ended while it was on its way', { timeout: 90_000 }, async () => {
  const meets = await fakeRelay(), ann = await side('Ann', meets.url, folders.dir)
  let asked = 0, ready = () => {}
  const begin = async (program: () => Promise<string>) => { ann.hub.friends.program = async () => { asked++; return program() }; await ann.hub.friends.start() }
  try {
    // No network until the link is over: it is not tried again.
    await linkOf(ann); await ann.hub.friends.stop()
    await begin(async () => { throw new Error('no network') })
    await waitFor(() => asked === 1)
    await over(ann)
    await new Promise((r) => setTimeout(r, 7000)) // The second try comes after 5 seconds.
    expect(asked).toBe(1)
    // Ended by hand while the program is still being fetched.
    await ann.hub.friends.stop()
    ann.hub.friends.program = async () => folders.dir
    await ann.hub.friends.start()
    const { id } = await linkOf(ann)
    await ann.hub.friends.stop()
    await begin(() => new Promise((r) => { ready = () => r(folders.dir) }))
    await waitFor(() => asked === 2)
    await ann.device.json(`/client/friends/link/${id}`, { method: 'DELETE' })
    ready()
    await waitFor(() => (ann.hub.friends as unknown as { starting: unknown; way: unknown }).starting === null, { timeout: 20_000 })
    await waitFor(() => (ann.hub.friends as unknown as { way: unknown }).way === null, { timeout: 5000 })
    await new Promise((r) => setTimeout(r, 1000))
    expect(meets.here()).toEqual([])
  } finally { await ann.t.cleanup(); await meets.stop() }
})

test('both have a link of the other and say yes at the same moment: one chat each', { timeout: 60_000 }, async () => {
  const [ann, ben] = await Promise.all([side('Ann', relay.url, folders.dir), side('Ben', relay.url, folders.dir)])
  try {
    const links = await Promise.all([ann, ben].map(async (s) => (await s.device.json('/client/friends/link', { method: 'POST', json: {} })).link as string))
    const both = await Promise.allSettled([ann.device.json('/client/friends', { method: 'POST', json: { link: links[1] } }), ben.device.json('/client/friends', { method: 'POST', json: { link: links[0] } })])
    expect(both.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled'])
    for (const s of [ann, ben]) expect(s.hub.friends.all().map((f) => f.state)).toEqual(['on'])
    await ann.say('both')
    await waitFor(async () => (await ben.chat()).includes('friend: both'))
  } finally { await Promise.all([ann.t.cleanup(), ben.t.cleanup()]) }
})

test('a new name is there at once', async () => {
  const name = async () => (await robin.device.json('/client/friends')).friends[0].name
  for (const one of ['Sam Reed', 'Sam']) {
    await sam.device.json('/client/me', { method: 'PATCH', json: { global_name: one } })
    await waitFor(async () => (await name()) === one, { timeout: 10_000 })
  }
})

test('edits, deletions, reactions and replies reach the same message over there', async () => {
  const first = await sam.say('wrnog'), chat = sam.friend().channel
  await reads(robin, 'friend: wrnog')
  await sam.hub.api.editMessage(sam.hub.byHand, chat, first, { content: 'wrong' })
  await reads(robin, 'friend: wrong')
  const theirs = (await robin.hub.twin.prisma.message.findFirstOrThrow({ where: { content: 'wrong' } })).id
  await robin.device.fetch(`/client/channels/${robin.friend().channel}/messages/${theirs}/reactions/${encodeURIComponent('👍')}`, { method: 'PUT' })
  const faces = () => sam.hub.twin.prisma.reaction.findMany({ where: { messageId: first } })
  // One of Robin's own hub is none at Sam's: said, and it does not stand at Robin's alone.
  for (const own of ['party:123456789012345678', '<a:party:123456789012345678>']) {
    const no = await robin.device.fetch(`/client/channels/${robin.friend().channel}/messages/${theirs}/reactions/${encodeURIComponent(own)}`, { method: 'PUT' })
    expect([no.status, ((await no.json()) as { error: string }).error]).toEqual([400, 'Their Vocorum does not have this emoji. Choose another one.'])
  }
  expect(await robin.hub.twin.prisma.reaction.count({ where: { messageId: theirs } })).toBe(1)
  await waitFor(async () => (await faces()).length === 1)
  expect(await faces()).toMatchObject([{ emoji: '👍', userId: sam.friend().id }])
  await robin.say('right', { message_reference: { message_id: theirs } })
  await reads(sam, 'friend: right')
  expect(JSON.parse((await sam.hub.twin.prisma.message.findFirstOrThrow({ where: { content: 'right' } })).messageReference!)).toMatchObject({ message_id: first })
  await robin.device.fetch(`/client/channels/${robin.friend().channel}/messages/${theirs}/reactions/${encodeURIComponent('👍')}`, { method: 'DELETE' })
  await waitFor(async () => (await faces()).length === 0)
  await sam.hub.api.deleteMessage(sam.hub.byHand, chat, first)
  await waitFor(async () => !(await robin.chat()).includes('friend: wrong'))
})

test('a picture and a large file arrive whole; what is written after the large one does not wait for it', { timeout: 90_000 }, async () => {
  const large = crypto.randomBytes(6_000_000), up = await put(sam, 'large.bin', large)
  await sam.device.json(`/client/channels/${sam.friend().channel}/messages`, { method: 'POST', json: { content: 'here it is', attachmentIds: [up.id] } })
  await sam.say('and this is after it')
  await reads(robin, 'friend: and this is after it')
  await reads(robin, 'friend: here it is')
  const m = await robin.hub.twin.prisma.message.findFirstOrThrow({ where: { content: 'here it is' } }), [a] = JSON.parse(m.attachments)
  expect(a).toMatchObject({ filename: 'large.bin', size: large.length })
  expect(await robin.hub.attachments.digest((await robin.hub.store.getAttachment(a.id))!)).toBe(crypto.createHash('sha256').update(large).digest('hex'))
  // No other file of his is to be had by asking.
  const other = await put(sam, 'other.txt', Buffer.from('not for him'))
  expect(await robin.hub.friends.ask(robin.friend(), { op: 'file', id: (await sam.hub.twin.prisma.message.findFirstOrThrow({ where: { content: 'here it is' } })).id, file: other.id, at: 0 })).toEqual({ ok: false, why: 'none' })
})

test('words longer than a line carries come whole, and name nobody by a number', async () => {
  const long = `${'ö lang '.repeat(20_000)}end`
  await sam.say(long)
  await reads(robin, `friend: ${long}`)
  await sam.say(`ask <@${sam.friend().id}> or <@&123456> <:wave:99999>`)
  await reads(robin, 'friend: ask @Robin or @&123456 :wave:')
})

test('fifty pictures with long descriptions come whole, and what stands behind them too', { timeout: 60_000 }, async () => {
  const ids = await Promise.all(Array.from({ length: 50 }, async (_, i) => (await put(sam, `${i}.txt`, Buffer.from(`file ${i}`))).id as string))
  await sam.device.json(`/client/channels/${sam.friend().channel}/messages`, { method: 'POST', json: { content: 'all fifty', attachmentIds: ids, descriptions: Object.fromEntries(ids.map((id) => [id, 'ö'.repeat(1_000)])) } })
  await sam.say('behind them')
  await reads(robin, 'friend: behind them')
  await reads(robin, 'friend: all fifty')
  const m = await robin.hub.twin.prisma.message.findFirstOrThrow({ where: { content: 'all fifty' } }), files = JSON.parse(m.attachments)
  expect(files).toHaveLength(50)
  expect(files[49]).toMatchObject({ filename: '49.txt', description: 'ö'.repeat(1_000) })
})

test('a clock that was a year ahead once holds nothing up after it', async () => {
  const f = sam.friend(), now = Date.now
  Date.now = () => now() + 365 * 86_400_000
  try { await sam.say('from next year'); await waitFor(() => f.last > now() * 1000 + 86_400_000_000) } finally { Date.now = now }
  await reads(robin, 'friend: from next year')
  await sam.say('and from today')
  await reads(robin, 'friend: and from today')
})

test('a file goes on where it was cut, and one that is offered again is read once', { timeout: 60_000 }, async () => {
  const data = crypto.randomBytes(3_000_000), up = await put(sam, 'cut.bin', data), asked: number[] = [], f = robin.friend(), ask = robin.hub.friends.ask.bind(robin.hub.friends)
  let cut = false
  robin.hub.friends.ask = async (who, q) => {
    if (q['op'] === 'file') { if (!cut && (q['at'] as number) > 1_000_000) { cut = true; throw new Error('away') } asked.push(q['at'] as number) }
    return ask(who, q)
  }
  try {
    await sam.device.json(`/client/channels/${sam.friend().channel}/messages`, { method: 'POST', json: { content: 'cut in the middle', attachmentIds: [up.id] } })
    await waitFor(() => cut)
    robin.hub.friends.box.line(f)
    await reads(robin, 'friend: cut in the middle')
  } finally { robin.hub.friends.ask = ask }
  expect(asked.filter((at) => at === 0)).toHaveLength(1)
  expect(new Set(asked).size).toBe(asked.length)
})

test('a friend is nobody of this hub', async () => {
  const id = sam.friend().id, h = sam.hub, chat = sam.friend().channel
  expect((await sam.device.fetch(`/client/users/${id}/welcome`, { method: 'POST', json: {} })).status).toBe(404)
  expect(await h.community.pending()).not.toContain(id)
  await expect(h.fullAccess.end(id)).rejects.toThrow('Disconnect')
  expect((await sam.device.json('/client/state')).users.map((u: { id: string }) => u.id)).not.toContain(id)
  const view = await h.access.view(id)
  expect([...view.channels.keys()]).toEqual([chat])
  expect(view.guilds.size).toBe(0)
  expect(await h.store.listDevices()).toHaveLength(1)
})

test('his words alert, count, and are found, as from anybody; his links are not opened from here', async () => {
  const h = sam.hub, pushed: { userId?: string; title: string; kind: string }[] = [], push = h.notifications.pushAll.bind(h.notifications), looked: string[] = [], look = h.linkPreviews.preview.bind(h.linkPreviews)
  h.notifications.pushAll = async (payload, only) => { pushed.push({ userId: only.userId, title: payload.title, kind: payload.kind }); return push(payload, only) }
  h.linkPreviews.preview = async (id) => { looked.push(id) }
  try {
    await robin.say('a kingfisher at https://example.com/pond')
    await reads(sam, 'friend: a kingfisher at https://example.com/pond')
    await waitFor(async () => { await h.notifications.flush(); return pushed.length })
    expect(pushed).toEqual([{ userId: sam.me, title: 'Robin', kind: 'mention' }])
    expect((await sam.device.json('/client/search?q=kingfisher')).total).toBe(1)
    expect(looked).toEqual([])
    expect((await sam.device.json(`/client/channels/${sam.friend().channel}/messages`)).messages?.length ?? 1).toBeGreaterThan(0)
    // His line in a server is a stranger's to nobody: he is in none, and named nowhere.
    expect((await sam.device.json('/client/state')).members[sam.t.config.guildId].map((m: { user_id: string }) => m.user_id)).not.toContain(sam.friend().id)
  } finally { h.notifications.pushAll = push; h.linkPreviews.preview = look }
})

test('what no friend may ask, or says wrongly, changes nothing', async () => {
  const f = robin.friend(), ask = (q: Record<string, unknown>) => robin.hub.friends.ask(f, q), was = await sam.chat()
  expect(await ask({ op: 'channels' })).toEqual({ ok: false, why: 'unknown' })
  const after = sam.friend().heard, n = after + 1
  expect(await ask({ op: 'take', after: after - 1, items: [] })).toEqual({ ok: false, why: 'other', n: after })
  for (const items of [[{ n: after, do: 'say', id: '1', text: 'old' }], [{ n: 1e300, do: 'say', id: '1', text: 'far' }]]) {
    expect(await ask({ op: 'take', after, items })).toEqual({ ok: false, why: 'no' })
  }
  // A message of Sam's own is not Robin's to change: what he names is looked for among his.
  const mine = await sam.say('mine alone')
  await waitFor(() => sam.friend().acked === sam.friend().last)
  expect(await ask({ op: 'take', after, items: [{ n, do: 'edit', id: mine, text: 'not mine' }, { n: n + 1, do: 'gone', id: mine }, { n: n + 2, do: 'react', of: { mine: false, id: mine }, emoji: '<:x:1>', on: true }] })).toMatchObject({ ok: true })
  await new Promise((r) => setTimeout(r, 300))
  // By words: the one from next year stands last.
  expect((await sam.chat()).sort()).toEqual([...was, 'me: mine alone'].sort())
})

test('what a newer Vocorum sends, and what cannot be written, holds up nothing behind it', { timeout: 90_000 }, async () => {
  const f = robin.friend(), after = sam.friend().heard, n = Math.max(after, robin.friend().last) + 1, post = sam.hub.api.postMessage.bind(sam.hub.api)
  sam.hub.api.postMessage = async (v, channel, body, more) => { if (String(body['content']).includes('breaks')) throw new Error('made up'); return post(v, channel, body, more) }
  const later = (sam.hub.friends.box as unknown as { later: (key: string, ms: number, act: () => void) => void }), wait = later.later.bind(sam.hub.friends.box)
  later.later = (key, _ms, act) => wait(key, 100, act)
  sam.hub.friends.box.patience = 500
  try {
    expect(await robin.hub.friends.ask(f, { op: 'take', after, items: [{ n, do: 'dance', id: '77' }, { n: n + 1, do: 'say', id: 'x', text: 'no number' }, { n: n + 2, do: 'say', id: '78', text: 'this breaks' }, { n: n + 3, do: 'say', id: '79', text: 'behind it' }] })).toEqual({ ok: true, n: n + 3 })
    await reads(sam, 'friend: behind it')
    expect((await sam.chat()).filter((l) => /could not be shown|breaks/.test(l))).toEqual(['friend: *Something that was written here could not be shown.*'])
  } finally { sam.hub.friends.box.patience = 5 * 60_000; sam.hub.api.postMessage = post; delete (later as { later?: unknown }).later }
})

test('a forwarded picture goes with its words, and a poll says what it asks', async () => {
  const up = await put(sam, 'pond.txt', Buffer.from('a pond')), general = (await sam.device.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  const from = await sam.device.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: '', attachmentIds: [up.id] } })
  await sam.device.json(`/client/channels/${sam.friend().channel}/messages`, { method: 'POST', json: { message_reference: { type: 1, channel_id: general, message_id: from.id } } })
  await waitFor(async () => (await robin.hub.twin.prisma.message.findMany({ where: { channelId: robin.friend().channel } })).some((m) => m.attachments.includes('pond.txt')), { timeout: 20_000 })
  // One that is no longer whole here is named.
  const gone = await put(sam, 'gone.txt', Buffer.from('short')), whole = sam.hub.attachments.whole.bind(sam.hub.attachments)
  // Whole while he sends it, and gone when it is to leave.
  let asked = 0
  sam.hub.attachments.whole = async (row) => (row.filename === 'gone.txt' ? !asked++ : whole(row))
  try {
    await sam.device.json(`/client/channels/${sam.friend().channel}/messages`, { method: 'POST', json: { content: 'look', attachmentIds: [gone.id] } })
    await waitFor(async () => (await robin.chat()).some((l) => l === 'friend: look\n*gone.txt could not be sent.*'), { timeout: 20_000 })
  } finally { sam.hub.attachments.whole = whole }
  await sam.hub.twin.simulateUserMessage({ channelId: sam.friend().channel, userId: sam.me, content: '', extra: { poll: { question: { text: 'Which pond?' }, answers: [{ answer_id: 1, poll_media: { text: 'The near one' } }] } } })
  await waitFor(async () => (await robin.chat()).some((l) => l.startsWith('friend: **Which pond?**\n- The near one')))
})

test('a link for three: each has a key of its own, nobody comes twice, a fourth not at all, and one press ends the rest', { timeout: 90_000 }, async () => {
  const more = await Promise.all(['Kim', 'Ada', 'Lee', 'Max'].map((n) => side(n, relay.url, folders.dir))), [kim, ada, lee, max] = more as [Side, Side, Side, Side]
  const use = (s: Side, link: string) => s.device.fetch('/client/friends', { method: 'POST', json: { link } }).then((r) => r.status), links = async () => (await sam.device.json('/client/friends/link')).links
  try {
    for (const places of [0, 11, 1.5, '2']) expect((await sam.device.fetch('/client/friends/link', { method: 'POST', json: { places } })).status).toBe(400)
    const made = await sam.device.json('/client/friends/link', { method: 'POST', json: { places: 3 } })
    expect(made).toMatchObject({ places: 3, taken: [] })
    expect(made.link.length).toBeLessThan(210)
    expect(made.until - Date.now()).toBeLessThanOrEqual(86_400_000)
    expect(await use(kim, made.link)).toBe(200)
    expect((await links())[0]).toMatchObject({ id: made.id, places: 3, taken: [{ name: 'Kim' }] })
    expect(await sam.device.json(`/client/friends/link/${made.id}`)).toMatchObject({ places: 3, taken: [{ name: 'Kim' }] })
    expect(JSON.stringify(await links())).not.toContain(made.link.slice(-40))
    // Put out, the same link lets nobody in again, though it has places, nor does another that was out already.
    const { link: other, id } = await sam.device.json('/client/friends/link', { method: 'POST', json: { places: 2 } })
    const friend = (s: Side) => sam.hub.friends.all().find((f) => f.name === s.name)!
    await sam.device.json(`/client/friends/${friend(kim).id}`, { method: 'DELETE' })
    await waitFor(() => kim.friend().state === 'left')
    expect(await use(kim, made.link)).toBe(410)
    expect(await use(kim, other)).toBe(410)
    expect((await sam.device.json(`/client/friends/link/${id}`)).taken).toEqual([])
    await sam.device.json(`/client/friends/link/${id}`, { method: 'DELETE' })
    // Three at the same moment, two places.
    const said = await Promise.all([ada, lee, max].map((s) => use(s, made.link)))
    expect([...said].sort()).toEqual([200, 200, 410])
    expect((await links())[0].taken).toHaveLength(3)
    // The table refuses by itself, whatever the program thinks.
    await expect(sam.hub.store.db.execute('UPDATE friend_links SET used = used + 1 WHERE used = places')).rejects.toThrow('CHECK')
    const again = await sam.device.json('/client/friends/link', { method: 'POST', json: { places: 5 } })
    expect((await sam.device.json(`/client/friends/link/${again.id}`, { method: 'DELETE' })).links.map((l: { id: string }) => l.id)).not.toContain(again.id)
    expect(await use(kim, again.link)).toBe(410)
    const { link: fresh } = await sam.device.json('/client/friends/link', { method: 'POST', json: {} })
    expect(await use(kim, fresh)).toBe(200)
    for (const s of more) { const f = friend(s); if (f?.state === 'on') await sam.device.json(`/client/friends/${f.id}`, { method: 'DELETE' }) }
  } finally { await Promise.all(more.map((s) => s.t.cleanup())) }
})

test('a link that is sent in a chat is taken out, before an agent or a friend reads it', async () => {
  const { link, id } = await sam.device.json('/client/friends/link', { method: 'POST', json: {} })
  await sam.device.json(`/client/channels/${sam.friend().channel}/messages`, { method: 'POST', json: { content: `here: ${link}` } })
  await waitFor(async () => (await robin.chat()).some((l) => l.includes('a link to connect was taken out')))
  expect(JSON.stringify([await sam.chat(), await robin.chat()])).not.toContain('vocorum://connect/')
  expect(maskSecrets(`see ${link} now`)).not.toContain(link.slice(-60))
  await sam.device.json(`/client/friends/link/${id}`, { method: 'DELETE' })
})

test('Disconnect: both can still read, neither can write, and a new link opens the same chat', { timeout: 60_000 }, async () => {
  const f = sam.friend(), before = (await sam.chat()).length
  // One who heard of an end only as he asked is kept a while longer.
  for (const one of sam.hub.friends.all()) if (one !== f) await sam.hub.friends.save(one, { untold: 0 })
  // A room of his agent over there takes longer to close than the answer may.
  const drop = robin.hub.friends.jobs.drop.bind(robin.hub.friends.jobs)
  robin.hub.friends.jobs.drop = async (...of) => { await new Promise((r) => setTimeout(r, 3_000)); return drop(...of) }
  await sam.device.json(`/client/friends/${f.id}`, { method: 'DELETE' })
  robin.hub.friends.jobs.drop = drop
  await waitFor(() => robin.friend().state === 'left')
  for (const s of [sam, robin]) {
    expect((await s.device.fetch(`/client/channels/${s.friend().channel}/messages`, { method: 'POST', json: { content: 'still there?' } })).status).toBe(403)
    expect((await s.device.fetch(`/client/channels/${s.friend().channel}/messages`)).status).toBe(200)
    expect(BigInt((await s.device.json('/client/dms')).channels[0].permissions)).toBe(P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY)
  }
  expect(sam.friend().untold).toBe(0)
  await waitFor(() => relay.here().length === 0)
  const { link } = await robin.device.json('/client/friends/link', { method: 'POST', json: {} })
  await sam.device.json('/client/friends', { method: 'POST', json: { link } })
  expect(sam.friend()).toMatchObject({ id: f.id, channel: f.channel, state: 'on' })
  await robin.say('here again')
  await reads(sam, 'friend: here again')
  expect(await sam.chat()).toHaveLength(before + 1)
})

test('what was written while the other was away says when it was written, and stands where it came', { timeout: 60_000 }, async () => {
  const chat = robin.friend().channel, messages = async () => (await sam.device.json(`/client/channels/${sam.friend().channel}/messages`)).messages as { content: string; timestamp: string; written?: string }[]
  await Promise.all([sam, robin].map((s) => s.hub.friends.stop()))
  const long = `long ago ${'ö lang '.repeat(20_000)}`, ids = [await robin.say('from last night'), await robin.say(long)], then = new Date(Date.now() - 9 * 3_600_000)
  await robin.hub.twin.prisma.message.updateMany({ where: { id: { in: ids }, channelId: chat }, data: { timestamp: then } })
  // They were connected then already.
  await robin.hub.friends.save(robin.friend(), { since: then.getTime() - 1 })
  await Promise.all([sam, robin].map((s) => s.hub.friends.start()))
  await reads(sam, `friend: ${long}`)
  await robin.say('from now')
  await reads(sam, 'friend: from now')
  // Another one stands last here, from a clock that was a year ahead.
  const [now, second, first] = (await messages()).filter((m) => m.content !== 'from next year').sort((a, b) => b.timestamp.localeCompare(a.timestamp))
  expect(now).toMatchObject({ content: 'from now' })
  expect(now!.written).toBeUndefined()
  for (const m of [first!, second!]) {
    expect(Math.abs(Date.parse(m.written!) - then.getTime())).toBeLessThan(30_000)
    expect(Date.now() - Date.parse(m.timestamp)).toBeLessThan(60_000)
  }
  expect(first!.content).toBe('from last night')
})

test('two copies of one hub were on: what waited in the one goes, though the other has said something newer since', { timeout: 60_000 }, async () => {
  await Promise.all([sam, robin].map((s) => s.hub.friends.stop()))
  await sam.say('waits in this copy')
  await sam.say('and this too')
  // The other copy's word has come, with a number this one never gave.
  const f = robin.friend(), there = sam.friend().last + 7
  f.heard = there
  await robin.hub.store.db.execute({ sql: 'UPDATE friends SET heard = ? WHERE id = ?', args: [there, f.id] })
  await Promise.all([sam, robin].map((s) => s.hub.friends.start()))
  await reads(robin, 'friend: and this too')
  expect((await robin.chat()).filter((l) => /this/.test(l)).slice(-2)).toEqual(['friend: waits in this copy', 'friend: and this too'])
  await sam.say('and on it goes')
  await reads(robin, 'friend: and on it goes')
  await waitFor(async () => !(await sam.hub.friends.box.waiting(sam.friend())).length)
})

test('a friend whose hub names a number beyond all counting stops nothing here', { timeout: 60_000 }, async () => {
  const f = sam.friend(), ask = sam.hub.friends.ask
  sam.hub.friends.ask = (async () => ({ ok: false, why: 'other', n: Number.MAX_SAFE_INTEGER })) as typeof ask
  try {
    await sam.say('meanwhile')
    await new Promise((done) => setTimeout(done, 1500))
    await sam.say('and one more')
    await new Promise((done) => setTimeout(done, 1500))
    expect(f.acked).toBeLessThan(4e15)
  } finally { sam.hub.friends.ask = ask }
  // As the hub does when it starts.
  await Promise.all([sam, robin].map((s) => s.hub.friends.stop()))
  await sam.hub.friends.load()
  await Promise.all([sam, robin].map((s) => s.hub.friends.start()))
  await reads(robin, 'friend: and one more')
  expect((await robin.chat()).filter((l) => l === 'friend: meanwhile')).toHaveLength(1)
})

test('a large file is on its way until all of it is there, also after a restart here', { timeout: 90_000 }, async () => {
  const f = () => sam.friend(), up = await put(sam, 'slow.bin', crypto.randomBytes(2_000_000)), ask = robin.hub.friends.ask.bind(robin.hub.friends)
  const waiting = async () => (await sam.device.json('/client/friends')).friends[0].waiting as string[]
  robin.hub.friends.ask = async (who, q) => { if (q['op'] === 'file') throw new Error('away'); return ask(who, q) }
  // As if it took minutes.
  const box = robin.hub.friends.box as unknown as { act: (f: unknown, i: { at?: number }) => Promise<void> }, act = box.act.bind(box), sent = Date.now() - 300_000
  box.act = (who, i) => act(who, i.at ? { ...i, at: i.at - 300_000 } : i)
  let id = ''
  try {
    id = (await sam.device.json(`/client/channels/${f().channel}/messages`, { method: 'POST', json: { content: 'a slow one', attachmentIds: [up.id] } })).id
    await waitFor(() => f().acked === f().last && f().still.length)
    expect(await waiting()).toEqual([id])
    await sam.off()
    await sam.again()
    expect(await waiting()).toEqual([id])
  } finally { robin.hub.friends.ask = ask }
  await reads(robin, 'friend: a slow one')
  await waitFor(async () => !(await waiting()).length, { timeout: 15_000 })
  box.act = act
  // Sent at once, and there only later: that is said over there as well.
  expect(await robin.hub.twin.prisma.message.findFirstOrThrow({ where: { content: 'a slow one' } }).then((m) => Date.parse(JSON.parse(m.extra!).written))).toBeLessThan(sent + 5_000)
})

test('one whose computer was off when the other disconnected hears it when it is back; what never went over says so', { timeout: 90_000 }, async () => {
  const kim = await side('Kim', relay.url, folders.dir), ada = await side('Ada', relay.url, folders.dir)
  const friends = async (s: Side) => (await s.device.json('/client/friends')).friends[0]
  try {
    const { link } = await kim.device.json('/client/friends/link', { method: 'POST', json: {} })
    await ada.device.json('/client/friends', { method: 'POST', json: { link } })
    await kim.say('one that arrives')
    await reads(ada, 'friend: one that arrives')
    await waitFor(() => kim.friend().acked === kim.friend().last)
    await ada.off()
    const id = await kim.say('one that does not')
    await waitFor(async () => (await friends(kim)).waiting.length)
    await kim.device.json(`/client/friends/${kim.friend().id}`, { method: 'DELETE' })
    expect(await friends(kim)).toMatchObject({ state: 'off', waiting: [], never: [id] })
    // Also when his own was off in between.
    await kim.off()
    await kim.again()
    await ada.again()
    await waitFor(() => ada.friend().state === 'left', { timeout: 30_000 })
    expect(await ada.chat()).toEqual(['friend: one that arrives'])
    await waitFor(() => kim.friend().untold < Date.now() + 86_400_000)
    // Nobody has to be told any more: no program, and nothing at the relay.
    await kim.hub.friends.save(kim.friend(), { untold: 1 })
    await (kim.hub.friends as unknown as { rest: () => Promise<void> }).rest()
    expect((kim.hub.friends as unknown as { way: unknown }).way).toBeNull()
    expect((await friends(kim)).never).toEqual([id])
  } finally { await Promise.all([kim.t.cleanup(), ada.t.cleanup()]) }
})

test('a link lives through a restart, and not through a backup that is put back', { timeout: 90_000 }, async () => {
  const kim = await side('Kim', relay.url, folders.dir), ada = await side('Ada', relay.url, folders.dir)
  try {
    const { link: first } = await kim.device.json('/client/friends/link', { method: 'POST', json: {} }), left = async () => (await kim.hub.store.db.execute('SELECT 1 FROM friend_links')).rows.length
    await kim.off()
    await kim.again()
    expect(await left()).toBe(1)
    await kim.off()
    // What a backup does not have.
    fs.rmSync(`${kim.t.paths.root}/road-lock`, { recursive: true })
    await kim.again()
    expect(await left()).toBe(0)
    expect((await ada.device.fetch('/client/friends', { method: 'POST', json: { link: first } })).status).not.toBe(200)
    // Ended while the other one is off: at once here, and there when that hub next asks.
    const { link } = await kim.device.json('/client/friends/link', { method: 'POST', json: {} })
    await ada.device.json('/client/friends', { method: 'POST', json: { link } })
    await kim.off()
    const began = Date.now()
    expect(await ada.device.json(`/client/friends/${ada.friend().id}`, { method: 'DELETE' })).toMatchObject({ state: 'off' })
    expect(Date.now() - began).toBeLessThan(4_000)
  } finally { await Promise.all([kim.t.cleanup(), ada.t.cleanup()]) }
})

test('who made the link is told as somebody comes in with it', async () => {
  const max = await side('Max', relay.url, folders.dir), told: Array<{ title: string; body: string; url: string }> = [], n = sam.hub.notifications, was = n.pushAll.bind(n)
  n.pushAll = async (payload, only) => { told.push(payload); return was(payload, only) }
  const before = new Set(sam.hub.friends.all().map((f) => f.id))
  try {
    const { link } = await sam.device.json('/client/friends/link', { method: 'POST', json: {} })
    const { user_id: here } = await max.device.json('/client/friends', { method: 'POST', json: { link } }), friend = await waitFor(() => sam.hub.friends.all().find((f) => f.name === 'Max' && !before.has(f.id)))
    await waitFor(() => told.length > 0)
    expect(told).toMatchObject([{ title: 'Max', body: 'You are connected now', url: `/?channel=${friend.channel}` }])
    await sam.device.fetch(`/client/friends/${friend.id}`, { method: 'DELETE' })
    await waitFor(() => max.hub.friends.byId(here)?.state === 'left')
  } finally { n.pushAll = was; await max.t.cleanup() }
}, 60_000)
