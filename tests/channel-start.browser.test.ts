// The start of a channel on a computer, as Discord's desktop app: its glyph in a 68px disc (a lock on
// the # of a private channel), "Welcome to #name!" at 32/40 bold, the line under it at 16/20 (a
// private channel's says "private" in bold), Add members or roles and Edit Channel side by side for
// who may manage it, and for a private channel who can see it: its members' pictures overlapping,
// then each role let in as a pill in its colour, as many as fit on one line and "+N". Measured
// against his pair of the same channel at 1:1 (parity walk DESK-main-view-pair, 12 Dec 2026). A phone
// and an iPad keep Discord iOS's form, unchanged, in a browser and as the app.
// FOLD_SHOTS=before|after takes stills of the private channel at 1440x900 and 2560x1440, Vocorum and Dark.

import fs from 'node:fs'
import { generateSnowflake } from 'discord-digital-twin/src'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, MODES, ready, startFold, still, stills, type AppMode, type Fold } from './fold-kit.ts'
import { rewriteState, shownTexts } from './helpers.ts'

const VIEW = 1n << 10n
let f: Fold
let guildId = ''
let launch = ''
let crowded = ''
let botRoom = ''
let both = ''
let rowan = ''
let crew = ''
const CROWD = 30

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const twin = f.hub.twin
  guildId = f.hub.options.config.guildId
  rowan = await twin.createUser({ username: 'rowan', globalName: 'Rowan' })
  await twin.addGuildMember({ guildId, userId: rowan })
  crew = (await twin.createRole({ guildId, name: 'Night crew', color: 0xe67e22 })).id
  const roles = [crew, ...(await Promise.all(Array.from({ length: CROWD }, (_, i) => twin.createRole({ guildId, name: `Team ${i + 1}`, color: 0x3498db })))).map((r) => r.id)]
  // As Create Channel makes a private channel (CreateChannel.tsx): @everyone may not view it, then
  // whom it lets in. The overwrites are in place before the channel exists, as the hub's own route does.
  const make = async (name: string, letIn: Array<{ id: string; type: 0 | 1 }>) => {
    const id = String(BigInt(Date.now()) * 4194304n + BigInt(Math.floor(Math.random() * 4194304)))
    for (const o of [{ id: guildId, type: 0 as const, allow: '0', deny: String(VIEW) }, ...letIn.map((o) => ({ ...o, allow: String(VIEW), deny: '0' }))]) await f.hub.store.setOverwrite(id, o)
    f.hub.access.invalidate()
    await twin.simulateChannelCreate({ id, guildId, name, parentId: f.demo.kimaki.parentId, topic: 'Launch checklist and dates.' })
    // Enough to fill a window, so its start is read at the top of the messages, as in his pair.
    for (let i = 1; i <= 45; i++) await twin.simulateUserMessage({ channelId: id, userId: i % 2 ? f.owner : rowan, content: `Step ${i} of the plan.` })
    return id
  }
  launch = await make('launch-plans', [{ id: f.owner, type: 1 }, { id: rowan, type: 1 }, { id: crew, type: 0 }])
  crowded = await make('crowded-room', [{ id: rowan, type: 1 }, ...roles.map((id) => ({ id, type: 0 as const }))])

  // The imported channel grants the bot itself View, not its managed Administrator role. Its
  // username, nickname and the role name differ. Other administrators are not on the guest list.
  const bot = generateSnowflake(), role = generateSnowflake(), staff = generateSnowflake(), other = generateSnowflake()
  const admin = String(1n << 3n)
  await f.hub.community.structure(guildId, {
    roles: [
      { id: role, name: 'Release bot', color: 0xff0000, managed: true, permissions: admin },
      { id: staff, name: 'Moderators', permissions: admin },
      { id: other, name: 'Other app', managed: true, permissions: admin },
    ],
    members: [
      { user: { id: bot, username: 'porter', bot: true }, nick: 'Courier', roles: [staff, role] },
      { user: { id: generateSnowflake(), username: 'observer', bot: true }, roles: [other] },
    ],
    channels: [],
  })
  botRoom = await make('delivery', [{ id: bot, type: 1 }])
  both = await make('dispatch', [{ id: bot, type: 1 }, { id: role, type: 0 }, { id: crew, type: 0 }])
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

type Box = { left: number; top: number; width: number; height: number; right: number; bottom: number }
const box = (p: Page, selector: string): Promise<Box> => p.locator(selector).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom } })
const font = (p: Page, selector: string) => p.locator(selector).first().evaluate((el) => { const s = getComputedStyle(el); return [s.fontSize, s.lineHeight, s.fontWeight].join(' ') })
const open = async (p: Page, id: string) => {
  await f.go(p, `#/c/${id}`)
  await p.locator('.channel-start').waitFor()
  await p.locator('.day-divider').first().waitFor()
  await p.locator('.messages').evaluate((el) => el.scrollTo(0, 0))
  await p.waitForTimeout(300)
}
const near = (got: number, want: number, what: string) => expect(Math.abs(got - want), `${what}: ${got} for ${want}`).toBeLessThanOrEqual(1)

test.skipIf(!behaviour)("a private channel's start on a computer: Discord's sizes, its lock, both buttons and who can see it", async () => {
  const p = await f.page('desktop')
  await open(p, launch)
  const start = p.locator('.channel-start')
  // The disc and its glyph: 68, and the glyph's ink 38 across (a 50 box), the # with a lock at its top right.
  const disc = await box(p, '.channel-start .start-icon')
  near(disc.width, 68, 'disc'); near(disc.height, 68, 'disc')
  const glyph = await box(p, '.channel-start .start-icon svg')
  near(glyph.width, 50, 'glyph')
  near(glyph.left - disc.left, 9, 'glyph centred')
  // The list's lock glyph, the one icon for a private channel (icons.tsx hash-lock).
  const lock = await p.locator('.sidebar .hash-lock path').first().getAttribute('d')
  expect(lock).toBeTruthy()
  expect(await start.locator('.start-icon svg path').getAttribute('d')).toBe(lock)
  // 32 below the top of the messages.
  near(disc.top - (await box(p, '.messages')).top, 32, 'disc under the header')
  // The title and the line under it, and the gaps between the parts.
  expect(await font(p, '.channel-start h2')).toBe('32px 40px 800')
  expect(await font(p, '.channel-start p')).toBe('16px 20px 400')
  expect(await start.locator('h2').innerText()).toBe('Welcome to #launch-plans!')
  expect(await start.locator('p').innerText()).toBe('This is the start of the #launch-plans private channel. Launch checklist and dates.')
  expect(await start.locator('p b').innerText()).toBe('private')
  const title = await box(p, '.channel-start h2')
  const line = await box(p, '.channel-start p')
  near(title.top - disc.bottom, 8, 'disc to title')
  near(line.top - title.bottom, 8, 'title to line')
  // Add members or roles, then Edit Channel: 32 tall, 8 apart, 8px corners, 14px medium words.
  const buttons = await start.locator('.start-actions .button').evaluateAll((all) => all.map((b) => { const r = b.getBoundingClientRect(); const s = getComputedStyle(b); return { text: (b as HTMLElement).innerText.trim(), left: r.left, right: r.right, top: r.top, height: r.height, radius: s.borderTopLeftRadius, pad: s.paddingLeft, font: `${s.fontSize} ${s.fontWeight}`, icon: b.querySelector('svg')!.getBoundingClientRect().width } }))
  expect(buttons.map((b) => b.text)).toEqual(['Add members or roles', 'Edit Channel'])
  for (const b of buttons) expect([b.height, b.radius, b.pad, b.font, b.icon]).toEqual([32, '8px', '12px', '14px 500', 16])
  near(buttons[1]!.left - buttons[0]!.right, 8, 'between the buttons')
  near(buttons[0]!.top - line.bottom, 14, 'line to buttons')
  // Who can see it: the server's owner and Rowan as 24px pictures, each 6 over the one before, then
  // Night crew as a pill in its colour.
  const row = await box(p, '.start-who')
  near(row.top - (buttons[0]!.top + 32), 16, 'buttons to row')
  const faces = await start.locator('.start-who-member').evaluateAll((all) => all.map((m) => { const r = m.getBoundingClientRect(); return { name: m.getAttribute('aria-label'), left: r.left, size: r.width } }))
  expect(faces.map((m) => m.name)).toEqual([expect.any(String), 'Rowan'])
  for (const m of faces) expect(m.size).toBe(24)
  expect(faces[1]!.left - faces[0]!.left).toBe(18)
  const pill = await start.locator('.start-who-role').evaluate((el) => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return { text: (el as HTMLElement).innerText.trim() /* WebKit ends a block in a newline */, height: r.height, left: r.left, radius: s.borderTopLeftRadius, font: `${s.fontSize} ${s.fontWeight}`, dot: getComputedStyle(el.querySelector('i')!).backgroundColor } })
  expect(pill).toMatchObject({ text: 'Night crew', height: 26, radius: '6px', font: '12px 500', dot: 'rgb(230, 126, 34)' })
  near(pill.left - (faces[1]!.left + 24), 12, 'pictures to pill')
  expect(await start.locator('.start-who-more').count()).toBe(0)
  // The day under it: its line 30 below the row, as Discord's.
  const day = await p.locator('.day-divider').first().evaluate((el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 })
  near(day - row.bottom, 30, 'row to the day')
  // A picture says whose it is, on hover and on focus.
  await start.locator('.start-who-member').nth(1).hover()
  await expect.poll(() => p.locator('.tip').innerText().catch(() => '')).toBe('Rowan')
  // Add members or roles opens the channel's settings at its Permissions, where they are added.
  await start.getByRole('button', { name: 'Add members or roles' }).click()
  const layer = p.getByRole('dialog').or(p.locator('.settings-layer')).first()
  await p.locator('.settings-nav-item[aria-current="page"]', { hasText: 'Permissions' }).waitFor()
  await layer.getByRole('switch', { name: 'Private channel' }).waitFor()
  expect(await layer.getByRole('switch', { name: 'Private channel' }).getAttribute('aria-checked')).toBe('true')
  await p.keyboard.press('Escape')
  // Edit Channel opens them at their Overview.
  await start.getByRole('button', { name: 'Edit Channel' }).click()
  await p.locator('.settings-nav-item[aria-current="page"]', { hasText: 'Overview' }).waitFor()
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('a private channel shows the invited bot and its managed Administrator role once, without other administrators', async () => {
  const p = await f.page('desktop')
  try {
    await open(p, botRoom)
    const row = p.getByRole('group', { name: 'Who can see this channel' })
    const faces = row.locator('.start-who-member')
    expect(await faces.count()).toBe(2)
    expect(await faces.last().getAttribute('aria-label')).toBe('Courier')
    const pills = row.locator('.start-who-role')
    expect(await shownTexts(pills)).toEqual(['Release bot'])
    expect(await pills.locator('i').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(255, 0, 0)')
    await open(p, both)
    expect(await shownTexts(pills)).toEqual(['Release bot', 'Night crew'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a channel open to everyone: the # alone, no "private" and no row; both buttons for who may manage it, none for who may not', async () => {
  const p = await f.page('desktop')
  await open(p, f.demo.kimaki.id)
  const start = p.locator('.channel-start')
  expect(await start.locator('.start-icon svg path').getAttribute('d')).not.toBe(await p.locator('.sidebar .hash-lock path').first().getAttribute('d'))
  expect(await start.locator('p').innerText()).toBe('This is the start of the #kimaki channel. ~/code/kimaki')
  expect(await start.locator('p b').count()).toBe(0)
  expect(await start.locator('.start-who').count()).toBe(0)
  expect((await start.locator('.start-actions .button').allInnerTexts()).map((t) => t.trim())).toEqual(['Add members or roles', 'Edit Channel'])
  near((await box(p, '.channel-start .start-icon')).width, 68, 'disc')
  // Someone who may only read here sees neither. Verify the actual response
  // used on reload as well as the controls on the public and private channels.
  const permissions = String(VIEW | (1n << 16n))
  await rewriteState(p, state => ({ ...state, channels: state.channels.map(c => c.id === f.demo.kimaki.id || c.id === launch ? { ...c, permissions } : c) }))
  try {
    const loaded = p.waitForResponse(r => r.url().endsWith('/client/state') && r.ok())
    await p.reload()
    const body = await (await loaded).json()
    for (const id of [f.demo.kimaki.id, launch]) expect(body.channels).toContainEqual(expect.objectContaining({ id, permissions }))
    await open(p, f.demo.kimaki.id)
    expect(await start.locator('.start-actions .button').count()).toBe(0)
    await open(p, launch)
    expect(await start.locator('.start-actions .button').count()).toBe(0)
    // A private channel still says so, and who can see it.
    expect(await start.locator('p b').innerText()).toBe('private')
    expect(await start.locator('.start-who-member').count()).toBe(2)
  } finally {
    await p.unrouteAll({ behavior: 'wait' })
    await p.context().close()
  }
}, 90_000)

test.skipIf(!behaviour)('a long unbroken topic wraps inside the channel welcome in a narrow window', async () => {
  const p = await f.page({ width: 1024, height: 680 }, {}, { windows: true })
  const topic = `Weekly sailing notes.\n${'W'.repeat(140)}\nEnd of the note.`
  try {
    await rewriteState(p, state => ({ ...state, channels: state.channels.map(c => c.id === f.demo.kimaki.id ? { ...c, topic } : c) }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const intro = p.locator('.channel-start > p')
    expect(await intro.textContent()).toContain(topic)
    const fits = await intro.evaluate(async el => {
      await document.fonts.ready
      const box = el.getBoundingClientRect()
      const text = document.createRange()
      text.selectNodeContents(el)
      return [...text.getClientRects()].every(line => line.left >= box.left - 1 && line.right <= box.right + 1)
    })
    expect(fits).toBe(true)
    await p.locator('.channel-start .start-edit').click({ trial: true })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('who can see it stays on one line: as many as fit, then "+N" for the rest', async () => {
  const p = await f.page('desktop')
  await open(p, crowded)
  const row = p.locator('.start-who')
  const fits = await row.evaluate((el) => el.scrollWidth <= el.clientWidth)
  expect(fits).toBe(true)
  const shown = (await row.locator('.start-who-member').count()) + (await row.locator('.start-who-role').count())
  // The server's owner and Rowan, the crew and the teams.
  const all = 2 + 1 + CROWD
  expect(shown).toBeLessThan(all)
  expect(shown).toBeGreaterThan(5)
  expect(await row.locator('.start-who-more').innerText()).toBe(`+${all - shown}`)
  // Wider, more of them.
  await p.setViewportSize({ width: 2560, height: 1440 })
  await expect.poll(async () => (await row.locator('.start-who-role').count()) + 2).toBeGreaterThan(shown)
  expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await p.context().close()
}, 90_000)

// The start of #kimaki as Discord's iPhone app draws one (capture 008 of 5 Dec), on a phone (390x844) and an iPad
// (1376x1032): 12 in, a disc of 64, the title 17 under it, the line 8 under that, then the small link.
const TOUCH_START: Record<string, number[][]> = {
  phone: [[12, 0, 366, 185], [12, 0, 64, 64], [12, 81, 366, 30], [12, 119, 366, 20], [11, 156, 98, 18]],
  iPad: [[349, 0, 1015, 185], [349, 0, 64, 64], [349, 81, 1015, 30], [349, 119, 1015, 20], [348, 156, 98, 18]],
}
const PARTS = ['.channel-start', '.channel-start .start-icon', '.channel-start h2', '.channel-start > p', '.channel-start .start-edit']

for (const [name, size] of [['phone', { width: 390, height: 844 }], ['iPad', { width: 1376, height: 1032 }]] as const)
  for (const [mode, app] of MODES as ReadonlyArray<readonly [string, AppMode]>)
    test.skipIf(!behaviour)(`a ${name}'s start is Discord's there (as ${mode})`, async () => {
      const p = await f.page(size, {}, { touch: true, ...app })
      await open(p, f.demo.kimaki.id)
      const top = (await box(p, '.channel-start')).top
      const parts = await Promise.all(PARTS.map(async (s) => { const b = await box(p, s); return [Math.round(b.left), Math.round(b.top - top), Math.round(b.width), Math.round(b.height)] }))
      if (process.env['START_MEASURE']) fs.appendFileSync(process.env['START_MEASURE'], `${name} ${mode} ${JSON.stringify(parts)}\n`)
      else expect(parts).toEqual(TOUCH_START[name])
      // Add members or roles and who can see it are a computer's.
      await open(p, launch)
      expect(await p.locator('.channel-start .start-add').isVisible()).toBe(false)
      expect(await p.locator('.channel-start .start-who').isVisible()).toBe(false)
      await p.context().close()
    }, 90_000)

for (const theme of ['vocorum', 'dark'] as const)
  for (const size of [{ width: 1440, height: 900 }, { width: 2560, height: 1440 }])
    test.skipIf(!stills)(`stills: the start of a private channel, ${theme}, ${size.width}`, async () => {
      const p = await f.page(size, theme === 'dark' ? { theme } : {})
      await open(p, launch)
      await still(p, `start-${theme}-${size.width}`, p.locator('.channel-start'))
      if (size.width === 2560) {
        await open(p, botRoom)
        await still(p, `start-bot-${theme}`, p.locator('.channel-start'))
      }
      await p.context().close()
    }, 60_000)
