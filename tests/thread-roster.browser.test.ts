import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { expect, test } from 'vitest'
import WebSocket from 'ws'
import { P } from '../src/access.ts'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map(d => path.join(cache, d, 'chrome-headless-shell-linux64/chrome-headless-shell')).find(f => fs.existsSync(f)) : undefined)

test.skipIf(!chrome || !fs.existsSync(path.join(webDir, 'index.html')))('thread roster, server list and discovery across leave, join, reload and access loss', async () => {
  const t = await startTestHub({ extensions: [] })
  const browser = await chromium.launch({ executablePath: chrome })
  const sockets: WebSocket[] = []
  try {
    await t.hub.stop()
    t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
    await t.hub.start()
    const owner = await pairedDevice(t.hub)
    const guild = `/client/guilds/${t.config.guildId}`
    const peer = async (username: string) => {
      const { user, code } = await owner.json(`${guild}/invites`, { method: 'POST', json: { username } })
      const login = `${username}@example.test`
      await t.hub.store.setProfile(user.id, { tailscaleLogin: login })
      await t.hub.refreshLogins()
      const device = new TestDevice(t.hub, { 'tailscale-user-login': login })
      await device.pair(code)
      return { id: user.id, device, login }
    }
    const me = await peer('participant'), other = await peer('server_only')
    const { id: parent } = await owner.json(`${guild}/channels`, { method: 'POST', json: { name: 'roster_project' } })
    const start = await owner.json(`/client/channels/${parent}/messages`, { method: 'POST', json: { content: 'Thread starter' } })
    const { id } = await owner.json(`/client/channels/${parent}/messages/${start.id}/threads`, { method: 'POST', json: { name: 'Visible roster' } })
    const mine = `/client/channels/${id}/thread-members/@me`
    await me.device.json(mine, { method: 'PUT' })
    const ids = async () => (await t.hub.twin.prisma.threadMember.findMany({ where: { channelId: id } })).map(m => m.userId).sort()
    const joined = [me.id, t.config.ownerUserId].sort()
    expect(await ids()).toEqual(joined)
    const projection = `/client/channels/${id}/thread-members`
    const read = async (viewer: TestDevice) => (await viewer.json<{ user_ids: string[] }>(projection)).user_ids.sort()
    expect(await read(me.device)).toEqual(joined)
    // Never joined, may read it: the same list (thread-roster-readers.test.ts).
    expect(await read(other.device)).toEqual(joined)
    expect((await me.device.fetch(`/client/channels/${parent}/thread-members`)).status).toBe(404)
    const tab = async (device: TestDevice, login: string) => {
      const context = await browser.newContext({ viewport: { width: 1500, height: 900 }, serviceWorkers: 'block', extraHTTPHeaders: { 'tailscale-user-login': login }, reducedMotion: 'reduce' })
      const cookie = device.cookie!, sep = cookie.indexOf('=')
      await context.addCookies([{ name: cookie.slice(0, sep), value: cookie.slice(sep + 1), url: device.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
      const page = await context.newPage()
      page.setDefaultTimeout(4500)
      return page
    }
    const p = await tab(me.device, me.login)
    const visit = async (channel: string) => {
      await p.goto(`${me.device.origin}/#/c/${channel}`)
      await p.reload()
      await p.locator('.chat-title').first().waitFor()
    }
    const members = p.locator('.members-panel')
    const toggle = p.locator('.chat-header button[aria-label="Members"]')
    const roster = async () => {
      if (!await members.isVisible()) await toggle.click()
      await members.locator('.member-name').first().waitFor()
      const labels = await members.locator('.member-line').allTextContents()
      const counts = (await members.locator('.panel-section .num').allTextContents()).map(Number)
      expect(counts.reduce((a,b) => a+b, 0)).toBe(labels.length)
      return labels
    }
    const side = p.locator(`.sidebar [data-nav="${id}"]`)
    const discover = async () => {
      await p.locator('.chat-header button[aria-label="Threads"]').click()
      const title = p.locator('.thread-group').getByText('Visible roster', { exact: true })
      await title.waitFor()
      await title.click()
      await p.waitForURL(`**/c/${id}`)
    }
    const check = async () => {
      const rows = await roster()
      expect(rows.sort()).toEqual(['owner', 'participant'])
    }
    await visit(parent)
    const server = await roster()
    expect(server.sort()).toEqual(['owner', 'participant', 'server_only'])
    await toggle.click()
    await side.waitFor()
    await discover()
    await check()
    await visit(parent)
    await side.click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Leave Thread' }).click()
    await expect.poll(ids).toEqual([t.config.ownerUserId])
    // He left but may still read it: he sees who is in it, as on Discord.
    expect(await read(me.device)).toEqual([t.config.ownerUserId])
    expect(await read(owner)).toEqual([t.config.ownerUserId])
    await side.waitFor({ state: 'detached' })
    await visit(parent)
    expect(await side.count()).toBe(0)
    await discover()
    await toggle.click()
    await members.getByText('Member list unavailable').waitFor()
    expect(await members.locator('.member-name').count()).toBe(0)
    await toggle.click()
    await p.locator('.chat-header').getByRole('button', { name: 'More', exact: true }).click()
    await p.getByRole('menuitem', { name: 'Join Thread' }).click()
    await expect.poll(ids).toEqual(joined)
    await visit(parent)
    await side.waitFor()
    await side.click()
    await check()

    // Leave both readers open. The third viewer can read this public thread without joining it: it is
    // told the roster changed (it may read the list), but never a count or a member identity.
    const watch = async (device: TestDevice, login: string) => {
      const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': login } })
      sockets.push(ws)
      const frames: Array<{ t: string; d: Record<string, unknown> }> = []
      ws.on('message', raw => frames.push(JSON.parse(String(raw))))
      await waitFor(() => frames.some(f => f.t === 'HELLO'))
      return frames
    }
    const outsider = await watch(other.device, other.login)
    const authorised = await watch(owner, LOGIN)
    const first = await tab(owner, LOGIN)
    const names = async () => (await first.locator('.members-panel .member-line').allTextContents()).sort()
    const all = ['owner', 'participant']
    await first.goto(`${owner.origin}/#/c/${id}`)
    await first.locator('.chat-header button[aria-label="Members"]').click()
    await expect.poll(names).toEqual(all)
    await me.device.json(mine, { method: 'DELETE' })
    await members.getByText('Member list unavailable').waitFor()
    await expect.poll(names, { timeout: 2500 }).toEqual(['owner'])

    // Hold the next two-person answer until after the following leave.
    const held = Promise.withResolvers<void>(), unblock = Promise.withResolvers<void>()
    await first.route(`**${projection}`, async route => {
      const response = await route.fetch()
      held.resolve()
      await unblock.promise
      await route.fulfill({ response })
    }, { times: 1 })
    await me.device.json(mine, { method: 'PUT' })
    await held.promise
    await expect.poll(async () => (await members.locator('.member-line').allTextContents()).sort()).toEqual(all)
    await me.device.json(mine, { method: 'DELETE' })
    await expect.poll(names).toEqual(['owner'])
    const late = first.waitForResponse(response => response.url().endsWith(projection))
    unblock.resolve()
    await late
    await first.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    expect(await names()).toEqual(['owner'])
    await me.device.json(mine, { method: 'PUT' })
    await expect.poll(names).toEqual(all)
    await check()
    const changes = authorised.filter(f => f.t === 'THREAD_ROSTER_CHANGED')
    expect(changes.length).toBeGreaterThanOrEqual(4)
    expect(changes.every(f => JSON.stringify(f.d) === JSON.stringify({ id }))).toBe(true)
    expect(outsider.filter(f => /THREAD_MEMBER/.test(f.t))).toEqual([])
    const told = outsider.filter(f => f.t === 'THREAD_ROSTER_CHANGED')
    expect(told.length).toBeGreaterThanOrEqual(4)
    expect(told.every(f => JSON.stringify(f.d) === JSON.stringify({ id }))).toBe(true)

    // A third person joins and leaves while both panels remain mounted.
    const both = async (labels: string[]) => {
      await expect.poll(names).toEqual(labels)
      await expect.poll(async () => (await members.locator('.member-line').allTextContents()).sort()).toEqual(labels)
    }
    await other.device.json(mine, { method: 'PUT' })
    await both([...all, 'server_only'])
    await other.device.json(mine, { method: 'DELETE' })
    await both(all)

    // Membership persists when only history access is withdrawn. That reader
    // must neither see identities nor receive hints about subsequent changes.
    const permissions = `/client/channels/${parent}/permissions/${me.id}`
    await owner.json(permissions, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.READ_MESSAGE_HISTORY) } })
    await expect.poll(names).toEqual(['owner'])
    await members.getByText('Member list unavailable').waitFor()
    expect(await ids()).toEqual(joined)
    expect((await me.device.fetch(projection)).status).toBe(403)
    const denied = await watch(me.device, me.login)
    await other.device.json(mine, { method: 'PUT' })
    await expect.poll(names).toEqual(['owner', 'server_only'])
    await other.device.json(mine, { method: 'DELETE' })
    await expect.poll(names).toEqual(['owner'])
    expect(denied.filter(f => /THREAD_(MEMBER|ROSTER)/.test(f.t))).toEqual([])
    expect(await members.locator('.member-line').count()).toBe(0)
    await owner.json(permissions, { method: 'DELETE' })
    await both(all)

    await toggle.click()
    const sent = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    await p.route(`**${projection}`, async route => {
      const response = await route.fetch()
      sent.resolve()
      await release.promise
      await route.fulfill({ response })
    })
    await toggle.click()
    await sent.promise
    await owner.json(`/client/channels/${parent}/permissions/${me.id}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
    await side.waitFor({ state: 'detached' })
    const stale = p.waitForResponse(response => response.url().endsWith(projection))
    release.resolve()
    await stale
    await members.locator('.member-name').first().waitFor({ state: 'detached' })
    await expect.poll(names).toEqual(['owner'])
    expect(await read(owner)).toEqual([t.config.ownerUserId])
    expect(await ids()).toEqual(joined)
    await p.reload()
    await p.locator('.sidebar .channel').first().waitFor()
    expect(await side.count()).toBe(0)
    expect((await me.device.fetch(mine, { method: 'PUT' })).status).toBe(404)
    expect((await me.device.fetch(projection)).status).toBe(404)
    expect(await ids()).not.toContain(other.id)
  } finally {
    for (const socket of sockets) socket.close()
    await browser.close()
    await t.cleanup()
  }
}, 45_000)
