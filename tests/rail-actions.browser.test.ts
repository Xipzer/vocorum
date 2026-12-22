import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, rewriteState } from './helpers.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
let other: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  other = (await f.hub.store.addGuild('Garden')).id
  await f.hub.reload()
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('right-clicking a second server targets only that server and keeps the chat', async () => {
  const p = await f.page('desktop', { 'developer-mode': '1' })
  try {
    await p.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { document.title = `Copied ${text}` } } })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const next = p.locator('.rail button[aria-label^="Garden"]')
    const box = (await next.boundingBox())!
    await p.locator('.rail button.active').click({ button: 'right' })
    const copy = p.getByRole('menuitem', { name: 'Copy Server ID' })
    await copy.waitFor()
    // Real hit testing, including the first menu's transparent backdrop.
    await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' })
    await expect.poll(() => p.locator('.sheet-title').allTextContents()).toEqual(['Garden'])
    await copy.click()
    await expect.poll(() => p.title()).toBe(`Copied ${other}`)
    expect(p.url()).toMatch(new RegExp(`#/c/${f.demo.kimaki.id}$`))
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!behaviour)('the server icon can mute and unmute that server without switching chats', async () => {
  const p = await f.page('desktop', { 'developer-mode': '1' })
  try {
    const origin = `#/c/${f.demo.kimaki.id}`
    await f.go(p, origin)
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Keep this draft')
    const icon = p.locator('.rail button[aria-label^="Garden"]')
    const writes: string[] = []
    p.on('request', r => {
      const path = new URL(r.url()).pathname
      if (r.method() === 'PUT' && path.startsWith('/client/notifications/')) writes.push(path)
    })
    const url = `/client/notifications/${other}`
    await icon.click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Copy Server ID' }).waitFor()
    // In the order of Discord's own on a server's icon, which is not that of the one under its name.
    expect((await p.locator('.sheet-layer .sheet-item').allInnerTexts()).map((t) => t.split('\n')[0]!.trim())).toEqual(['Mark As Read', 'Invite to Server', 'Mute Server', 'Notification Settings', 'Hide Muted Channels', 'Server Settings', 'Privacy Settings', 'Create Channel', 'Create Category', 'Collapse All Categories', 'Copy Server ID'])
    const mute = p.getByRole('menuitem', { name: 'Mute Server', exact: true })
    expect(await mute.count()).toBe(1)
    await mute.hover()
    const muted = p.waitForResponse(`**${url}`)
    await p.getByRole('menuitem', { name: 'For 15 minutes' }).click()
    expect((await muted).ok()).toBe(true)
    await icon.click({ button: 'right' })
    const cleared = p.waitForResponse(`**${url}`)
    await p.getByRole('menuitem', { name: /^Unmute Server/ }).click()
    expect((await cleared).ok()).toBe(true)
    expect(writes).toEqual([url, url])
    expect(new URL(p.url()).hash).toBe(origin)
    expect(await draft.inputValue()).toBe('Keep this draft')
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!behaviour || engine !== 'chromium')('keyboard context menus focus their actions and return to the right header', async () => {
  const p = await f.page('desktop', { 'developer-mode': '1' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    for (const [selector, item] of [['button.side-title', 'Copy Server ID'], ['.chat-title', 'Copy Link'], ['.rail button.active', 'Copy Server ID']] as const) {
      const opener = p.locator(selector).first()
      await opener.press('Shift+F10')
      await p.getByRole('menuitem', { name: item, exact: true }).waitFor()
      await expect.poll(() => p.locator('.sheet-item:focus').count()).toBe(1)
      await p.keyboard.press('Escape')
      await expect.poll(() => opener.evaluate(el => document.activeElement === el)).toBe(true)
    }
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!behaviour || engine !== 'chromium')('tablet hold does not switch servers or swallow the next keyboard activation', async () => {
  const p = await f.page({ width: 1032, height: 1376 }, {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const next = p.locator('.rail button[aria-label^="Garden"]')
    const box = (await next.boundingBox())!
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] })
    const options = p.getByRole('menuitem', { name: 'More Options' })
    await options.waitFor()
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await p.keyboard.press('Escape')
    await options.waitFor({ state: 'detached' })
    expect(p.url()).toMatch(new RegExp(`#/c/${f.demo.kimaki.id}$`))
    await next.press('Enter')
    await expect.poll(() => next.getAttribute('aria-current')).toBe('true')
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!behaviour)('the header cannot keep actions from a prior permission snapshot', async () => {
  const p = await f.page('desktop')
  try {
    let revoke!: () => unknown
    const changed = JSON.stringify({ t: 'ACCESS_CHANGED', d: {} })
    // WebKit reaches the hub's events only through the paired bridge, so the change goes on that socket.
    if (engine === 'webkit') {
      const events = await pairedEvents(f, p)
      revoke = () => events.send(changed)
    } else await p.routeWebSocket('**/client/events', ws => {
      ws.connectToServer()
      revoke = () => ws.send(changed)
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header [aria-label="More"]').first().click()
    const copy = p.getByRole('menuitem', { name: 'Copy Link', exact: true })
    await copy.waitFor()
    await revoke()
    await copy.waitFor({ state: 'detached' })
    expect(p.url()).toMatch(new RegExp(`#/c/${f.demo.kimaki.id}$`))
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!behaviour)('an unread avatar is not a server shortcut stop', async () => {
  const owner = await pairedDevice(f.hub, 'reader')
  const invite = await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'robin' } })
  const dm = await owner.json('/client/dms', { method: 'POST', json: { user_id: invite.user.id } })
  await owner.json(`/client/channels/${dm.id}/messages`, { method: 'POST', json: { content: 'Unread' } })
  const second = await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'riley' } })
  const recent = await owner.json('/client/dms', { method: 'POST', json: { user_id: second.user.id } })
  const last = await owner.json(`/client/channels/${recent.id}/messages`, { method: 'POST', json: { content: 'Latest' } })
  const p = await f.page('desktop')
  try {
    await rewriteState(p, s => ({ ...s, read: { ...s.read, [dm.id]: '1', [recent.id]: last.id } }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.rail .rail-dm').waitFor()
    await p.keyboard.press('Control+Alt+ArrowUp')
    await p.locator('.dm-list .channel.active').waitFor()
    expect(await p.locator('.dm-list .channel.active').getAttribute('data-nav')).toBe(recent.id)
    expect(await p.locator('.rail .rail-dm').count()).toBe(1)
  } finally { await p.context().close() }
}, 30_000)
