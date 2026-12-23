// Sizes against Discord's own: no measured control or text style here is drawn larger than
// Discord's. Each limit names its row in the parity size table of 6 Dec 2026 (Discord's desktop
// stylesheets at default density; its iPhone app captured at 440x956 pt, 1pt = 1 CSS px, cited
// as crawl/shot). A computer at 1440x900, a phone at 390x844 with touch.
// Needs `pnpm build:web` and a Playwright Chromium.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath) && fs.existsSync(path.join(webDir, 'index.html'))

// Discord's values, by table row. Rows tagged "cap" are measured on Discord's desktop screen
// (size-desktop-captures.md: capture file, then its pixel box there).
const DISCORD = {
  desktop: {
    buttonSmall: { height: 32, size: 14, line: 18, weight: 500 }, // H9 / S26 .sizeSmall_9OQtot
    buttonMedium: { height: 40, size: 16, line: 18, weight: 500 }, // H10 / S27 .sizeMedium_9OQtot
    dialog: { width: 442, head: [16, 24, 0, 24], bodyTop: 8, bodySides: 24, foot: [16, 24, 16, 24] }, // H26, P10-P12
    tooltip: { height: 34, size: 14, line: 16, weight: 500 }, // H30, P22, S25 .tooltip_3_v8qp: 16 + 2x8 inside its 1px edge (captures e-04, h-04: 34)
    menuItem: { height: 34, size: 14, line: 18, weight: 500 }, // H8, S23 .labelContainer_M3qk4j
    suggestRow: { height: 32, size: 14, line: 16, weight: 500, radius: 3, popupRadius: 5 }, // H23, S40, R22
    messageRight: 16, // P4 .wrapper_2i8Bfm padding-inline-end
    headerTitle: { size: 16, line: 20, weight: 500 }, // S18 .container_ybUK7Z; weight cap 02-text-channel
    topic: { size: 14 }, // cap 02-text-channel (588,46)-(1165,70)
    channel: { size: 16, weight: 500 }, // cap e-01 channel rows
    category: { size: 14 }, // cap e-01 (95,306)-(190,326), sentence case
    memberGroup: { size: 14 }, // cap e-01 (1343,100)-(1410,122)
    settingsTitle: { size: 16, weight: 500 }, // cap us-02 (369,54)-(475,76)
    settingsHeading: { size: 24 }, // cap us-02 (577,155)-(860,185), us-13
    settingsLabel: { size: 16, weight: 500 }, // cap us-02, us-13 row labels
    settingsNote: { size: 14, weight: 400 }, // cap us-02 (577,244)-(1270,262)
    settingsNavRow: { width: 220, height: 36, size: 16, line: 20, weight: 500, radius: 8 }, // settings-nav.md 2, cap B/2 (18,139)-(237,174)
    settingsNavHead: { size: 14, line: 18, weight: 500 }, // settings-nav.md 3, cap B/2 "Billing"
    settingsSubRow: { height: 20, size: 16, line: 20, weight: 400 }, // settings-nav.md 4, cap B/2 pitch 36
    settingsSearch: { height: 40, radius: 8 }, // settings-nav.md 1: cap B/2 (18,87)-(237,126)
    modalTitle: { size: 20, weight: 600 }, // cap 2026-11-25/d-01 (583,242)-(725,268)
    dmRow: { height: 42, size: 16, weight: 400 }, // cap i-02 (89,432)-(374,473); name i-01 (140,310)-(180,332)
    threadCard: { height: 56, radius: 4 }, // cap 02-text-channel (455,326)-(952,381)
    switcherRow: { height: 34, radius: 4, size: 16, weight: 400 }, // cap 2026-11-25/g-05 (481,438)-(1119,471); names (515,444)-(640,500)
    dayDivider: { size: 12, weight: 600 }, // cap 02-text-channel (797,251)-(899,261)
    panel: { height: 58, name: 16 }, // As tall as the message box beside it (Xipz, 22 Dec); Discord's is 56, H15 .container_g6VwXp; name cap e-01 (16 on screen)
  },
  phone: {
    headerTitle: { size: 18 }, // 2130/002, chat header title 18 bold
    headerSub: { size: 13 }, // 2130/002, "2 Online": 40.7pt across, 13 in our type
    back: 40, // 2130/002, back button 40x40 (tree)
    search: 32, // 2130/002, header search 32x32 (tree)
    sheetTop: 24, // 1943/006, message sheet top corners
    sheetRow: { height: 56, size: 16, weight: 500 }, // 1943/006, "Edit Message" 16 medium
    caption: { size: 14, line: 18 }, // 1943/006, "Double tap a message to…"
    messageRight: 16, // 2130/002, text ends x 424 of 440
    emoji: { row: 41, glyph: 33, perRow: 10 }, // 2130/007, emoji picker: rows of 41, a 33pt emoji, ten across
  },
}

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
let origin: string
let cookie: string
let channel: string
let owner: Awaited<ReturnType<typeof pairedDevice>>

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  origin = `http://localhost:${hub.port}`
  owner = await pairedDevice(hub, 'Sizes')
  cookie = owner.cookie!
  channel = demo.website.id
  // A thread card (on its starting message) and a direct message, for their rows.
  const start = await demo.website.send('The gate by the station needs a new latch.')
  await demo.website.threads.create({ name: 'Order the latch', startMessage: start.id })
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'robin' } })
  const dm = await owner.json('/client/dms', { method: 'POST', json: { user_id: invite.user.id } })
  await owner.json(`/client/channels/${dm.id}/messages`, { method: 'POST', json: { content: 'The latch is ordered.' } })
  await demo.website.send('The footbridge survey is done. The map is in the notes, and the gate by the station needs a new latch before Friday.')
  browser = await chromium.launch({ executablePath })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

async function open(phone: boolean, at = channel): Promise<Page> {
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, ...(phone ? { deviceScaleFactor: 3, isMobile: true, hasTouch: true } : {}), serviceWorkers: 'block', reducedMotion: 'reduce' })
  const i = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, i), value: cookie.slice(i + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const p = await ctx.newPage()
  p.setDefaultTimeout(10_000)
  await visit(p, `${origin}/#/c/${at}`)
  await p.locator('.messages .message').last().waitFor()
  await p.evaluate(() => document.fonts.ready)
  return p
}

// An element's box and its type, as drawn.
const measure = (p: Page, selector: string) => p.locator(selector).locator('visible=true').first().evaluate((el) => {
  const r = el.getBoundingClientRect(), s = getComputedStyle(el)
  const px = (v: string) => (v === 'normal' ? NaN : parseFloat(v))
  return {
    width: r.width, height: r.height, size: px(s.fontSize), line: px(s.lineHeight), weight: Number(s.fontWeight),
    pad: [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft].map(px),
    radius: px(s.borderTopLeftRadius),
  }
})
// Each value no larger than Discord's (half a pixel for rounding).
function atMost(failures: string[], what: string, ours: number, discord: number) {
  if (!(ours <= discord + 0.5)) failures.push(`${what}: ${ours} > Discord's ${discord}`)
}

test.skipIf(!ready)("a computer: buttons, dialogs, the tooltip, menus, the autocomplete, the header, lists, settings and the message's end are no larger than Discord's", async () => {
  const p = await open(false)
  const d = DISCORD.desktop
  const off: string[] = []
  try {
    const message = await measure(p, '.messages .message:not(.system)')
    atMost(off, 'message right padding (P4)', message.pad[1]!, d.messageRight)

    const title = await measure(p, '.chat-header .chat-title')
    atMost(off, 'header title size (S18)', title.size, d.headerTitle.size)
    atMost(off, 'header title line (S18)', title.line, d.headerTitle.line)

    // A tooltip over a header tool with a one-line name (a long one wraps at 190px, as Discord's: below).
    await p.locator('.chat-header .chat-actions .icon-button[title="Members"], .chat-header .chat-actions .icon-button[title="Threads"]').locator('visible=true').first().hover()
    await p.locator('.tip').waitFor()
    const tip = await measure(p, '.tip')
    atMost(off, 'tooltip height (H30)', tip.height, d.tooltip.height)
    atMost(off, 'tooltip size (S25)', tip.size, d.tooltip.size)
    atMost(off, 'tooltip line (S25)', tip.line, d.tooltip.line)
    atMost(off, 'tooltip weight (S25)', tip.weight, d.tooltip.weight)
    await p.mouse.move(700, 450)
    await p.locator('.tip').waitFor({ state: 'detached' })
    // A long label wraps at Discord's 190px, the box included, padding 8px 12px inside the 1px edge.
    const tool = p.locator('.chat-header .chat-actions .icon-button').locator('visible=true').first()
    await tool.evaluate((el) => { el.setAttribute('title', 'Notification settings for this channel and every thread in it'); delete (el as HTMLElement).dataset['tip'] })
    await tool.hover()
    await p.locator('.tip').waitFor()
    const long = await p.locator('.tip').evaluate((el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return { w: Math.round(r.width), h: Math.round(r.height), text: el.textContent } })
    expect(long.text).toBe('Notification settings for this channel and every thread in it')
    expect(long.w).toBeLessThanOrEqual(190)
    expect(long.h).toBeGreaterThan(40)
    if (process.env['TIP_SHOTS']) for (const theme of ['vocorum', 'dark']) {
      await p.evaluate((t) => { if (t === 'dark') document.documentElement.dataset['theme'] = 'dark'; else delete document.documentElement.dataset['theme'] }, theme)
      await p.waitForTimeout(200)
      const b = (await p.locator('.tip').boundingBox())!
      await p.screenshot({ path: `${process.env['TIP_SHOTS']}/tooltip-${theme}.png`, clip: { x: b.x - 40, y: b.y - 10, width: b.width + 80, height: b.height + 60 } })
    }
    await p.evaluate(() => { delete document.documentElement.dataset['theme'] })
    await p.mouse.move(700, 450)

    // A message's menu.
    await p.locator('.messages .message:not(.system) .markdown').last().click({ button: 'right' })
    const item = p.getByRole('menuitem', { name: 'Forward' })
    await item.waitFor()
    // H8 is a label row: 8 (P9) around an 18 line. A row with a glyph keeps the 8 round that.
    const row = await item.evaluate((el) => {
      const r = el.getBoundingClientRect(), s = getComputedStyle(el), icon = el.querySelector(':scope > svg')?.getBoundingClientRect().height ?? 0
      return { height: r.height, icon, size: parseFloat(s.fontSize), line: parseFloat(s.lineHeight), weight: Number(s.fontWeight) }
    })
    atMost(off, 'menu item height (H8, P9)', row.height, Math.max(d.menuItem.height, row.icon + 16))
    atMost(off, 'menu item size (S23)', row.size, d.menuItem.size)
    atMost(off, 'menu item line (S23)', row.line, d.menuItem.line)
    atMost(off, 'menu item weight (S23)', row.weight, d.menuItem.weight)

    // A dialog: Forward To, and its buttons.
    await item.click()
    await p.getByRole('dialog', { name: 'Forward To' }).waitFor()
    const modal = await measure(p, '.modal')
    const forwardTitle = await measure(p, '.modal .modal-header h2')
    atMost(off, 'dialog width (H26)', modal.width, d.dialog.width)
    const head = await measure(p, '.modal .modal-header')
    head.pad.forEach((v, i) => atMost(off, `dialog header padding ${i} (P10)`, v, d.dialog.head[i]!))
    const body = await measure(p, '.modal .modal-body')
    atMost(off, 'dialog body top (P11)', body.pad[0]!, d.dialog.bodyTop)
    atMost(off, 'dialog body right (P11)', body.pad[1]!, d.dialog.bodySides)
    atMost(off, 'dialog body left (P11)', body.pad[3]!, d.dialog.bodySides)
    const foot = await measure(p, '.modal .modal-footer')
    foot.pad.forEach((v, i) => atMost(off, `dialog footer padding ${i} (P12)`, v, d.dialog.foot[i]!))
    const buttons = await p.locator('.modal .modal-footer .button').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return { medium: el.classList.contains('medium'), height: r.height, size: parseFloat(s.fontSize), line: parseFloat(s.lineHeight), weight: Number(s.fontWeight) } }))
    expect(buttons.length).toBeGreaterThan(0)
    for (const b of buttons) {
      const want = b.medium ? d.buttonMedium : d.buttonSmall
      const id = b.medium ? 'H10/S27' : 'H9/S26'
      atMost(off, `button height (${id})`, b.height, want.height)
      atMost(off, `button size (${id})`, b.size, want.size)
      atMost(off, `button line (${id})`, b.line, want.line)
      atMost(off, `button weight (${id})`, b.weight, want.weight)
    }
    await p.keyboard.press('Escape')
    await p.locator('.modal').waitFor({ state: 'detached' })

    // The # list.
    await p.locator('.composer textarea').fill('#web')
    await p.locator('.palette.suggest .slash-item').first().waitFor()
    const popup = await measure(p, '.palette.suggest')
    atMost(off, 'autocomplete corners (R22)', popup.radius, d.suggestRow.popupRadius)
    const suggest = await measure(p, '.palette.suggest .slash-item')
    atMost(off, 'autocomplete row height (H23)', suggest.height, d.suggestRow.height)
    atMost(off, 'autocomplete row size (S40)', suggest.size, d.suggestRow.size)
    atMost(off, 'autocomplete row line (S40)', suggest.line, d.suggestRow.line)
    atMost(off, 'autocomplete row weight (S40)', suggest.weight, d.suggestRow.weight)
    atMost(off, 'autocomplete row corners (R22)', suggest.radius, d.suggestRow.radius)
    const name = await measure(p, '.palette.suggest .slash-name')
    atMost(off, 'autocomplete name weight (S40)', name.weight, d.suggestRow.weight)
    await p.locator('.composer textarea').fill('')

    // Measured on Discord's screen (size-desktop-captures.md).
    atMost(off, 'header title weight (cap 02-text-channel)', title.weight, d.headerTitle.weight)
    const topic = await p.locator('.chat-header .chat-sub').evaluateAll((els) => els.filter((el) => el.getClientRects().length).map((el) => parseFloat(getComputedStyle(el).fontSize)))
    for (const size of topic) atMost(off, 'topic size (cap 02-text-channel)', size, d.topic.size)
    const channelRow = await measure(p, '.channel-list .channel:not(.unread):not(.dm-row) .channel-name')
    atMost(off, 'channel name size (cap e-01)', channelRow.size, d.channel.size)
    atMost(off, 'channel name weight (cap e-01)', channelRow.weight, d.channel.weight)
    const category = await measure(p, '.channel-list .category-name')
    atMost(off, 'category size (cap e-01)', category.size, d.category.size)
    const cased = await p.locator('.channel-list .category-name').locator('visible=true').first().evaluate((el) => getComputedStyle(el).textTransform)
    if (cased !== 'none') off.push(`category case (cap e-01): text-transform ${cased}, Discord's is sentence case`)
    const day = await measure(p, '.day-divider')
    atMost(off, 'date divider size (cap 02-text-channel)', day.size, d.dayDivider.size)
    atMost(off, 'date divider weight (cap 02-text-channel)', day.weight, d.dayDivider.weight)
    const card = await measure(p, '.thread-card')
    atMost(off, 'thread card height (cap 02-text-channel)', card.height, d.threadCard.height)
    atMost(off, 'thread card corners (cap 02-text-channel)', card.radius, d.threadCard.radius)
    const panel = await measure(p, '.user-panel')
    atMost(off, 'user panel height (H15)', panel.height, d.panel.height)
    const panelName = await measure(p, '.user-panel-name')
    atMost(off, 'user panel name size (cap e-01)', panelName.size, d.panel.name)

    // The member list's group header.
    await p.locator('.chat-header [aria-label="Members"]').click()
    await p.locator('.side-panel .panel-section').locator('visible=true').first().waitFor()
    const group = await measure(p, '.side-panel .panel-section')
    atMost(off, 'member group header size (cap e-01)', group.size, d.memberGroup.size)
    await p.locator('.chat-header [aria-label="Members"]').click()

    // The quick switcher.
    await p.locator('.composer textarea').focus()
    await p.keyboard.press('Control+k')
    await p.locator('.switcher-item').first().waitFor()
    const switcher = await measure(p, '.switcher-item')
    atMost(off, 'quick switcher row height (cap g-05)', switcher.height, d.switcherRow.height)
    atMost(off, 'quick switcher row corners (cap g-05)', switcher.radius, d.switcherRow.radius)
    const switcherName = await measure(p, '.switcher-item:not(.unread)')
    atMost(off, 'quick switcher row name size (cap g-05)', switcherName.size, d.switcherRow.size)
    atMost(off, 'quick switcher row name weight (cap g-05)', switcherName.weight, d.switcherRow.weight)
    await p.keyboard.press('Escape')
    await p.locator('.switcher').waitFor({ state: 'detached' })

    // A dialog's title (Forward To, measured while it was open above).
    atMost(off, 'dialog title size (cap d-01)', forwardTitle.size, d.modalTitle.size)
    atMost(off, 'dialog title weight (cap d-01)', forwardTitle.weight, d.modalTitle.weight)

    // User settings.
    await p.getByRole('button', { name: 'Settings', exact: true }).click()
    await p.getByRole('button', { name: 'User settings' }).click()
    await p.locator('.settings-layer.dialog .settings-group').first().waitFor()
    const settingsTitle = await measure(p, '.settings-head h2')
    atMost(off, 'settings title size (cap us-02)', settingsTitle.size, d.settingsTitle.size)
    atMost(off, 'settings title weight (cap us-02)', settingsTitle.weight, d.settingsTitle.weight)
    const heading = await measure(p, '.settings-layer.dialog .settings-group > .settings-heading')
    atMost(off, 'settings section heading size (cap us-02)', heading.size, d.settingsHeading.size)
    const label = await measure(p, '.settings-layer.dialog .settings-label')
    atMost(off, 'settings row label size (cap us-02)', label.size, d.settingsLabel.size)
    atMost(off, 'settings row label weight (cap us-02)', label.weight, d.settingsLabel.weight)
    const note = await measure(p, '.settings-layer.dialog .settings-item-note')
    atMost(off, 'settings description size (cap us-02)', note.size, d.settingsNote.size)
    atMost(off, 'settings description weight (cap us-02)', note.weight, d.settingsNote.weight)
    // The nav: its rows, a group's heading, the open page's sections and the search (settings-nav.md).
    const navRow = await measure(p, '.settings-layer.dialog .settings-nav-item')
    for (const k of ['width', 'height', 'size', 'line', 'weight', 'radius'] as const) atMost(off, `settings nav row ${k} (settings-nav.md 2)`, navRow[k], d.settingsNavRow[k])
    const navHead = await measure(p, '.settings-layer.dialog .settings-nav-head')
    for (const k of ['size', 'line', 'weight'] as const) atMost(off, `settings nav heading ${k} (settings-nav.md 3)`, navHead[k], d.settingsNavHead[k])
    await p.locator('.settings-layer.dialog .settings-nav-item', { hasText: /^Appearance$/ }).click()
    const subRow = await measure(p, '.settings-layer.dialog .settings-subnav-item')
    for (const k of ['height', 'size', 'line', 'weight'] as const) atMost(off, `settings section row ${k} (settings-nav.md 4)`, subRow[k], d.settingsSubRow[k])
    const search = await measure(p, '.settings-layer.dialog .settings-search')
    for (const k of ['height', 'radius'] as const) atMost(off, `settings search ${k} (settings-nav.md 1)`, search[k], d.settingsSearch[k])
    await p.keyboard.press('Escape')
    await p.locator('.settings-layer').waitFor({ state: 'detached' })

    // A direct message's row.
    await p.locator('.rail-item[aria-label="Direct messages"]').click()
    await p.locator('.dm-list .dm-row').first().waitFor()
    const dmRow = await measure(p, '.dm-list .dm-row:not(.unread)')
    atMost(off, 'DM row height (cap i-02)', dmRow.height, d.dmRow.height)
    const dmName = await measure(p, '.dm-list .dm-row:not(.unread) .channel-name')
    atMost(off, 'DM row name size (cap i-01)', dmName.size, d.dmRow.size)
    atMost(off, 'DM row name weight (cap i-01)', dmName.weight, d.dmRow.weight)
    expect(off).toEqual([])
  } finally {
    await p.context().close()
  }
}, 90_000)

test.skipIf(!ready)("a phone: the chat header, a message's end and the message sheet are no larger than Discord's iPhone app", async () => {
  // A thread, so the header has its sub-line (the parent channel).
  const p = await open(true, demo.thread.id)
  const d = DISCORD.phone
  const off: string[] = []
  try {
    const message = await measure(p, '.messages .message:not(.system)')
    atMost(off, 'message right padding (2130/002)', message.pad[1]!, d.messageRight)
    const title = await measure(p, '.chat-header .chat-title')
    atMost(off, 'header title size (2130/002)', title.size, d.headerTitle.size)
    const sub = await measure(p, '.chat-header .chat-sub')
    atMost(off, 'header sub-line size (2130/002)', sub.size, d.headerSub.size)
    // The back and search boxes are Discord's; each still answers a 44pt touch around it.
    for (const [selector, want] of [['.chat-header .icon-button.menu', d.back], ['.chat-header .chat-actions .icon-button', d.search]] as const) {
      const box = await measure(p, selector)
      atMost(off, `${selector} width (2130/002)`, box.width, want)
      atMost(off, `${selector} height (2130/002)`, box.height, want)
      const reach = await p.locator(selector).locator('visible=true').first().evaluate((el) => {
        const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, half = 22 - 0.5
        return [[x, y - half], [x, y + half], [x - half, y], [x + half, y]].every(([px, py]) => el.contains(document.elementFromPoint(px!, py!)))
      })
      if (!reach) off.push(`${selector}: its touch target is under 44`)
    }

    // The message sheet, held open.
    const cdp = await p.context().newCDPSession(p)
    const b = (await p.locator('.messages .message').last().boundingBox())!
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + 16 }] })
    await p.locator('.sheet-layer.phone .sheet').waitFor()
    await p.waitForTimeout(100)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await p.waitForTimeout(500)
    const sheet = await measure(p, '.sheet-layer.phone .sheet')
    atMost(off, 'sheet top corners (1943/006)', sheet.radius, d.sheetTop)
    const row = await measure(p, '.sheet-layer.phone .sheet-item')
    atMost(off, 'sheet row height (1943/006)', row.height, d.sheetRow.height)
    atMost(off, 'sheet row size (1943/006)', row.size, d.sheetRow.size)
    atMost(off, 'sheet row weight (1943/006)', row.weight, d.sheetRow.weight)
    const caption = await measure(p, '.sheet-layer.phone .sheet-double-tap')
    atMost(off, 'sheet caption size (1943/006)', caption.size, d.caption.size)
    atMost(off, 'sheet caption line (1943/006)', caption.line, d.caption.line)
    // The emoji picker, from the box's emoji button.
    await p.keyboard.press('Escape')
    await p.locator('.sheet-layer.phone').waitFor({ state: 'detached' })
    await p.getByRole('button', { name: 'Emoji', exact: true }).tap()
    await p.locator('.emoji-drawer .emoji-cell').nth(10).waitFor()
    const grid = await p.locator('.emoji-drawer .emoji-cell').evaluateAll((all) => { const r = all.slice(0, 11).map((e) => e.getBoundingClientRect()); const img = all[0]!.querySelector('img'); return { row: r[10]!.y - r[0]!.y, perRow: r.filter((x) => x.y === r[0]!.y).length, glyph: img ? img.getBoundingClientRect().width : parseFloat(getComputedStyle(all[0]!).fontSize) } })
    atMost(off, 'emoji row (2130/007)', grid.row, d.emoji.row)
    atMost(off, 'emoji glyph (2130/007)', grid.glyph, d.emoji.glyph)
    if (grid.perRow !== d.emoji.perRow) off.push(`emoji per row ${grid.perRow}, Discord's ${d.emoji.perRow} (2130/007)`)
    expect(off).toEqual([])
  } finally {
    await p.context().close()
  }
}, 90_000)
