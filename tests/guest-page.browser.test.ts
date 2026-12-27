// What a guest sees (R170): one or two threads, each under the bare name of a channel he does not have. The hub's short
// list is a stand-in here: it hands out this state, and answers 404 for the channel and for all else not on the list.
import fs from 'node:fs'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, signedContext, startFold, still, stills, type Fold } from './fold-kit.ts'
import { memberDevice } from './helpers.ts'

const check = test.skipIf(!behaviour)
const READ = String((1n << 10n) | (1n << 16n))
let f: Fold
let second: { id: string }
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const thread = await f.demo.kimaki.threads.create({ name: 'Second cut' })
  await thread.send('The second cut is ready.')
  second = thread
}, 120_000)
afterAll(async () => { await f?.stop() })

// GET what the short list has (design.md 9); every other request is answered as if it did not exist.
const OPEN = [/^\/client\/(state|events|auth|me$|read$|notifications|messages|attachments|avatars|guild-icons|emojis|push|telemetry)/, /^\/client\/channels\/\d+(\/messages.*)?$/]
const OTHER = '800000000000000001', OTHER_FRAME = '800000000000000002'
let n = 0
async function guest(size: 'desktop' | 'phone', { threads = () => [f.demo.thread.id], at = '', on = true }: { threads?: () => string[]; at?: string; on?: boolean } = {}) {
  const { userId, device } = await memberDevice(f.hub, `guest-${n++}`)
  const context = await f.browser.newContext({ viewport: size === 'desktop' ? { width: 1180, height: 760 } : { width: 390, height: 844 }, ...(size === 'phone' && { isMobile: true, hasTouch: true }), serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': device.tailscaleLogin! } })
  await signedContext(context, device.cookie!, f.origin, device.tailscaleLogin!)
  const p = await context.newPage()
  p.setDefaultTimeout(8000)
  const errors: string[] = [], refused: string[] = [], say = { threads: threads(), frame: 'kimaki', on, elsewhere: [] as string[] }
  p.on('pageerror', (e) => errors.push(e.message))
  const kimaki = f.demo.kimaki.id, guildId = f.hub.options.config.guildId
  await p.route('**/client/**', async (r) => {
    const url = new URL(r.request().url()), id = /channels\/(\d+)/.exec(url.pathname)?.[1]
    if (url.searchParams.has('jobs')) refused.push(`the jobs with ${url.pathname.replace(/\d{15,}/g, '#')}`)
    if (OPEN.some((o) => o.test(url.pathname)) && (!id || say.threads.includes(id))) return r.fallback()
    refused.push(`${r.request().method()} ${url.pathname.replace(/\d{15,}/g, '#')}`)
    return r.fulfill({ status: 404, json: { message: 'Not found' } })
  })
  await p.route('**/client/state*', async (r) => {
    const headers = { ...r.request().headers() }
    delete headers['x-vocorum-state']; delete headers['if-none-match']
    const s = await (await r.fetch({ headers })).json()
    const shared = s.threads.filter((t: any) => say.threads.includes(t.id)).map((t: any) => ({ ...t, permissions: READ, agent_name: 'Workstation', ...(say.elsewhere.includes(t.id) && { guild_id: OTHER, parent_id: OTHER_FRAME }) }))
    await r.fulfill({ json: { ...s, guest: true, channels: [], threads: shared, private_channels: undefined, machines: [], machine_bots: {}, features: say.on ? ['guests-v1'] : [], roles: {}, members: {},
      frames: [...(shared.some((t: any) => t.parent_id === kimaki) ? [{ id: kimaki, guild_id: guildId, type: 0, name: say.frame }] : []), ...(say.elsewhere.length ? [{ id: OTHER_FRAME, guild_id: OTHER, type: 0, name: 'edits' }] : [])],
      guilds: [...s.guilds.map((g: any) => ({ ...g, permissions: '0' })), ...(say.elsewhere.length ? [{ ...s.guilds[0], id: OTHER, name: 'Studio', permissions: '0' }] : [])] } })
  })
  await p.goto(`${f.origin}/#/${at}`)
  await p.locator('.sidebar').first().waitFor({ state: 'attached' })
  return { p, errors, refused, say, userId, changed: () => f.hub.events.send('ACCESS_CHANGED', { guild_id: guildId }, { userId }) }
}
const list = (p: Page) => p.locator('.sidebar .channel-list')
const words = async (p: Page, of: string) => (await p.locator(of).first().innerText()).replace(/\s+/g, ' ').trim()

check('what he reads stays, when a word comes into another thread and when one more is shared with him', async () => {
  const { p, say, changed } = await guest('desktop', { threads: () => [f.demo.thread.id] })
  await p.locator('.chat-history').getByText('The reducer skipped turns').waitFor()
  say.threads = [f.demo.thread.id, second.id]
  changed()
  await list(p).getByText('Second cut').waitFor()
  await (second as typeof f.demo.thread).send('A word in the other one.')
  await p.locator('.sidebar .channel.unread', { hasText: 'Second cut' }).waitFor()
  await p.waitForTimeout(400)
  expect(await p.locator('.chat-header').innerText()).toContain('Fix footer on short turns')
  await p.context().close()
}, 60_000)

check('opened with nothing in the address: the newest shared thread, under its channel’s bare name', async () => {
  const { p, errors } = await guest('desktop', { threads: () => [f.demo.thread.id, second.id] })
  await p.locator('.chat-history').getByText('The second cut is ready.').waitFor()
  expect(await list(p).locator('.channel').allInnerTexts().then((t) => t.map((x) => x.replace(/\s+/g, ' ').trim()))).toEqual(['# kimaki', 'Second cut', 'Fix footer on short turns'])
  // A name, no door: nothing of it can be pressed, tabbed to or followed.
  const frame = list(p).locator('.frame-row')
  expect(await frame.evaluate((el) => el.matches('button, a, [tabindex]') || !!el.closest('button, a') || !!el.querySelector('button, a, [tabindex]'))).toBe(false)
  await frame.click()
  expect(await p.evaluate(() => location.hash)).not.toContain(f.demo.kimaki.id)
  expect(await words(p, '.crumbs')).toBe('kimaki Second cut')
  expect(await p.locator('.crumb-parent').getAttribute('href')).toBeNull()
  // The agent by the name he knows it by.
  await p.locator('.chat').getByText('Workstation').first().waitFor()
  expect(errors).toEqual([])
  await p.context().close()
})

check('taken away while he reads it: said once, in words that offer no second try', async () => {
  const { p, say, changed } = await guest('desktop', { at: `c/${f.demo.thread.id}` })
  await p.locator('.chat-history').getByText('Found it').waitFor()
  say.threads = []
  changed()
  await p.getByText('This is no longer shared with you').waitFor()
  expect(await p.getByText('Try again').count()).toBe(0)
  expect(await p.getByText('Found it').count()).toBe(0)
  // Shared again, it is there again without a press.
  say.threads = [f.demo.thread.id]
  changed()
  await p.locator('.chat-history').getByText('Found it').waitFor()
  await p.context().close()
})

check('signed in before anything is shared: said so, and the first thread is there by itself', async () => {
  const { p, say, changed } = await guest('desktop', { threads: () => [] })
  await p.getByText('What is shared with you shows here.').waitFor()
  say.threads = [second.id]
  changed()
  await p.locator('.chat-history').getByText('The second cut is ready.').waitFor()
  await p.context().close()
})

check('a frame gets another name while he looks, and a second server has its own', async () => {
  const { p, say, changed, errors } = await guest('desktop', { threads: () => [f.demo.thread.id, second.id], at: `c/${f.demo.thread.id}` })
  await p.locator('.chat-history').getByText('Found it').waitFor()
  say.frame = 'workshop'
  changed()
  await list(p).locator('.frame-row', { hasText: 'workshop' }).waitFor()
  await expect.poll(() => words(p, '.crumb-parent')).toBe('workshop')
  // The same threads, in two servers now.
  say.elsewhere = [second.id]
  changed()
  await p.locator('.rail').getByRole('button', { name: 'Studio' }).click()
  await p.locator('.chat-history').getByText('The second cut is ready.').waitFor()
  expect(await list(p).locator('.channel').allInnerTexts().then((t) => t.map((x) => x.replace(/\s+/g, ' ').trim()))).toEqual(['# edits', 'Second cut'])
  expect(errors).toEqual([])
  await p.context().close()
})

check('words edited out of a thread’s first message leave the copy on his device too', async () => {
  const first = await f.demo.kimaki.send('The door code is 4711')
  const thread = await first.startThread({ name: 'Notes for the visit' })
  await thread.send('More in here.')
  const { p } = await guest('desktop', { threads: () => [thread.id, second.id], at: `c/${thread.id}` })
  await p.locator('.chat-history').getByText('The door code is 4711').waitFor()
  const kept = () => p.evaluate(async () => {
    let all = ''
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((ok, no) => { const r = indexedDB.open(name!); r.onsuccess = () => ok(r.result); r.onerror = no })
      for (const store of db.objectStoreNames) all += JSON.stringify(await new Promise((ok, no) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => ok(r.result); r.onerror = no }))
      db.close()
    }
    return all
  })
  await expect.poll(kept, { timeout: 15_000 }).toContain('The door code is 4711')
  // Away from it, and then it is edited: nothing reads the thread again.
  await p.goto(`${f.origin}/#/c/${second.id}`)
  await p.reload()
  await p.locator('.chat-history').getByText('The second cut is ready.').waitFor()
  await first.edit('The door code is with Sam')
  await expect.poll(kept, { timeout: 15_000 }).toContain('is with Sam')
  expect(await kept()).not.toContain('The door code is 4711')
  await p.context().close()
})

check('a banner comes for a shared thread, though its channel is only a name', async () => {
  const { p, userId } = await guest('desktop', { threads: () => [f.demo.thread.id, second.id], at: `c/${second.id}` })
  await p.locator('.chat-history').getByText('The second cut is ready.').waitFor()
  await f.demo.thread.send(`<@${userId}> look here`)
  await p.locator('.notice, .chat-notice, .banner').getByText('look here').waitFor()
  await p.context().close()
})

// Whatever the hub keeps from him (design.md 9, 2) is not offered. Every button and menu row he has, by name: a new one fails here.
const offered = (p: Page) => p.locator('button:visible, a:visible, [role=menuitem]:visible').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label') || (b as HTMLElement).innerText.replace(/\s+/g, ' ').trim()))
check('nothing is offered that the hub refuses him: the window, a message, a thread, the server, Settings', async () => {
  const { p, refused } = await guest('desktop', { at: `c/${f.demo.thread.id}` })
  await p.locator('.chat-history').getByText('Found it').waitFor()
  const window = await offered(p)
  for (const gone of ['Threads', 'Pinned Messages', 'Members', 'Workspace', 'Search messages', 'Agents', 'Machines', 'Inbox', 'Add reaction', 'Filter threads by status']) expect(window).not.toContain(gone)
  expect(window.filter((w) => w.startsWith('Change '))).toEqual([])
  // The agent's question is content: what could be answered stands there as words.
  const question = p.locator('.message', { hasText: 'Which strategy' })
  await question.getByText('Commit changes').waitFor()
  expect(await question.locator('.message-body, .content').first().locator('button, select, [role=button]').count()).toBe(0)
  for (const b of ['Commit changes', 'Other…', 'Pick a strategy']) expect(await p.getByRole('button', { name: b }).count()).toBe(0)
  const menu = async (open: () => Promise<unknown>) => {
    await open()
    const rows = await p.locator('.sheet').last().locator('[role^=menuitem], .sheet-item').evaluateAll((all) => all.map((x) => (x as HTMLElement).innerText.split('\n')[0]!.trim()))
    await p.keyboard.press('Escape')
    await p.locator('.sheet').waitFor({ state: 'detached' })
    return [...new Set(rows)]
  }
  const message = p.locator('.message', { hasText: 'Found it' })
  expect(await menu(() => message.click({ button: 'right', position: { x: 300, y: 6 } }))).toEqual(['Copy Text', 'Mark Unread', 'Copy Message Link'])
  await message.hover()
  expect(await message.locator('.message-actions button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))).toEqual(['More'])
  // The keys that answer, react and pin do nothing either.
  await message.focus()
  for (const key of ['r', '+', 'p']) await p.keyboard.press(key)
  expect(await p.locator('.emoji-picker, .replying-to, .reply-bar').count()).toBe(0)
  expect(await menu(() => list(p).getByText('Fix footer on short turns').click({ button: 'right' }))).toEqual(['Mark Unread', 'Mute Thread', 'Notification Settings', 'Copy Link'])
  expect(await menu(() => p.locator('.side-title').click())).toEqual(['Notification Settings', 'Mark As Read', 'Collapse All Categories', 'Hide Muted Channels'])
  await p.keyboard.press('Control+f')
  await p.waitForTimeout(300)
  expect(await p.locator('.search-panel').count()).toBe(0)
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('dialog').getByText('Appearance').first().waitFor()
  const settings = await p.getByRole('dialog').first().innerText()
  for (const gone of ['My Account', 'Secrets', 'Privacy', 'Members', 'Roles', 'Setup and health']) expect(settings).not.toContain(gone)
  expect([...new Set(refused)]).toEqual([])
  await p.context().close()
})

check('a state that calls him a guest and lacks the switch shows him nothing, and never the ordinary window', async () => {
  const { p, errors } = await guest('desktop', { on: false, at: `c/${f.demo.thread.id}` })
  await p.locator('.sidebar .channel-list').waitFor({ state: 'attached' })
  await p.getByText(/This is no longer shared with you|Nothing shared yet|Channel unavailable/).first().waitFor()
  expect(await p.getByText('Found it').count()).toBe(0)
  expect(await list(p).locator('.channel').count()).toBe(0)
  expect(await p.getByRole('button', { name: 'Threads', exact: true }).count()).toBe(0)
  expect(await p.locator('.composer').count()).toBe(0)
  expect(errors).toEqual([])
  await p.context().close()
})

check('what he does not get of a message is said in one quiet line', async () => {
  const { p } = await guest('desktop')
  await p.route('**/client/channels/*/messages*', async (r) => {
    const response = await r.fetch(), json = await response.json()
    const last = json.messages.length - 1
    await r.fulfill({ response, json: { ...json, messages: json.messages.map((m: any, i: number) => i === last ? { ...m, content: '', attachments: [], not_shared: ['files'] } : i === last - 1 ? { ...m, not_shared: ['files', 'forward'] } : m) } })
  })
  await p.goto(`${f.origin}/#/c/${f.demo.thread.id}`)
  await p.reload()
  await p.getByText('A file here is not shared with you.', { exact: true }).waitFor()
  expect(await p.locator('.not-shared').allInnerTexts()).toEqual(['Files and a forwarded message here are not shared with you.', 'A file here is not shared with you.'])
  await p.context().close()
})

check('on a phone the name of a thread opens what he can do there, and no list that the hub does not give him', async () => {
  const { p, refused } = await guest('phone', { at: `c/${f.demo.thread.id}` })
  await p.locator('.chat-history').getByText('Found it').waitFor()
  const before = refused.length
  await p.locator('.chat-title').tap()
  await p.getByRole('menuitem', { name: 'Notifications' }).waitFor()
  await p.getByRole('menuitem', { name: 'Copy Link' }).waitFor()
  expect(await p.locator('.channel-panel').count()).toBe(0)
  expect(refused.slice(before)).toEqual([])
  await p.context().close()
})

check('that he cannot write here is said beside its mark, not at the far edge', async () => {
  const { p } = await guest('phone', { at: `c/${f.demo.thread.id}` })
  const bar = p.locator('.archived-bar')
  await bar.waitFor()
  const gap = await bar.evaluate((el) => {
    const words = document.createRange()
    words.selectNodeContents([...el.childNodes].findLast((n) => n.textContent?.trim())!)
    return words.getBoundingClientRect().left - el.querySelector('svg')!.getBoundingClientRect().right
  })
  expect(gap).toBeLessThanOrEqual(12)
  await p.context().close()
})

test.skipIf(!stills)('pictures', async () => {
  for (const size of ['desktop', 'phone'] as const) {
    const { p, refused } = await guest(size, { threads: () => [f.demo.thread.id, second.id], at: size === 'phone' ? '' : `c/${f.demo.thread.id}` })
    await p.waitForTimeout(1500)
    if (size === 'phone') { await still(p, `guest-list-${size}`); await p.goto(`${f.origin}/#/c/${f.demo.thread.id}`); await p.waitForTimeout(1200) }
    await still(p, `guest-thread-${size}`)
    if (size === 'desktop') await still(p, `guest-list-${size}`)
    if (process.env['GUEST_SAID']) fs.appendFileSync(process.env['GUEST_SAID'], `${size}\n${[...new Set(refused)].join('\n')}\n` + await p.locator('button:visible, a:visible').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label') || (b as HTMLElement).innerText.trim().slice(0, 40)).join(' | ')) + '\n')
    await p.context().close()
  }
})
