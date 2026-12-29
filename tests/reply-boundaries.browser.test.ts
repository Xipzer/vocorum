import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { shownText, wholeState } from './helpers.ts'

const shots = process.env['REPLY_EDGE_SHOTS']
const deleted = 'Original message was deleted', unavailable = 'Original message unavailable'
const lookup = 'Click to see the original message', draft = 'Keep this draft\n  and its indentation'
let f: Fold, channel: string, guild: string, early: string, earlyReply: string, older: string, recent: string, near: string, far: string
let short: string, gone: string, known: string, late: string, unknown: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.website.threads.create({ name: 'Reply history' })
  channel = t.id; guild = t.guildId
  early = (await t.send('Earlier original')).id
  earlyReply = (await t.send({ content: 'Earlier reply', reply: { messageReference: early } })).id
  older = (await t.send('First reader original')).id
  for (let i = 0; i < 54; i++) await t.send(`Entry ${i}\nSecond line\nThird line`)
  recent = (await t.send('Recent original')).id
  near = (await t.send({ content: 'Reply to recent original', reply: { messageReference: recent } })).id
  far = (await t.send({ content: 'Reply to earlier original', reply: { messageReference: older } })).id
  const s = await f.demo.website.threads.create({ name: 'Late history' })
  short = s.id
  gone = (await s.send('Removed before opening')).id
  late = (await s.send('Late original')).id
  for (let i = 0; i < 16; i++) await s.send(`Note ${i}\nAnother line\nFinal line`)
  known = (await s.send({ content: 'Reply without an original', reply: { messageReference: gone } })).id
  unknown = (await s.send({ content: 'Reply with a late original', reply: { messageReference: late } })).id
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const row = (p: Page, id: string) => p.locator(`#m-${id}`)
const preview = (p: Page, id: string) => row(p, id).locator('.reply-preview')
const box = (p: Page) => p.locator('.composer textarea').first()
const settle = (p: Page) => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
// How far a row is above the foot of the list: a notice over the box is given its room there, and the list goes up with it.
const above = (p: Page, id: string) => row(p, id).evaluate(el => el.closest('.chat-history')!.getBoundingClientRect().bottom - el.getBoundingClientRect().top)
async function saved(p: Page, id: string, text = draft) {
  await box(p).fill(text); await box(p).blur(); await settle(p)
  const stamp = row(p, id).locator('.message-time')
  const title = await stamp.getAttribute('title'), y = await above(p, id)
  expect(title).toBeTruthy()
  return async (checkPosition = true) => {
    expect(await box(p).inputValue()).toBe(text)
    expect(await stamp.getAttribute('title')).toBe(title)
    if (checkPosition) await expect.poll(async () => Math.abs(await above(p, id) - y)).toBeLessThan(1)
  }
}
async function bulk(channelId: string, ids: string[]) {
  f.hub.events.send('MESSAGE_DELETE_BULK', { channel_id: channelId, ids }, { channelId })
  await f.hub.events.flush()
}
const history = (id: string) => `**/channels/${id}/messages?*`
const earlier = (url: string) => new URL(url).searchParams.has('before')
const stale = /You do not have access to that message|Could not load that message|That message is no longer here/

for (const theme of shots ? ['vocorum', 'dark'] : ['vocorum']) for (const size of shots ? ['desktop', 'phone', 'tablet'] as const : ['desktop'] as const) {
  const label = `${theme} ${size}`
  const page = () => f.page(size === 'tablet' ? { width: 1024, height: 768 } : size, { theme }, { ios: size !== 'desktop', touch: size !== 'desktop' })
  const shot = async (p: Page, name: string) => {
    await settle(p)
    if (shots) await p.screenshot({ path: path.join(shots, `${name}-${theme}-${size}.png`) })
  }

  test.skipIf(!behaviour)(`bulk deletion covers loaded and off-page targets and an unloaded reply (${label})`, async () => {
    const p = await page(), ids: string[] = []
    try {
      await p.route(history(channel), async r => {
        const data = await (await r.fetch()).json()
        data.messages = data.messages.filter((m: { id: string }) => !ids.includes(m.id))
        await r.fulfill({ json: data })
      })
      await f.go(p, `#/c/${channel}`)
      expect(await preview(p, near).innerText()).toContain('Recent original')
      expect(await shownText(preview(p, far))).toBe(lookup)
      for (const id of [early, earlyReply, older]) expect(await row(p, id).count()).toBe(0)
      const kept = await saved(p, far)
      ids.push(early, older, recent)
      await bulk(channel, ids)
      await row(p, recent).waitFor({ state: 'detached' })
      for (const step of ['live', 'reload']) {
        if (step === 'reload') { await p.reload(); await row(p, far).waitFor() }
        await shot(p, `bulk-${step}`)
        for (const id of [near, far]) {
          expect(await shownText(preview(p, id))).toBe(deleted)
          expect(await preview(p, id).getAttribute('role')).toBeNull()
        }
        await kept()
      }
      await p.evaluate(hash => { location.hash = hash }, `#/c/${channel}/${earlyReply}`)
      await p.locator(`#m-${earlyReply}.highlight`).waitFor()
      await shot(p, 'bulk-older-reply')
      expect(await shownText(preview(p, earlyReply))).toBe(deleted)
      await kept(false)
    } finally { await p.context().close() }
  })

  for (const removed of ['target', 'reply', 'other']) test.skipIf(!behaviour)(`a held 403 respects deletion of the ${removed} row (${label})`, async () => {
    const p = await page()
    let release!: () => void, requests = 0
    const held = new Promise<void>(resolve => { release = resolve })
    try {
      await p.route(history(channel), async r => {
        if (!earlier(r.request().url())) return r.continue()
        requests++
        await held
        await r.fulfill({ status: 403, json: { error: 'No history access' } })
      })
      await f.go(p, `#/c/${channel}`)
      const link = preview(p, far)
      expect(await shownText(link)).toBe(lookup)
      const kept = await saved(p, removed === 'reply' ? near : far)
      await link.click()
      await expect.poll(() => requests).toBe(1)
      if (removed === 'reply') {
        await bulk(channel, [far, early])
        await row(p, far).waitFor({ state: 'detached' })
      } else {
        await bulk(channel, [removed === 'target' ? older : recent, early])
        await expect.poll(() => shownText(preview(p, removed === 'target' ? far : near))).toBe(deleted)
      }
      const answer = p.waitForResponse(r => earlier(r.url()) && r.status() === 403)
      release(); await (await answer).finished()
      if (removed === 'other') await p.getByText('You do not have access to that message', { exact: true }).waitFor()
      await shot(p, `denied-${removed}`)
      if (removed !== 'reply') expect(await shownText(link)).toBe(removed === 'target' ? deleted : lookup)
      expect(await p.locator('.chat-history .highlight').count()).toBe(0)
      await kept(removed !== 'reply')
      expect(requests).toBe(1)
      if (removed !== 'other') expect(await p.getByText(stale).count()).toBe(0)
    } finally { release(); await p.context().close() }
  })

  test.skipIf(!behaviour)(`a new viewer reusing all ids ignores the retired socket and held page (${label})`, async () => {
    const p = await page()
    let second = false, release!: () => void, captured = false, lookups = 0
    const held = new Promise<void>(resolve => { release = resolve })
    try {
      await p.addInitScript(`window.streams = []; window.WebSocket = class extends WebSocket {
        constructor(...a) { super(...a); if (this.url.endsWith('/client/events')) window.streams.push(this) }
      }`)
      await p.route('**/client/state', async r => {
        const response = await wholeState(r)
        if (!second || !response.ok()) return r.fulfill({ response })
        const state = await response.json()
        if (!state?.me || !Array.isArray(state.users)) return r.fulfill({ response })
        const user = state.users.find((u: { id: string }) => u.id === state.me.id)
        state.me.id = '909'; state.hub_owner = false
        Object.assign(user, { id: '909', global_name: 'Second reader' })
        await r.fulfill({ json: state })
      })
      await p.route(history(channel), async r => {
        const next = second, before = earlier(r.request().url())
        const data = await (await r.fetch()).json()
        if (next) {
          data.messages = data.messages.filter((m: { id: string }) => m.id !== recent)
          for (const m of data.messages) if (m.id === older) m.content = 'Second reader original'
          if (before) lookups++
        } else if (before || new URL(r.request().url()).searchParams.has('after')) {
          captured ||= data.messages.some((m: { id: string }) => m.id === older)
          await held
        }
        await r.fulfill({ json: data })
      })
      await f.go(p, `#/c/${channel}`)
      const link = preview(p, far), other = preview(p, near)
      await link.waitFor(); await saved(p, far)
      await bulk(channel, [recent, early])
      await expect.poll(() => shownText(other)).toBe(deleted)
      await link.click()
      await expect.poll(() => captured).toBe(true)
      await shot(p, 'first-reader')
      const oldStream = await p.evaluateHandle<WebSocket>('window.streams.at(-1)')
      second = true
      f.hub.events.send('ACCESS_CHANGED', { guild_id: guild })
      await f.hub.events.flush()
      await expect.poll(() => p.evaluate(() => location.hash)).toBe('#/channels')
      await p.evaluate(id => { location.hash = `#/c/${id}` }, channel)
      await link.waitFor()
      expect(await box(p).inputValue()).toBe('')
      expect(await shownText(other)).toBe(lookup)
      expect(await shownText(link)).toBe(lookup)
      const kept = await saved(p, far, 'Second reader draft')
      expect(await oldStream.evaluate(ws => ws !== (window as any).streams.at(-1))).toBe(true)
      const frame = { t: 'MESSAGE_DELETE_BULK', d: { channel_id: channel, ids: [older, recent] } }
      await oldStream.evaluate((ws, data) => ws.dispatchEvent(new MessageEvent('message', { data })), JSON.stringify(frame))
      const answer = p.waitForResponse(r => earlier(r.url()))
      release(); await (await answer).finished()
      await shot(p, 'retired-response')
      expect(await shownText(other)).toBe(lookup)
      expect(await shownText(link)).toBe(lookup)
      expect(await row(p, older).count()).toBe(0)
      expect(await p.locator('.chat-history .highlight').count()).toBe(0)
      expect(await p.getByText(stale).count()).toBe(0)
      expect(await p.evaluate(() => location.hash)).toBe(`#/c/${channel}`)
      expect(lookups).toBe(0)
      await kept()
      await link.click()
      await p.locator(`#m-${older}.highlight`).waitFor()
      await shot(p, 'second-reader')
      expect(await link.innerText()).toContain('Second reader original')
      expect(await shownText(other)).toBe(unavailable)
      expect(await p.locator('body').innerText()).not.toContain('First reader original')
      expect(lookups).toBe(1)
      await kept(false)
    } finally { release(); await p.context().close() }
  })

  test.skipIf(!behaviour)(`a deletion in an unopened channel differs from an absent original that arrives later (${label})`, async () => {
    const p = await page()
    let original: unknown
    try {
      await p.route(history(short), async r => {
        const data = await (await r.fetch()).json()
        original = data.messages.find((m: { id: string }) => m.id === late)
        data.messages = data.messages.filter((m: { id: string }) => m.id !== gone && m.id !== late)
        await r.fulfill({ json: data })
      })
      await f.go(p, `#/c/${channel}`)
      await preview(p, far).waitFor()
      // A second dispatch on the same stream lets us wait for delivery before opening.
      await bulk(short, [gone, older])
      await bulk(channel, [recent, late])
      await expect.poll(() => shownText(preview(p, near))).toBe(deleted)
      expect(await shownText(preview(p, far))).toBe(lookup)
      await p.evaluate(id => { location.hash = `#/c/${id}` }, short)
      const link = preview(p, unknown)
      await link.waitFor()
      const kept = await saved(p, unknown)
      await shot(p, 'unopened')
      expect.soft(await shownText(preview(p, known))).toBe(deleted)
      expect(await shownText(link)).toBe(unavailable)
      expect(await link.getAttribute('role')).toBeNull()
      expect(original).toBeTruthy()
      f.hub.events.send('MESSAGE_CREATE', original, { channelId: short })
      await f.hub.events.flush()
      await expect.poll(() => link.innerText()).toContain('Late original')
      await shot(p, 'late-original')
      expect(await preview(p, known).innerText()).not.toContain('Late original')
      expect(await p.locator('.chat-history .highlight').count()).toBe(0)
      await kept()
      await link.click()
      await p.locator(`#m-${late}.highlight`).waitFor()
      await shot(p, 'late-jump')
      await kept(false)
    } finally { await p.context().close() }
  })
}
