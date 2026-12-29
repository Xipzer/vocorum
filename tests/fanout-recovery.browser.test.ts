import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { P } from '../src/access.ts'
import { ready, startFold, type Fold, watchSockets, signedContext } from './fold-kit.ts'
import { pairedDevice, TestDevice } from './helpers.ts'

let f: Fold, owner: TestDevice, peer: TestDevice, user: string
const login = 'reader@example.test'
const create = async (name: string) => (await owner.json(`/client/guilds/${f.hub.options.config.guildId}/channels`, { method: 'POST', json: { name } })).id as string
const post = (id: string, content: string) => owner.json<{ id: string }>(`/client/channels/${id}/messages`, { method: 'POST', json: { content } })
const change = (id: string, reset = false) => owner.json(`/client/channels/${id}/permissions/${user}`, reset
  ? { method: 'DELETE' } : { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  owner = await pairedDevice(f.hub)
  const invite = await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  user = invite.user.id
  await f.hub.store.setProfile(user, { tailscaleLogin: login })
  await f.hub.refreshLogins()
  peer = new TestDevice(f.hub, { 'tailscale-user-login': login })
  await peer.pair(invite.code)
})
afterAll(async () => { if (f) await f.stop() })

async function open(channel: string, name: string) {
  const ctx = await f.browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': login } })
  await signedContext(ctx, peer.cookie!, peer.origin, login)
  const p = await ctx.newPage()
  p.setDefaultTimeout(5000)
  const frames: { t: string; d: { id?: string; message?: { id: string } } }[] = []
  const reads: string[] = []
  watchSockets(p, { received: payload => frames.push(JSON.parse(payload)) })
  p.on('response', response => { if (response.ok()) reads.push(new URL(response.url()).pathname) })
  await f.go(p, `#/c/${channel}`)
  await p.locator('.messages .message', { hasText: name }).waitFor()
  await expect.poll(() => frames.some(frame => frame.t === 'HELLO')).toBe(true)
  await p.locator('.inbox-button').first().click()
  const panel = p.locator('.inbox-panel')
  await panel.getByRole('tab', { name: 'Bookmarks' }).click()
  await panel.getByText('No bookmarks').or(panel.locator('.reminder-row').first()).waitFor()
  return { p, panel, reads, frames }
}

test.skipIf(!ready)('no history reads for unchanged open chats or changed closed chats', async () => {
  const shown = await create('reading'), other = await create('closed')
  await post(shown, 'Stable row')
  const w = await open(shown, 'Stable row')
  try {
    w.reads.length = 0
    await post(other, 'Only in the other channel')
    await change(other)
    await change(other, true)
    await expect.poll(() => w.reads.includes('/client/bookmarks')).toBe(true)
    await w.p.waitForTimeout(400)
    expect(w.reads.filter(path => path.endsWith('/messages'))).toEqual([])
    expect(await w.p.locator('.messages .message', { hasText: 'Stable row' }).count()).toBe(1)
  } finally { await w.p.context().close() }
}, 30000)

for (const mode of ['unrelated', 'newer', 'regrant', 'revoke']) test.skipIf(!ready)(`suppressed arrivals recover through authorised reads: ${mode}`, async () => {
  const source = await create(`source-${mode}`), other = await create(`other-${mode}`)
  const seed = `Saved ${mode}`
  const saved = await post(source, seed)
  const windows = [await open(source, seed), await open(source, seed)]
  const events = f.hub.events as unknown as {
    visible: (reader: string, event: string, data: { channel_id: string }, guild?: string) => Promise<boolean>
    allowed: (reader: string, audience: { userId?: string; channelId?: string }) => Promise<boolean>
  }
  const visible = events.visible.bind(events), allowed = events.allowed.bind(events)
  const held = Promise.withResolvers<void>(), live = Promise.withResolvers<void>(), card = Promise.withResolvers<void>()
  const holdLive = vi.spyOn(events, 'visible').mockImplementation(async (reader, event, data, guild) => {
    const yes = await visible(reader, event, data, guild)
    if (reader === user && event === 'MESSAGE_CREATE' && data.channel_id === source) { live.resolve(); await held.promise }
    return yes
  })
  const holdCard = vi.spyOn(events, 'allowed').mockImplementation(async (reader, audience) => {
    const yes = await allowed(reader, audience)
    if (reader === user && audience.userId === user && audience.channelId === source) { card.resolve(); await held.promise }
    return yes
  })
  try {
    for (const w of windows) w.reads.length = 0
    const note = await post(source, `Arrival ${mode}`)
    await live.promise
    await peer.json(`/client/bookmarks/${source}/${saved.id}`, { method: 'PUT' })
    await card.promise
    await change(mode === 'unrelated' || mode === 'newer' ? other : source)
    await change(mode === 'regrant' ? source : other, mode !== 'revoke')
    held.resolve()
    await f.hub.events.flush()
    // A current frame can reach the chat before its debounced access read.
    // That newer tail does not establish that the preceding gap is filled.
    const tail = mode === 'newer' ? await post(source, 'Current tail') : null
    for (const w of windows) await expect.poll(() => w.reads.includes('/client/bookmarks')).toBe(true)
    if (mode === 'revoke') {
      for (const w of windows) {
        expect(await w.p.locator(`#m-${note.id}`).count()).toBe(0)
        expect(await w.panel.locator('.reminder-row', { hasText: seed }).count()).toBe(0)
        // Another unread chat may be read ahead meanwhile; the one taken away is not.
        expect(w.reads).not.toContain(`/client/channels/${source}/messages`)
      }
      expect((await peer.fetch(`/client/channels/${source}/messages`)).status).toBe(404)
      await change(source, true)
    }
    for (const w of windows) {
      const arrivals = w.p.locator(`#m-${note.id}`)
      const cards = w.panel.locator('.reminder-row', { hasText: seed })
      await expect.poll(() => cards.count(), { timeout: 3000 }).toBe(1)
      await expect.poll(() => arrivals.count(), { timeout: 3000 }).toBe(1)
      // Beside it the page reads ahead the unread chats next to this one, whatever happens here.
      const pages = w.reads.filter(path => path === `/client/channels/${source}/messages`)
      console.log({ mode, arrivals: await arrivals.count(), cards: await cards.count(), pages: pages.length })
      expect(await cards.count()).toBe(1)
      if (tail) expect(await w.p.locator(`#m-${tail.id}`).count()).toBe(1)
      expect(w.frames.filter(x => x.t === 'MESSAGE_CREATE' && x.d.id === note.id || x.t === 'SAVED_MESSAGE_CREATE' && x.d.message?.id === saved.id)).toEqual([])
      // Given back, the chat he stands in is read at once, and once more with the rights the hub's lists then bring.
      expect(pages.length).toBeLessThanOrEqual(mode === 'revoke' ? 2 : 1)
    }
  } finally {
    held.resolve(); holdLive.mockRestore(); holdCard.mockRestore()
    for (const w of windows) await w.p.context().close()
  }
}, 30000)
