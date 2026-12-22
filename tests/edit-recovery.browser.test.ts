// A second synthetic client changes the row while Save is in flight. The
// socket events, reads and PATCH responses all terminate in this fixture.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type BrowserContext, type WebSocketRoute } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'

const dist = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(dist, 'index.html')))
const origin = 'http://127.0.0.1:9876'
const guild = { id: '320001', name: 'Example' }, device = { id: 'local', name: 'Fixture' }
const author = { id: '320002', username: 'Writer', bot: false }
const channel = { id: '320010', guild_id: guild.id, name: 'notes', type: 0, position: 0 }
const id = '320020', latest = '2026-11-02T10:05:00.000+00:00'
const correction = 'Author correction\nSecond line', independent = 'Independent draft typed later'
let browser: Awaited<ReturnType<typeof chromium.launch>>
beforeAll(async () => { if (ready) browser = await chromium.launch({ executablePath }) })
afterAll(async () => { await browser?.close() })

const older = '2026-11-02T10:02:00.000+00:00', accepted = '2026-11-02T10:06:00.000+00:00'
const original = { id, author, channel_id: channel.id, type: 0, content: 'Starting version', timestamp: '2026-11-02T10:00:00.000+00:00', edited_timestamp: null as string | null, attachments: [], embeds: [], mentions: [] }
const acceptedRow = { ...original, content: correction, edited_timestamp: accepted }
const endpoint = `/client/channels/${channel.id}/messages/${id}`

// The pages share the author's durable proposal but not their editing fields.
// Each window receives its own original, version changes and PATCH result.
async function windowFor(ctx: BrowserContext, theme: string, initial: typeof original, answer?: () => Promise<typeof original>) {
  const p = await ctx.newPage()
  p.setDefaultTimeout(3500)
  let row: typeof original | null = initial, seq = 0, socket: WebSocketRoute
  const requests: unknown[] = []
  await p.addInitScript(t => localStorage.setItem('theme', t), theme)
  await p.routeWebSocket('**/*', ws => { socket = ws; ws.send(JSON.stringify({ t: 'HELLO', s: ++seq, d: {} })) })
  await p.route('**/*', async r => {
    const req = r.request(), url = new URL(req.url()), key = url.pathname
    if (url.origin !== origin) return r.abort()
    if (!key.startsWith('/client/')) {
      const asset = path.resolve(dist, key === '/' ? 'index.html' : key.slice(1))
      return asset.startsWith(dist + path.sep) && fs.existsSync(asset) ? r.fulfill({ path: asset }) : r.fulfill({ status: 404 })
    }
    if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
    if (key === '/client/me') return r.fulfill({ json: { user: author, device } })
    if (key === '/client/state') return r.fulfill({ json: {
      me: author, device, guild, guilds: [guild], bot: { id: '320004' }, users: [author], channels: [{ ...channel, permissions: '68608' }],
      threads: [], read: {}, features: [], favourites: [], machines: [], commands: [], roles: [], members: [],
    } })
    if (req.method() === 'PATCH' && key === endpoint) {
      requests.push(req.postDataJSON())
      return answer ? r.fulfill({ json: await answer() }) : r.fulfill({ status: 403, json: { message: 'Fixture refused' } })
    }
    if (req.method() !== 'GET' && !['/client/read', '/client/telemetry'].includes(key)) requests.push(`${req.method()} ${key}`)
    return r.fulfill({ json: { messages: row && key.endsWith('/messages') ? [row] : [], hasMore: !row, sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [] } })
  })
  await p.goto(`${origin}/#/c/${channel.id}`)
  const composer = p.locator('.composer textarea').first(), target = p.locator(`#m-${id}`)
  const edit = target.locator('.edit-box textarea'), review = p.getByRole('button', { name: 'Review edit' })
  await target.waitFor()
  const raw = () => p.evaluate(({ channel, id }) => localStorage.getItem(`outbox:edit:${localStorage.getItem('input:active')}:${channel}:${id}`), { channel: channel.id, id })
  const frames = () => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const shot = async (stage: string) => {
    await frames()
    const dir = process.env['HUB_SCREENSHOTS']
    if (dir) await p.screenshot({ path: path.join(dir, `${theme}-${stage}.png`) })
  }
  const update = async (next: typeof original) => {
    row = next
    socket.send(JSON.stringify({ t: 'MESSAGE_UPDATE', s: ++seq, d: next }))
    await frames()
  }
  const save = async () => {
    const request = p.waitForRequest(r => r.method() === 'PATCH')
    await edit.press('Enter')
    await request
  }
  const start = async () => {
    await composer.press('ArrowUp')
    await edit.fill(correction)
    await composer.fill(independent)
    await save()
  }
  const reload = async (value: typeof original | null) => {
    row = value
    await p.reload()
    await composer.waitFor()
    if (value) await target.waitFor()
    await frames()
  }
  return { p, review, composer, edit, raw, frames, shot, update, save, start, reload, requests }
}

for (const theme of ['vocorum', 'dark']) {
  for (const action of ['acknowledge', 'discard'] as const) test.skipIf(!ready)(`same words, newer reviewed revision survive older ${action} ${theme}`, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', serviceWorkers: 'block' })
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    try {
      const a = await windowFor(ctx, theme, original, action === 'acknowledge' ? async () => { await gate; return { ...acceptedRow, edited_timestamp: older } } : undefined)
      await a.start()
      if (action === 'discard') {
        await a.p.getByText('Fixture refused', { exact: true }).waitFor()
        await a.reload(null)
        await a.review.click()
        const kept = a.p.getByRole('textbox', { name: 'Saved correction' })
        expect(await kept.inputValue()).toBe(correction)
        // It stands where a message's words do, drawn as the box he edits in, all of it in view.
        const [box, foot] = [(await kept.boundingBox())!, (await a.p.locator('.chat-foot').boundingBox())!]
        expect([await kept.evaluate((el) => getComputedStyle(el).borderTopWidth), box.width > 200, box.y + box.height <= foot.y, await kept.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)]).toEqual(['0px', true, true, true])
        if (process.env['HUB_SCREENSHOTS']) await a.p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/kept-edit.png` })
        expect(await a.p.getByText('Original message was deleted', { exact: true }).count()).toBe(0)
      }
      const newer = { ...original, content: 'Intervening revision', edited_timestamp: latest }
      const b = await windowFor(ctx, theme, newer)
      await b.review.click()
      expect(await b.edit.inputValue()).toBe(correction)
      await b.p.getByRole('button', { name: 'Keep my correction' }).click()
      await b.save()
      await b.p.getByText('Fixture refused', { exact: true }).waitFor()
      const staged = await b.raw()
      expect(staged).toContain(latest)
      if (action === 'discard') {
        await a.p.getByRole('button', { name: 'Discard edit' }).click()
        // Said on the edit itself, in full, and clear of the message box.
        const note = a.p.locator('.missing-edit [role="alert"]', { hasText: 'Not discarded: it changed in another window' })
        await note.waitFor()
        const [at, foot] = [(await note.boundingBox())!, (await a.p.locator('.chat-foot').boundingBox())!]
        expect([at.y + at.height <= foot.y, await note.locator('.error-note-text').evaluate((el) => el.scrollWidth <= el.clientWidth), await a.p.locator('.snackbar').count()]).toEqual([true, true, 0])
      } else {
        const arrived = a.p.waitForResponse(r => r.request().method() === 'PATCH')
        release()
        await (await arrived).finished()
      }
      await a.shot(action)
      expect.soft(await a.raw()).toBe(staged)
      // No per-tab typing in this window can mask a lost durable correction.
      const fresh = await windowFor(ctx, theme, newer)
      await fresh.shot(`${action}-fresh`)
      expect(await fresh.review.count()).toBe(1)
      await fresh.review.click()
      expect(await fresh.edit.inputValue()).toBe(correction)
      expect(await fresh.p.getByRole('button', { name: 'Keep my correction' }).count()).toBe(0)
      expect(await fresh.composer.inputValue()).toBe(independent)
      expect(a.requests).toEqual([{ content: correction, edited_timestamp: null }])
      expect(b.requests).toEqual([{ content: correction, edited_timestamp: latest }])
      expect(fresh.requests).toEqual([])
      if (action === 'discard') {
        // He has the newer one before him now: discarding again takes that away.
        await a.p.getByRole('button', { name: 'Discard edit' }).click()
        await a.review.waitFor({ state: 'detached' })
        await expect.poll(() => a.raw()).toBeNull()
      }
    } finally { release(); await ctx.close() }
  }, 20_000)

  test.skipIf(!ready)(`duplicate reviews ignore a stale echo and retire together on acceptance ${theme}`, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', serviceWorkers: 'block' })
    try {
      const base = { ...original, edited_timestamp: latest }
      const a = await windowFor(ctx, theme, base)
      await a.start()
      await a.p.getByText('Fixture refused', { exact: true }).waitFor()
      const staged = await a.raw()
      await a.reload(base)
      const b = await windowFor(ctx, theme, base)
      await a.review.waitFor(); await b.review.waitFor()
      await b.update({ ...acceptedRow, edited_timestamp: older })
      await b.shot('stale')
      expect.soft(await b.raw()).toBe(staged)
      expect.soft(await b.review.count()).toBe(1)
      await a.update(acceptedRow)
      await b.update(acceptedRow)
      await a.shot('accepted-a')
      await b.shot('accepted-b')
      expect.soft(await a.review.count()).toBe(0)
      expect.soft(await b.review.count()).toBe(0)
      expect(await a.raw()).toBeNull()
      await a.reload(acceptedRow)
      expect(await a.review.count()).toBe(0)
      expect(await a.composer.inputValue()).toBe(independent)
      expect(a.requests).toEqual([{ content: correction, edited_timestamp: latest }])
      expect(b.requests).toEqual([])
    } finally { await ctx.close() }
  }, 20_000)

  test.skipIf(!ready)(`cancelling older tab typing leaves the newer same-word recovery available ${theme}`, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', serviceWorkers: 'block' })
    try {
      const a = await windowFor(ctx, theme, original)
      await a.composer.press('ArrowUp')
      await a.edit.fill(correction)
      const newer = { ...original, content: 'Another original', edited_timestamp: latest }
      const b = await windowFor(ctx, theme, newer)
      await b.start()
      await b.p.getByText('Fixture refused', { exact: true }).waitFor()
      const staged = await b.raw()
      expect(staged).toContain(latest)
      await a.reload(newer)
      await a.review.click()
      await a.p.getByRole('button', { name: 'Keep my correction' }).waitFor()
      await a.edit.press('Escape')
      await a.edit.waitFor({ state: 'detached' })
      await a.shot('cancel-typing')
      expect.soft(await a.raw()).toBe(staged)
      expect(await a.review.count()).toBe(1)
      await a.review.click()
      expect(await a.edit.inputValue()).toBe(correction)
      expect(await a.p.getByRole('button', { name: 'Keep my correction' }).count()).toBe(0)
      expect(a.requests).toEqual([])
      expect(b.requests).toEqual([{ content: correction, edited_timestamp: latest }])
    } finally { await ctx.close() }
  }, 20_000)

  test.skipIf(!ready)(`a successful HTTP response for another row cannot retire this correction ${theme}`, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', serviceWorkers: 'block' })
    try {
      const a = await windowFor(ctx, theme, original, async () => ({ ...acceptedRow, id: '320099' }))
      await a.start()
      await a.frames()
      await a.reload(original)
      await a.shot('wrong-receipt')
      expect(await a.review.count()).toBe(1)
      await a.update(acceptedRow)
      await expect.poll(a.raw).toBeNull()
      expect(await a.composer.inputValue()).toBe(independent)
      expect(a.requests).toEqual([{ content: correction, edited_timestamp: null }])
    } finally { await ctx.close() }
  }, 20_000)
}

for (const theme of ['vocorum', 'dark']) for (const change of ['delete', 'revoke', 'newer', 'regrant', 'lost'] as const) {
  test.skipIf(!ready)(`held edit stays separate on ${change} ${theme}`, async () => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', serviceWorkers: 'block' })
    p.setDefaultTimeout(3500)
    let socket: WebSocketRoute, seq = 1, me = author, write = true, present = true
    let message = { id, author, channel_id: channel.id, type: 0, content: 'Original message', timestamp: '2026-11-02T10:00:00.000+00:00', edited_timestamp: null as string | null, attachments: [], embeds: [], mentions: [] }
    const endpoint = `/client/channels/${channel.id}/messages/${id}`
    const patches: { content: string; edited_timestamp?: string | null }[] = [], other: string[] = []
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const event = (t: string, d: object) => socket.send(JSON.stringify({ t, d, s: ++seq }))
    const shot = async (stage: string) => {
      const dir = process.env['HUB_SCREENSHOTS']
      if (dir) await p.screenshot({ path: path.join(dir, `${theme}-${change}-${stage}.png`) })
    }
    try {
      await p.addInitScript(t => localStorage.setItem('theme', t), theme)
      await p.routeWebSocket('**/*', ws => { socket = ws; event('HELLO', {}) })
      await p.route('**/*', async r => {
        const req = r.request(), url = new URL(req.url()), key = url.pathname
        if (url.origin !== origin) return r.abort()
        if (!key.startsWith('/client/')) {
          const asset = path.resolve(dist, key === '/' ? 'index.html' : key.slice(1))
          return asset.startsWith(dist + path.sep) && fs.existsSync(asset) ? r.fulfill({ path: asset }) : r.fulfill({ status: 404 })
        }
        if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
        if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
        if (key === '/client/state') return r.fulfill({ json: {
          me, device, guild, guilds: [guild], bot: { id: '320004' }, users: [me], channels: [{ ...channel, permissions: String(1024 + 65536 + (write ? 2048 : 0)) }],
          threads: [], read: {}, features: [], favourites: [], machines: [], commands: [], roles: [], members: [],
        } })
        if (key === endpoint && req.method() === 'PATCH') {
          const body = req.postDataJSON()
          patches.push(body)
          if (patches.length === 1) await held
          if (!present) return r.fulfill({ status: 404, json: { message: 'Unknown message' } })
          if (!write) return r.fulfill({ status: 403, json: { message: 'Write permission withdrawn' } })
          if (change === 'lost') return r.abort()
          if (body.edited_timestamp !== message.edited_timestamp) return r.fulfill({ status: 409, json: { message: 'Review the newer message' } })
          message = { ...message, content: body.content, edited_timestamp: '2026-11-02T10:06:00.000+00:00' }
          event('MESSAGE_UPDATE', message)
          return r.fulfill({ json: message })
        }
        if (req.method() !== 'GET' && !['/client/read', '/client/telemetry'].includes(key)) other.push(`${req.method()} ${key}`)
        return r.fulfill({ json: { messages: present && key.endsWith('/messages') ? [message] : [], hasMore: false, sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [] } })
      })
      await p.goto(`${origin}/#/c/${channel.id}`)
      const composer = p.locator('.composer textarea').first(), row = p.locator(`#m-${id}`), edit = row.locator('.edit-box textarea')
      const review = row.getByRole('button', { name: 'Review edit' })
      const access = async (allowed: boolean) => {
        write = allowed
        const loaded = p.waitForResponse('**/client/state')
        event('ACCESS_CHANGED', { guild_id: guild.id })
        await (await loaded).finished()
        await composer.waitFor({ state: allowed ? 'visible' : 'detached' })
      }
      await row.waitFor()
      await composer.press('ArrowUp')
      await edit.fill(correction)
      await edit.press('Enter')
      await expect.poll(() => patches.length).toBe(1)
      await composer.fill(independent)
      if (change === 'delete') {
        present = false
        event('MESSAGE_DELETE', { channel_id: channel.id, id })
        await row.waitFor({ state: 'detached' })
      } else if (change === 'revoke' || change === 'regrant') await access(false)
      else {
        message = { ...message, content: change === 'lost' ? correction : 'Newer version from another window', edited_timestamp: latest }
        event('MESSAGE_UPDATE', message)
      }
      const answered = change === 'lost' ? p.waitForEvent('requestfailed', r => r.method() === 'PATCH') : p.waitForResponse(r => r.request().method() === 'PATCH')
      release()
      await answered
      await shot('answered')
      if (change === 'revoke' || change === 'regrant') {
        await row.waitFor()
        if (await edit.count()) {
          await expect.poll(() => edit.getAttribute('readonly')).toBeNull()
          await edit.press('Enter')
        }
        if (change === 'regrant') message = { ...message, content: 'Newer version from another window', edited_timestamp: latest }
        await access(true)
      }
      await p.reload()
      await composer.waitFor()
      expect(await composer.inputValue()).toBe(independent)
      await shot('returned')
      expect.soft(patches).toHaveLength(1)
      expect(other).toEqual([])
      if (change === 'delete') {
        const recovered = p.getByRole('textbox', { name: 'Saved correction' })
        // The reconnect's access check withholds the recovery row while it reads again (tens of
        // milliseconds on a slow machine), then it returns: wait for it rather than look once.
        await expect.poll(() => p.getByText('Original message was deleted', { exact: true }).isVisible()).toBe(true)
        await p.getByRole('button', { name: 'Review edit' }).click()
        expect(await recovered.inputValue()).toBe(correction)
        expect(await recovered.isEditable()).toBe(false)
        await recovered.press('Enter')
        await shot('review')
        expect(await composer.inputValue()).toBe(independent)
        expect(patches).toHaveLength(1)
        me = { ...author, id: '320090', username: 'Other' }
        await p.reload()
        await composer.waitFor()
        expect(await recovered.count()).toBe(0)
        expect(await p.getByRole('button', { name: 'Review edit' }).count()).toBe(0)
      } else if (change === 'lost') {
        await row.waitFor()
        await expect.poll(() => review.count()).toBe(0)
        expect(await row.innerText()).toContain('Author correction')
        expect(patches).toHaveLength(1)
      } else {
        await review.click()
        expect(await edit.inputValue()).toBe(correction)
        expect(await p.getByText('Original message was deleted', { exact: true }).count()).toBe(0)
        await shot('review')
        const changed = change === 'newer' || change === 'regrant'
        if (changed) {
          const compare = row.getByRole('button', { name: 'Keep my correction' })
          await edit.press('Enter')
          expect.soft(patches.length).toBe(1)
          expect(await row.innerText()).toContain('Newer version from another window')
          await compare.click()
        }
        await edit.press('Enter')
        await expect.poll(() => patches.length).toBe(2)
        expect(patches[1]).toMatchObject({ content: correction, edited_timestamp: changed ? latest : null })
        await edit.waitFor({ state: 'detached' })
        expect(await composer.inputValue()).toBe(independent)
        expect(patches).toHaveLength(2)
      }
      expect(other).toEqual([])
    } finally { release(); await p.context().close() }
  }, 20_000)
}
