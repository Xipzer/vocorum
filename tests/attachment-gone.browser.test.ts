// Old files that can no longer be had, on the real hub: an original lost from the hub, a refusal, a
// file never stored, and a newer file put in its place. The message stays and nothing claims a
// download that did not happen. Then /invite's gate as a real member's permissions set it.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import type { Page } from 'playwright-core'
import { P } from '../src/access.ts'
import { LOGIN, TestDevice, pairedDevice } from './helpers.ts'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

const frames = (p: Page) => p.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
const storedFile = (href: string) => {
  const [, , id, name] = new URL(href, 'http://x').pathname.split('/')
  return path.join((f.hub.attachments as unknown as { dir: string }).dir, id!, decodeURIComponent(name!))
}
// The share sheet of the iPhone app, recorded: what would have been handed to the system.
const recordShares = (p: Page) => p.evaluateHandle(() => {
  const log = { shares: [] as string[], hold: null as null | (() => void), held: 0 }
  const fetch = window.fetch
  window.fetch = async (...args) => {
    const response = await fetch(...args)
    if (log.hold && String(args[0]).includes('/attachments/')) { log.held++; const go = log.hold; await new Promise<void>(r => { log.hold = () => { r(); go() } }) }
    return response
  }
  Object.defineProperty(navigator, 'canShare', { value: () => true })
  Object.defineProperty(navigator, 'share', { value: async ({ files }: ShareData) => { const file = files![0]!; log.shares.push(`${file.name}:${await file.text()}`) } })
  return log
})
const notices = (p: Page) => p.evaluate(() => ({
  ok: [...document.querySelectorAll('.copy-notice[role=status], .media-export')].map(e => e.textContent ?? ''),
  alert: [...document.querySelectorAll('.copy-notice[role=alert]')].map(e => e.textContent ?? ''),
}))

for (const mode of ['phone app', 'desktop'] as const) test.skipIf(!behaviour)(`old files: lost, refused, never stored and replaced keep the message and claim no download (${mode})`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Old files ${mode}` })
  const file = (name: string, text: string) => ({ name, attachment: Buffer.from(text) })
  const lost = await thread.send({ content: 'Lost original kept', files: [file('lost.zip', 'lost bytes')] })
  const refused = await thread.send({ content: 'Refused original kept', files: [file('refused.zip', 'refused bytes')] })
  const replaced = await thread.send({ content: 'Replaced original kept', files: [file('first.zip', 'old bytes')] })
  const never = await thread.send('Never stored kept')
  const phone = mode === 'phone app'
  const p = await f.page(phone ? 'phone' : 'desktop', {}, phone ? { ios: true, touch: true } : {})
  const downloads: Array<Promise<string>> = []
  p.on('download', d => downloads.push(d.failure().then(e => `${d.suggestedFilename()}:${e ?? 'saved'}`)))
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    // A file from before the hub kept files: the message says so, with no link.
    await p.route(`**/client/channels/${thread.id}/messages?*`, async r => {
      const json = await (await r.fetch()).json() as { messages: Array<{ id: string; attachments: object[] }> }
      for (const m of json.messages) if (m.id === never.id) m.attachments = [{ id: '1', filename: 'old-import.pdf', url: '', size: 0, missing: true }]
      await r.fulfill({ json })
    })
    await f.go(p, `#/c/${thread.id}`)
    const link = (name: string) => p.getByRole('link', { name: `Download ${name}` })
    await link('first.zip').waitFor()
    const press = async (name: string) => { phone ? await link(name).tap() : await link(name).click() }
    const log = await recordShares(p)
    const out: Record<string, unknown> = {}

    // Lost from the hub: its bytes are gone, the hub says Not found.
    fs.rmSync(storedFile((await link('lost.zip').getAttribute('href'))!))
    await press('lost.zip')
    await p.waitForTimeout(1200)
    out['lost'] = await notices(p)
    // Refused: the app's own fetch is turned away. (The hub answers a device that may not have a
    // file with the same Not found as for a file it lacks, so on a desktop, whose browser downloads
    // by itself and past the test's routes, the lost file above is that case.)
    if (phone) {
      await p.route('**/attachments/**/refused.zip*', r => r.fulfill({ status: 403, body: 'no' }))
      await press('refused.zip')
      await p.waitForTimeout(1200)
      out['refused'] = await notices(p)
    }
    // Replaced while its download is on the way (the app's own fetch; a desktop browser downloads
    // by itself): the old bytes go nowhere, the new file shares.
    if (phone) {
      await log.evaluate(l => { l.hold = () => {} })
      await press('first.zip')
      await expect.poll(() => log.evaluate(l => l.held)).toBe(1)
    }
    await replaced.edit({ content: 'Replaced original kept', files: [file('second.zip', 'new bytes')], attachments: [] })
    await link('second.zip').waitFor()
    if (phone) await log.evaluate(l => { const go = l.hold!; l.hold = null; go() })
    await frames(p)
    await p.waitForTimeout(800)
    out['replaced-late'] = { ...(await notices(p)), shares: await log.evaluate(l => [...l.shares]) }
    await press('second.zip')
    await p.waitForTimeout(1200)
    out['replacement'] = { shares: await log.evaluate(l => [...l.shares]), downloads: await Promise.all(downloads) }
    out['never'] = { note: await p.locator('.missing-file', { hasText: 'old-import.pdf' }).count(), links: await p.locator('.missing-file a').count() }
    const texts = await p.locator('.messages').innerText()
    out['kept'] = ['Lost original kept', 'Refused original kept', 'Replaced original kept', 'Never stored kept'].filter(t => texts.includes(t))
    console.log('measure', engine, mode, JSON.stringify(out))

    expect(out['kept']).toHaveLength(4)
    expect(out['never']).toEqual({ note: 1, links: 0 })
    expect(await p.locator('.messages').getByText('first.zip').count()).toBe(0)
    if (phone) {
      expect(out['lost']).toEqual({ ok: [], alert: [expect.stringMatching(/unavailable/i)] })
      expect((out['refused'] as { ok: string[]; alert: string[] }).ok).toEqual([])
      expect((out['refused'] as { alert: string[] }).alert.at(-1)).toMatch(/access/i)
      expect(out['replaced-late']).toMatchObject({ ok: [], shares: [] })
      expect((out['replacement'] as { shares: string[] }).shares).toEqual(['second.zip:new bytes'])
      expect((out['replacement'] as { downloads: string[] }).downloads).toEqual([])
    } else {
      // The browser downloads by itself; the app adds no claim of its own, and a lost or refused
      // file is never saved as if it were the file.
      for (const k of ['lost', 'replaced-late'] as const) expect((out[k] as { ok: string[] }).ok, k).toEqual([])
      const saved = (out['replacement'] as { downloads: string[] }).downloads
      expect(saved).toHaveLength(2)
      expect(saved[0]).toMatch(/^lost\.zip:(?!saved)/)
      expect(saved[1]).toBe('second.zip:saved')
    }
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('/invite follows a real member\'s permission: absent, then offered with Manage Server, then gone again', async () => {
  const guild = f.hub.options.config.guildId
  const owner = await pairedDevice(f.hub, 'invite-owner')
  const login = 'casey@example.com'
  const made = await owner.json<{ user: { id: string }; code: string }>(`/client/guilds/${guild}/invites`, { method: 'POST', json: { username: 'casey' } })
  await f.hub.store.setProfile(made.user.id, { tailscaleLogin: login })
  await f.hub.refreshLogins()
  const casey = new TestDevice(f.hub, { 'tailscale-user-login': login })
  await casey.pair(made.code)
  const cookie = casey.cookie!, split = cookie.indexOf('=')
  const context = await f.browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': login } })
  if (engine === 'webkit') {
    await context.route(url => url.protocol === 'http:', async route => {
      const response = await route.fetch({ headers: { ...route.request().headers(), cookie } }).catch(() => null)
      await (response ? route.fulfill({ response }) : route.abort()).catch(() => {})
    })
  }
  await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: f.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const p = await context.newPage()
  p.setDefaultTimeout(10_000)
  const writes: string[] = []
  p.on('request', r => { if (r.method() !== 'GET' && /\/invites$/.test(new URL(r.url()).pathname)) writes.push(r.method()) })
  try {
    if (engine === 'webkit') {
      const url = `${f.origin.replace('http:', 'ws:')}/client/events`
      await p.routeWebSocket(url, client => {
        const server = new WebSocket(url, { headers: { cookie, origin: f.origin, 'tailscale-user-login': login } })
        server.on('message', data => client.send(String(data)))
        client.onMessage(frame => { if (server.readyState === WebSocket.OPEN) server.send(frame) })
        client.onClose(() => server.close())
        server.on('error', () => server.terminate())
        server.on('close', () => void client.close())
      })
    }
    await p.goto(`${f.origin}/#/c/${f.demo.website.id}`)
    const box = p.locator('.composer textarea').first()
    await box.waitFor()
    const list = p.getByRole('listbox', { name: 'Commands' })
    const offered = async () => {
      await box.fill('')
      await box.fill('/inv')
      await p.waitForTimeout(400)
      return (await list.locator('.slash-item.vocorum .slash-name').allTextContents()).filter(n => n === '/invite')
    }
    const hub = async () => (await casey.fetch(`/client/guilds/${guild}/invites`, { method: 'POST', json: { username: '!' } })).status
    const out: Record<string, unknown> = {}
    out['member'] = { offered: await offered(), hub: await hub() }

    const role = await owner.json<{ id: string }>(`/client/guilds/${guild}/roles`, { method: 'POST', json: { name: 'Hosts', permissions: String(P.MANAGE_GUILD) } })
    await owner.json(`/client/guilds/${guild}/members/${made.user.id}/roles`, { method: 'PUT', json: { roles: [role.id] } })
    await expect.poll(offered, { timeout: 10_000 }).toEqual(['/invite'])
    out['granted'] = { offered: await offered(), hub: await hub() }
    await list.getByRole('option', { name: /invite/ }).first().click()
    const card = p.getByRole('button', { name: 'Open Members' })
    await card.waitFor()
    await owner.json(`/client/guilds/${guild}/members/${made.user.id}/roles`, { method: 'PUT', json: { roles: [] } })
    await card.waitFor({ state: 'detached', timeout: 10_000 })
    out['revoked'] = { offered: await offered(), hub: await hub(), card: await card.count() }
    console.log('measure', engine, 'invite', JSON.stringify(out))
    expect(out).toEqual({
      member: { offered: [], hub: 403 },
      granted: { offered: ['/invite'], hub: 400 },
      revoked: { offered: [], hub: 403, card: 0 },
    })
    expect(writes).toEqual([])
  } finally { await context.close() }
}, 60_000)
