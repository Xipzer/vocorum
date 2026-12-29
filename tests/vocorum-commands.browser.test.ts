// Vocorum's own slash commands: listed under "Vocorum" above the bot's, each opening a small card
// over the message box (theme, status, pins, inbox, settings) or doing its one thing (search opens
// Search here, mark-read reads the chat; mute, notifications, remind and threads open cards;
// members, scheduled and shortcuts open their page). A command with nothing to act on (services, with no
// services) is left out. FOLD_SHOTS takes the list and two cards in both themes, desktop and phone.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { snowflake } from '../src/config.ts'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const pinned = await f.demo.website.send('Release checklist: tag, build, smoke test, announce.')
  await pinned.pin()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function chat(size: 'desktop' | 'phone' = 'desktop', theme: 'vocorum' | 'dark' = 'vocorum') {
  const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.composer textarea').first().waitFor()
  return p
}
// WebKit ends the text of a box cut to its lines with a line break.
const shown = (all: string[]) => all.map((s) => s.trim())
const box = (p: Page) => p.locator('.composer textarea').first()
const list = (p: Page) => p.getByRole('listbox', { name: 'Commands' })
const names = (p: Page) => list(p).locator('.slash-item.vocorum .slash-name').allTextContents()

test.skipIf(!behaviour)('the list: Vocorum commands under their own heading, above the bot', async () => {
  const p = await chat()
  await box(p).fill('/')
  await list(p).getByRole('option').first().waitFor()
  expect(await names(p)).toEqual(['/theme', '/status', '/pins', '/inbox', '/settings', '/search', '/add-device', '/invite', '/mark-read', '/threads', '/mute', '/notifications', '/remind', '/members', '/scheduled', '/shortcuts'])
  expect(await list(p).locator('.slash-item').first().getAttribute('class')).toContain('vocorum')
  // Each app under its name, and each row ends with its app's name, as Discord's iPhone list.
  expect(await list(p).locator('.commands-head').allInnerTexts().then(shown)).toEqual(['Vocorum', 'Workstation'])
  expect(await list(p).locator('.slash-item.vocorum .command-app').first().textContent()).toBe('Vocorum')
  // One group only (the bot's, here): its name over it.
  await box(p).fill('/abo')
  await list(p).getByRole('option').first().waitFor()
  expect(await list(p).locator('.commands-head').allInnerTexts().then(shown)).toEqual(['Workstation'])
  expect(await list(p).locator('.command-app').allTextContents()).toEqual(['Workstation'])
  // No services on this hub: /services has nothing to show and is not offered.
  await box(p).fill('/serv')
  await expect.poll(() => list(p).count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a direct chat can be muted by a command and offers no level, as its bell', async () => {
  const p = await chat()
  const id = snowflake()
  await f.hub.twin.prisma.user.create({ data: { id, username: 'robin', bot: false } })
  await f.hub.twin.prisma.guildMember.create({ data: { guildId: f.demo.website.guildId, userId: id } })
  await f.hub.events.flush()
  const dm = await p.evaluate(async (user_id) => (await (await fetch('/client/dms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user_id }) })).json()).id as string, id)
  expect(dm).toBeTruthy()
  await f.go(p, `#/c/${dm}`)
  await box(p).waitFor()
  await box(p).fill('/')
  await list(p).getByRole('option').first().waitFor()
  const all = await names(p)
  expect(all).toContain('/mute')
  expect(all).not.toContain('/notifications')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('/theme switches the theme and the accent at once; Escape closes the card', async () => {
  const p = await chat()
  await box(p).fill('/the')
  await list(p).getByRole('option', { name: /\/theme/, selected: true }).waitFor()
  await box(p).press('Enter')
  const card = p.locator('.vcard')
  // The accent swatches are Appearance's (accent.ts), in every theme; with none chosen the theme's own is on.
  const accents = card.getByRole('radiogroup', { name: 'Accent' })
  const swatches = () => accents.getByRole('radio').allTextContents()
  const on = () => accents.locator('[aria-checked=true]').textContent()
  expect(await swatches()).toEqual(['Blurple', 'Cyan', 'Pink', 'Green', 'Violet', 'White'])
  expect(await on()).toBe('Cyan')
  await card.getByRole('radio', { name: 'Dark' }).click()
  expect(await p.evaluate(() => [document.documentElement.dataset['theme'], localStorage.getItem('theme')])).toEqual(['dark', 'dark'])
  expect(await swatches()).toEqual(['Blurple', 'Cyan', 'Pink', 'Green', 'Violet', 'White'])
  expect(await on()).toBe('Blurple')
  await accents.getByRole('radio', { name: 'Green' }).click()
  expect(await p.evaluate(() => localStorage.getItem('accentColour'))).toBe('green')
  // A colour of his own shows last, on, as Custom.
  await p.evaluate(() => localStorage.setItem('accentColour', '#123456'))
  await card.getByRole('button', { name: 'Close' }).click()
  await box(p).fill('/theme')
  await box(p).press('Enter')
  expect(await swatches()).toEqual(['Blurple', 'Cyan', 'Pink', 'Green', 'Violet', 'White', 'Custom'])
  expect(await on()).toBe('Custom')
  await card.getByRole('radio', { name: 'Vocorum' }).click()
  await card.getByRole('radio', { name: 'Pink' }).click()
  expect(await p.evaluate(() => [document.documentElement.dataset['theme'] ?? null, document.documentElement.dataset['accent'], localStorage.getItem('accentColour')])).toEqual([null, 'pink', 'pink'])
  await card.getByRole('radio', { name: 'Cyan' }).click()
  await p.keyboard.press('Escape')
  await expect.poll(() => card.count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('/status sets his status; /pins lists this chat’s pins and jumps to one', async () => {
  const p = await chat()
  await box(p).fill('/status')
  await box(p).press('Enter')
  await p.locator('.vcard').getByRole('radio', { name: 'Idle' }).click()
  // The card shows the hub's answer: his status as the hub now has it.
  await expect.poll(() => p.locator('.vcard').getByRole('radio', { name: 'Idle' }).getAttribute('aria-checked')).toBe('true')
  await p.locator('.vcard').getByRole('radio', { name: 'Online' }).click()
  await p.locator('.vcard').getByRole('button', { name: 'Close' }).click()
  await box(p).fill('/pins')
  await box(p).press('Enter')
  const pin = p.locator('.vcard .vcard-row', { hasText: 'Release checklist' })
  await pin.click()
  await p.locator('.message.highlight', { hasText: 'Release checklist' }).waitFor()
  expect(await p.locator('.vcard').count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('/search opens Search here; /settings opens the page picked; /mark-read reads the chat', async () => {
  const p = await chat()
  await box(p).fill('/search')
  await box(p).press('Enter')
  await p.getByRole('textbox', { name: 'Search messages' }).waitFor()
  await p.keyboard.press('Escape')
  // Words after a Vocorum command go to it, and nothing is sent.
  const sent = p.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`/channels/${f.demo.website.id}/messages`), { timeout: 1500 }).then(() => true, () => false)
  await box(p).fill('/theme og')
  await box(p).press('Enter')
  await p.locator('.vcard', { hasText: '/theme' }).waitFor()
  expect(await sent).toBe(false)
  expect(await box(p).inputValue()).toBe('')
  expect(await p.evaluate(() => document.documentElement.dataset['theme'])).toBe('dark')
  await p.locator('.vcard').getByRole('radio', { name: 'Vocorum' }).click()
  await p.locator('.vcard').getByRole('button', { name: 'Close' }).click()
  await p.keyboard.press('Escape')
  await box(p).fill('/settings')
  await box(p).press('Enter')
  await p.locator('.vcard').getByRole('button', { name: 'Appearance' }).click()
  await p.getByRole('heading', { name: 'Appearance' }).first().waitFor()
  await p.keyboard.press('Escape')
  await f.demo.website.send('Something new.')
  await box(p).fill('/mark-read')
  await box(p).press('Enter')
  await p.getByText('Marked as read').waitFor()
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  for (const size of ['desktop', 'phone'] as const)
    test.skipIf(!stills)(`stills: the list and two cards, ${size}, ${theme} theme`, async () => {
      const p = await chat(size, theme)
      await box(p).fill('/')
      await list(p).getByRole('option').first().waitFor()
      await still(p, `slash-list-${size}-${theme}`)
      await box(p).fill('/theme')
      await box(p).press('Enter')
      await p.locator('.vcard').waitFor()
      await still(p, `slash-theme-${size}-${theme}`)
      await p.locator('.vcard').getByRole('button', { name: 'Close' }).click()
      await box(p).fill('/pins')
      await box(p).press('Enter')
      await p.locator('.vcard .vcard-row').first().waitFor()
      await still(p, `slash-pins-${size}-${theme}`)
      for (const name of ['mute', 'notifications', 'remind']) {
        await p.locator('.vcard').getByRole('button', { name: 'Close' }).click()
        await box(p).fill(`/${name}`)
        await box(p).press('Enter')
        await p.locator('.vcard :is(.vcard-choices .button, .tab)').first().waitFor()
        await still(p, `slash-${name}-${size}-${theme}`)
      }
      await p.locator('.vcard').getByRole('button', { name: 'Close' }).click()
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await box(p).fill('/threads')
      await box(p).press('Enter')
      await p.locator('.vcard .vcard-row').first().waitFor()
      await still(p, `slash-threads-${size}-${theme}`)
      await p.locator('.vcard').getByRole('button', { name: 'Close' }).click()
      const other = f.demo.website.id
      await p.route(`**/client/channels/${f.demo.thread.id}/links`, (r) => r.fulfill({ json: { links: [{ id: other, kind: 'out', count: 1, last: other, messageId: other, messageChannelId: f.demo.thread.id }] } }))
      await f.go(p, `#/c/${f.demo.thread.id}`)
      await box(p).fill('/links')
      await box(p).press('Enter')
      await p.locator('.vcard .vcard-row').first().waitFor()
      await still(p, `slash-links-${size}-${theme}`)
      await p.locator('.vcard').getByRole('button', { name: 'Close' }).click()
      await fetch(`${f.origin}/hub/workspace/${f.demo.thread.id}/items/notes`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'text/markdown', 'x-ws-kind': 'doc', 'x-ws-title': encodeURIComponent('Release notes') }, body: '# Notes' })
      await box(p).fill('/workspace')
      await box(p).press('Enter')
      await p.locator('.vcard .vcard-row').first().waitFor()
      await still(p, `slash-workspace-${size}-${theme}`)
      await p.context().close()
    }, 90_000)

test.skipIf(!behaviour)('/mute in a chat whose server is muted says so, and Unmute never says more than it did', async () => {
  const p = await chat(), card = p.locator('.vcard'), guild = f.demo.website.guild.id
  const put = (until: number | null) => p.evaluate(({ guild, until }) => fetch(`/client/notifications/${guild}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ muted_until: until }) }).then((r) => r.status), { guild, until })
  const mute = async () => { await box(p).fill('/mute'); await box(p).press('Enter') }
  try {
    expect(await put(Date.now() + 3_600_000)).toBeLessThan(300)
    await mute()
    await card.getByText('Server muted.').waitFor()
    expect(await card.getByRole('button', { name: 'Unmute' }).count()).toBe(0)
    await card.getByRole('button', { name: 'For 1 hour' }).click()
    await mute()
    await card.getByRole('button', { name: 'Unmute' }).click()
    await p.getByText('Unmuted. Server muted.').waitFor()
  } finally { await put(null) }
}, 60_000)

test.skipIf(!behaviour)('/mute mutes this chat and says until when, then offers Unmute; /notifications sets its level', async () => {
  const p = await chat()
  const card = p.locator('.vcard')
  await box(p).fill('/mute')
  await box(p).press('Enter')
  await card.getByRole('button', { name: 'For 1 hour' }).click()
  await p.getByText(/^Muted until \d{2}:\d{2}/).waitFor()
  await expect.poll(() => p.evaluate((id) => fetch('/client/state').then((r) => r.json()).then((s) => s.notifications?.settings?.[id]?.muted_until ?? null), f.demo.website.id)).toBeGreaterThan(Date.now())
  await box(p).fill('/mute')
  await box(p).press('Enter')
  await card.getByRole('button', { name: 'Unmute' }).click()
  await p.getByText('Unmuted').waitFor()
  await box(p).fill('/notifications')
  await box(p).press('Enter')
  expect(await card.getByRole('radio', { checked: true }).innerText()).toMatch(/^Default \(/)
  await card.getByRole('radio', { name: 'Nothing' }).click()
  await expect.poll(() => card.getByRole('radio', { checked: true }).innerText()).toBe('Nothing')
  await expect.poll(() => p.evaluate((id) => fetch('/client/state').then((r) => r.json()).then((s) => s.notifications?.settings?.[id]?.level ?? null), f.demo.website.id)).toBe('nothing')
  await card.getByRole('radio', { name: /^Default/ }).click()
  await expect.poll(() => p.evaluate((id) => fetch('/client/state').then((r) => r.json()).then((s) => s.notifications?.settings?.[id]?.level ?? null), f.demo.website.id)).toBe(null)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('/remind sets a reminder; /threads lists threads and opens one; /members, /scheduled and /shortcuts open their page', async () => {
  const p = await chat()
  const card = p.locator('.vcard')
  await box(p).fill('/remind')
  await box(p).press('Enter')
  await card.getByRole('button', { name: /^In 1 Hour/ }).click()
  await p.getByText(/^Reminder set for /).waitFor()
  // Threads: the kimaki channel has the demo's thread.
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await box(p).fill('/threads')
  await box(p).press('Enter')
  const row = card.locator('.vcard-row').first()
  await row.waitFor()
  const name = await row.locator('.vcard-text').innerText()
  await row.click()
  await expect.poll(() => p.locator('.chat-header, .split-header').allInnerTexts().then((t) => t.join(' '))).toContain(name)
  await f.go(p, `#/c/${f.demo.website.id}`)
  await box(p).fill('/members')
  await box(p).press('Enter')
  await p.locator('.side-panel .member').first().waitFor()
  await box(p).fill('/scheduled')
  await box(p).press('Enter')
  await p.locator('.side-panel', { hasText: /Scheduled/ }).first().waitFor()
  await box(p).fill('/shortcuts')
  await box(p).press('Enter')
  await p.getByRole('dialog', { name: /Keyboard Shortcuts/i }).waitFor()
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('/links in a thread lists its linked sessions with how each is doing; a tap opens one', async () => {
  const p = await chat()
  // The hub's links for the demo thread: one session, in the kimaki channel's other thread or itself.
  const other = f.demo.website.id
  await p.route(`**/client/channels/${f.demo.thread.id}/links`, (r) => r.fulfill({ json: { links: [{ id: other, kind: 'out', count: 1, last: other, messageId: other, messageChannelId: f.demo.thread.id }] } }))
  // Outside a thread it is not offered.
  await box(p).fill('/')
  await list(p).getByRole('option').first().waitFor()
  expect(await names(p)).not.toContain('/links')
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await box(p).fill('/links')
  await box(p).press('Enter')
  const row = p.locator('.vcard .vcard-row').first()
  await row.waitFor()
  expect(await row.locator('.vcard-text').innerText()).toBe('website')
  await row.click()
  await p.locator('.chat-header', { hasText: 'website' }).first().waitFor()
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('/workspace in a thread lists what its agent published, newest first, and opens one in the Workspace', async () => {
  const put = (id: string, kind: string, title: string, body: string, type: string) =>
    fetch(`${f.origin}/hub/workspace/${f.demo.thread.id}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': type, 'x-ws-kind': kind, 'x-ws-title': encodeURIComponent(title) }, body }).then((r) => r.status)
  expect(await put('notes', 'doc', 'Release notes', '# Notes', 'text/markdown')).toBeLessThan(300)
  expect(await put('dash', 'html', 'Build dashboard', '<!doctype html><title>Dash</title><p>ok', 'text/html')).toBeLessThan(300)
  const p = await chat()
  // Outside a thread it is not offered.
  await box(p).fill('/')
  await list(p).getByRole('option').first().waitFor()
  expect(await names(p)).not.toContain('/workspace')
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await box(p).fill('/workspace')
  await box(p).press('Enter')
  const rows = p.locator('.vcard .vcard-row')
  await rows.first().waitFor()
  expect(await rows.locator('.vcard-text').allInnerTexts()).toEqual(['Build dashboard', 'Release notes'])
  expect(await rows.locator('.vcard-meta').allInnerTexts()).toEqual(['Page · v1', 'Document · v1'])
  await rows.nth(1).click()
  await expect.poll(() => p.evaluate(() => location.hash)).toContain('w=notes')
  await p.context().close()
}, 60_000)

for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!behaviour)(`a card's row holds its icon, words and time on one line, in the middle of what is pressed, ${size}`, async () => {
    const p = await chat(size)
    const row = p.locator('.vcard .vcard-row').first()
    const seen: Record<string, number> = {}
    for (const [name, at] of [['pins', f.demo.website.id], ['threads', f.demo.kimaki.id]] as const) {
      await f.go(p, `#/c/${at}`)
      await box(p).fill(`/${name}`)
      await box(p).press('Enter')
      await p.locator('.vcard', { hasText: `/${name}` }).locator('.vcard-row').first().waitFor()
      const off = await row.evaluate((el) => {
        const middle = (n: Element) => { const b = n.getBoundingClientRect(); return b.top + b.height / 2 }
        return { height: el.getBoundingClientRect().height, off: [...el.children].map((n) => Math.abs(middle(n) - middle(el))) }
      })
      seen[name] = Math.max(...off.off)
      if (size === 'phone') expect.soft(off.height, name).toBeGreaterThanOrEqual(44)
    }
    for (const [name, off] of Object.entries(seen)) expect.soft(off, name).toBeLessThanOrEqual(1)
    await p.context().close()
  }, 60_000)

for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!behaviour)(`a card higher than the place over the message box scrolls under its own head, ${size}`, async () => {
    const p = await chat(size)
    try {
      await p.route('**/client/devices/pair', (r) => r.fulfill({ json: { id: 'a', places: 1, taken: [], code: 'ABC123', expires_at: Date.now() + 600_000, hub: { name: 'hub.example.test', short: 'hub' }, qr: `http://hub.example.test:47080/?code=ABC123&h=hub.example.test&p=47443&fp=${'ab'.repeat(32)}`, app_link: null } }))
      await box(p).fill('/add-device')
      await box(p).press('Enter')
      const card = p.locator('.vcard'), last = card.getByText('invite them instead')
      // In sight and with nothing over it.
      const seen = (of: Locator) => of.evaluate((el) => { const r = el.getBoundingClientRect(), at = document.elementFromPoint(r.x + r.width / 2, r.bottom - 2); return r.top >= 0 && at !== null && (at === el || el.contains(at)) })
      const both = async (when: string) => { for (const one of [card.getByRole('button', { name: 'Close' }), box(p)]) await expect.poll(() => seen(one), { message: when }).toBe(true) }
      await card.getByText('Waiting for the device').waitFor()
      await both('as it comes')
      await card.getByRole('button', { name: 'Advanced setup' }).click()
      await last.waitFor()
      await both('unfolded')
      await last.scrollIntoViewIfNeeded()
      await expect.poll(() => seen(last)).toBe(true)
      await both('at its end')
    } finally { await p.context().close() }
  }, 60_000)
