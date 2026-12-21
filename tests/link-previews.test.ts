// Link previews made by the hub (src/link-previews.ts): the addresses a fetch may never reach, how
// a page is read, and a message with a link getting its card, with the image kept by the hub.
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { publicAddress, readPage, safeFetch } from '../src/link-previews.ts'
import WebSocket from 'ws'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

test('only public addresses: loopback, private, link-local, tailnet, unique local and mapped forms are refused', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '2a00:1450:4009:81f::200e']) expect(publicAddress(ip), ip).toBe(true)
  for (const ip of [
    '127.0.0.1', '127.8.9.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '100.127.255.254', '0.0.0.0',
    '::', '::1', 'fe80::1', 'fd7a:115c:a1e0::1', 'fc00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '::127.0.0.1', '64:ff9b::a00:1', '2002:7f00:1::1', 'ff02::1', 'nonsense',
  ]) expect(publicAddress(ip), ip).toBe(false)
  // The hub's own public address too.
  expect(publicAddress('8.8.8.8', new Set(['8.8.8.8']))).toBe(false)
})

test('a fetch to this machine is refused, by address or by a name that points here', async () => {
  const signal = AbortSignal.timeout(5000)
  await expect(safeFetch('http://127.0.0.1/', 'text/html', 1000, signal)).rejects.toThrow(/public address/)
  await expect(safeFetch('http://localhost/', 'text/html', 1000, signal)).rejects.toThrow(/public address/)
  await expect(safeFetch('http://[::1]/', 'text/html', 1000, signal)).rejects.toThrow(/public address/)
  await expect(safeFetch('http://8.8.8.8:8080/', 'text/html', 1000, signal)).rejects.toThrow(/port/)
  await expect(safeFetch('file:///etc/passwd', 'text/html', 1000, signal)).rejects.toThrow(/not http/)
  await expect(safeFetch('http://user:pass@8.8.8.8/', 'text/html', 1000, signal)).rejects.toThrow(/credentials/)
})

test('a page is read from its og, twitter and title tags, as plain text', () => {
  const html = `<html><head><title>Fallback &amp; title</title>
    <meta property="og:title" content="The &quot;real&quot; title">
    <meta content='A <b>bold</b> description &#8212; with entities' name='description'>
    <meta property="og:site_name" content="Example News">
    <meta property="og:type" content="article">
    <meta property="og:image" content="/img/card.png">
  </head><body>…</body></html>`
  expect(readPage(html, new URL('https://example.com/post/1'))).toEqual({ title: 'The "real" title', description: 'A bold description — with entities', site: 'Example News', image: 'https://example.com/img/card.png', kind: 'article' })
  const bare = readPage('<title>Only a title</title>', new URL('https://example.org/'))
  expect(bare).toMatchObject({ title: 'Only a title', kind: 'link' })
  expect(readPage(`<meta property="og:description" content="${'x'.repeat(500)}">`, new URL('https://a.example/')).description).toHaveLength(350)
})

describe('on a hub', () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex')
  let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, member: TestDevice, channel: string
  const asked: string[] = []
  const send = (content: string, device = owner) => device.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content } })
  const stored = (id: string) => t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id } }).then((m) => JSON.parse(m.embeds) as Array<Record<string, any>>)

  beforeAll(async () => {
    vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
    t = await startTestHub({ extensions: [] })
    owner = await pairedDevice(t.hub)
    const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
    await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'reader@example.test' })
    await t.hub.reload()
    member = new TestDevice(t.hub, { 'tailscale-user-login': 'reader@example.test' })
    await member.pair(invite.code)
    channel = (await t.hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: t.config.guildId, type: 0 } })).id
    // The web, as the hub sees it in tests: a page with a card image, and an image link.
    t.hub.linkPreviews.fetcher = async (url, accept) => {
      asked.push(url)
      if (url === 'https://news.example/story') return { url: new URL(url), type: 'text/html; charset=utf-8', body: Buffer.from('<title>A story</title><meta property="og:description" content="What happened"><meta property="og:image" content="https://cdn.example/card.png">') }
      if (url.endsWith('.png') && accept.includes('image')) return { url: new URL(url), type: 'image/png', body: PNG }
      throw new Error('offline')
    }
  })
  afterAll(async () => {
    try {
      if (t) await t.cleanup()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  test('the hub says previews are on, and only its owner turns them off', async () => {
    const state = await owner.json('/client/state')
    expect(state.features).toContain('link-previews')
    expect(state.link_previews).toBe(true)
    expect((await member.fetch('/client/link-previews', { method: 'PUT', json: { on: false } })).status).toBe(403)
  })

  test('a message with a link gets a card for it, with the image the hub keeps', async () => {
    // Readers hear it live: the update goes out for a person's own message (a member of the server).
    const frames: Array<{ t: string; d: Record<string, any> }> = []
    const socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
    socket.on('message', (raw) => frames.push(JSON.parse(String(raw))))
    await new Promise((resolve) => socket.once('open', resolve))
    const sent = await send('look at this https://news.example/story, wild')
    const [embed] = await waitFor(async () => ((await stored(sent.id)).length ? stored(sent.id) : null))
    expect(embed).toMatchObject({ type: 'link', url: 'https://news.example/story', title: 'A story', description: 'What happened', provider: { name: 'news.example' } })
    expect(embed!.thumbnail.url).toMatch(/\/attachments\/\d+\/preview\.png\?ex=/)
    expect(embed!.thumbnail.proxy_url).toBe(embed!.thumbnail.url)
    const update = await waitFor(() => frames.find((f) => f.t === 'MESSAGE_UPDATE' && f.d['id'] === sent.id && f.d['embeds']?.length))
    expect(update.d['embeds'][0]).toMatchObject({ title: 'A story' })
    socket.close()
    // Readers load the hub's copy, the reader too (a channel they can see), and never the site.
    const path = new URL(embed!.thumbnail.url).pathname
    expect((await member.fetch(path)).status).toBe(200)
    expect(asked).toEqual(['https://news.example/story', 'https://cdn.example/card.png'])
    // Read again within the day: the page is not fetched again.
    const again = await send('again https://news.example/story')
    await waitFor(async () => (await stored(again.id)).length > 0)
    expect(asked.filter((u) => u === 'https://news.example/story')).toHaveLength(1)
  })

  test('a message that is still being written gets the card of its final text, and its page is not asked for with each edit', async () => {
    const minted = await t.hub.store.addBot('laptop')
    await t.hub.reload()
    const bot = async (path: string, method: string, content: string) => (await fetch(`${t.hub.localUrl}/api/v10/channels/${channel}/${path}`, {
      method, headers: { authorization: `Bot ${minted.clientId}:${minted.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ content }),
    })).json() as Promise<{ id: string }>
    // The site takes a moment to give its picture: the agent writes on meanwhile.
    const before = t.hub.linkPreviews.fetcher
    t.hub.linkPreviews.fetcher = async (...args) => { await new Promise((r) => setTimeout(r, 150)); return before(...args) }
    const pictures = () => asked.filter((u) => u.endsWith('.png')).length
    const kept = async () => Number((await t.hub.store.db.execute("SELECT count(*) AS n FROM attachments WHERE uploaded_by LIKE 'preview:%'")).rows[0]!['n'])
    const [asks, files] = [pictures(), await kept()]
    const { id } = await bot('messages', 'POST', 'reading https://news.example/story')
    let text = ''
    for (let i = 1; i <= 12; i++) {
      await new Promise((r) => setTimeout(r, 60))
      await bot(`messages/${id}`, 'PATCH', (text = `reading https://news.example/story${' and on'.repeat(i)}`))
    }
    const [embed] = await waitFor(async () => ((await stored(id)).length ? stored(id) : null))
    expect(embed).toMatchObject({ title: 'A story', thumbnail: { url: expect.stringContaining('/attachments/') } })
    expect((await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id } })).content).toBe(text)
    expect(pictures() - asks).toBeLessThanOrEqual(2)
    expect(await kept() - files).toBe(1)
    t.hub.linkPreviews.fetcher = before
  })

  test('a message from Discord keeps what Discord gave it: nothing is fetched', async () => {
    const before = asked.length
    await t.hub.mirror.message(null, { id: '900000000000000201', channel_id: channel, guild_id: t.config.guildId, content: 'from Discord https://discord-only.example/', author: { id: '900000000000000202', username: 'someone' }, timestamp: new Date().toISOString(), type: 0, attachments: [], embeds: [], mentions: [] } as Parameters<typeof t.hub.mirror.message>[1])
    expect((await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: '900000000000000201' } })).content).toContain('from Discord')
    await new Promise((r) => setTimeout(r, 300))
    expect(asked.length).toBe(before)
  })

  test('a link that gives nothing leaves the message as it was; off, nothing is fetched', async () => {
    const quiet = await send('nothing here https://down.example/')
    await new Promise((r) => setTimeout(r, 300))
    expect(await stored(quiet.id)).toEqual([])
    expect(await owner.json('/client/link-previews', { method: 'PUT', json: { on: false } })).toEqual({ on: false })
    expect((await owner.json('/client/state')).link_previews).toBe(false)
    const before = asked.length
    const off = await send('off now https://other.example/page')
    await new Promise((r) => setTimeout(r, 300))
    expect(await stored(off.id)).toEqual([])
    expect(asked.length).toBe(before)
    await owner.json('/client/link-previews', { method: 'PUT', json: { on: true } })
  })
})
