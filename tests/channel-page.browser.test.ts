// A channel's own page, as Discord's on a phone and an iPad: a tap on its name in the header opens
// it (Back; Search, Notifications, Edit and More; what the channel is; its topic; tabs). The tabs
// are Discord's: Members, Media, Pins, Threads, Links, Files; Members, Pins and Threads are the
// panels themselves, shown under the page's head, and Members opens with Invite Members and crowns
// the server's owner. One page for both: on a phone a drawer at the whole height over the chat, as
// Discord's iPhone app (members-drawer.browser.test.ts), full screen on a touch
// tablet. A computer's header keeps its own buttons.

import fs from 'node:fs'
import path from 'node:path'
import { AttachmentBuilder } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, MODES, ready, startFold, still, stills, type AppMode, type Fold } from './fold-kit.ts'
import { rewriteState, shownText, shownTexts } from './helpers.ts'

let f: Fold
let thread = ''

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Live deal board' })
  await f.hub.twin.simulateThreadMember({ channelId: t.id, userId: f.owner, joined: true })
  await t.send('First note.')
  thread = t.id
  const png = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
  await f.demo.kimaki.send({ content: 'The harbour at dawn', files: [new AttachmentBuilder(png, { name: 'harbour.png' })] })
  await f.demo.kimaki.send('The flamingo docs: https://example.com/flamingo')
  await f.demo.kimaki.send({ content: 'release notes', files: [new AttachmentBuilder(Buffer.from('notes'), { name: 'release-notes.pdf' })] })
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const box = (p: Page, selector: string) => p.locator(selector).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) } })

// Each test of a phone or an iPad runs twice: in a browser's window, and as the iPhone and iPad app, where the
// keyboard lies over the page and the message box carries a transform (what his devices run).
const inBoth = (title: string, body: (app: AppMode, mode: string) => Promise<void>, timeout = 90_000) => { for (const [mode, app] of MODES) test.skipIf(!behaviour)(`${title} (as ${mode})`, () => body(app, mode), timeout) }

// Where the page is: a phone's drawer, an iPad's whole screen.
const PAGE = { phone: '.sheet-layer.phone > .sheet.panel-sheet > .channel-panel', ipad: '.app > .channel-panel' }

test.skipIf(!behaviour)('a clipped channel topic opens in full from the header, then gives focus back with the draft intact', async () => {
  const p = await f.page('desktop')
  const topic = `Harbour checks\n${'w'.repeat(320)}\nLast note.`
  try {
    await rewriteState(p, state => ({ ...state, channels: state.channels.map(c => c.id === f.demo.kimaki.id ? { ...c, topic } : c) }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Keep my place')
    const preview = p.getByRole('button', { name: 'Show channel topic' })
    await preview.press('Enter')
    const details = p.getByRole('dialog', { name: 'Channel topic' })
    expect(await details.locator('.modal-body').textContent()).toBe(topic)
    expect(await details.locator('.modal-body').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await p.keyboard.press('Escape')
    await details.waitFor({ state: 'detached' })
    expect(await preview.evaluate(el => el === document.activeElement)).toBe(true)
    expect(await draft.inputValue()).toBe('Keep my place')
  } finally { await p.context().close() }
}, 90_000)

for (const [name, size, at] of [['a phone', { width: 440, height: 956 }, PAGE.phone], ['an iPad', { width: 1376, height: 1032 }, PAGE.ipad]] as const) {
  inBoth(`${name}: a tap on the channel's name opens its page, with Members, Pins and Threads as tabs`, async (app) => {
    const p = await f.page(size, {}, { touch: true, ...app })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .chat-title').tap()
    const page = p.locator(at)
    await page.waitFor()
    await p.waitForTimeout(600)
    // An iPad's is the whole window, as Discord's iPad app (Panels.tsx panelForm `whole`); a phone's
    // drawer is its width, from 16pt under the top (no status bar here) to the foot.
    if (at === PAGE.ipad) expect(await box(p, at)).toEqual({ left: 0, top: 0, width: size.width, height: size.height })
    else expect(await box(p, '.sheet.panel-sheet')).toEqual({ left: 0, top: 16, width: size.width, height: size.height - 16 })
    // Its head, on a phone and an iPad alike: Back first, then Search, Notifications, Edit and More.
    expect(await page.locator('.panel-head button').evaluateAll((all) => all.filter((b) => (b as HTMLElement).offsetParent).map((b) => b.getAttribute('aria-label')))).toEqual(['Close panel', 'Search', 'Notifications', 'Edit channel', 'More options'])
    // What it is.
    expect(await shownText(page.locator('.channel-page-name'))).toBe('kimaki')
    expect(await shownText(page.locator('.channel-page-kind'))).toBe('Text Channel')
    expect(await page.locator('.channel-page-topic').innerText()).toContain('~/code/kimaki')
    await page.getByRole('button', { name: 'Show channel topic' }).tap()
    const topic = p.getByRole('dialog', { name: 'Channel topic' })
    await topic.getByText('~/code/kimaki').waitFor()
    await topic.getByRole('button', { name: 'Close' }).tap()
    await topic.waitFor({ state: 'detached' })
    expect(await page.isVisible()).toBe(true)
    // Its tabs, Discord's six, Members first: the member list itself, opening with Invite Members
    // (it goes to Settings, Members), then Discord's "Online — N", the server's owner crowned.
    expect(await shownTexts(page.getByRole('tab'))).toEqual(['Members', 'Media', 'Pins', 'Threads', 'Links', 'Files'])
    expect(await page.getByRole('tab', { name: 'Members' }).getAttribute('aria-selected')).toBe('true')
    await page.locator('.member').first().waitFor()
    expect(await shownText(page.locator('.panel-body > *').first())).toBe('Invite Members')
    expect(await shownText(page.locator('.panel-section').first())).toMatch(/^Online —\s+\d+$/)
    expect(await page.locator('.member .owner-crown').count()).toBe(1)
    // As Discord's there: the Invite row is 58pt and each member's row 56pt, the members of a group in
    // one card 16pt from the page's sides with 12pt corners, the picture 12pt into it (an iPad's page is
    // its form sheet, so its sides are the card's).
    const rows = await page.locator('.invite-row, .member-card, .member-card > .member').evaluateAll((all) => all.map((el) => { const r = el.getBoundingClientRect(), side = el.closest('.channel-panel')!.getBoundingClientRect(); return { kind: el.className.split(' ')[0], left: Math.round(r.left - side.left), right: Math.round(side.right - r.right), height: Math.round(r.height), radius: getComputedStyle(el).borderTopLeftRadius } }))
    expect(rows.filter((r) => r.kind === 'invite-row').map((r) => [r.left, r.right, r.height, r.radius])).toEqual([[16, 16, 58, '12px']])
    expect(rows.filter((r) => r.kind === 'member-card').every((r) => r.left === 16 && r.right === 16 && r.radius === '12px')).toBe(true)
    expect(rows.filter((r) => r.kind === 'member').every((r) => r.height === 56)).toBe(true)
    expect(await page.locator('.member-card > .member').count()).toBe(await page.locator('.member').count())
    const face = await page.locator('.member-card .avatar').first().evaluate((el) => Math.round(el.getBoundingClientRect().left - el.closest('.channel-panel')!.getBoundingClientRect().left))
    expect(face).toBe(28)
    expect(await page.locator('.member', { has: p.locator('.owner-crown') }).getByRole('img', { name: 'Server Owner' }).count()).toBe(1)
    // Media, Links and Files: what this channel holds, as Search's tabs of those names list it.
    let send = () => {}
    const asked = new Promise<void>((r) => { send = r })
    await p.route(/\/attachments\//, async (route) => { await asked; await route.fallback() })
    await page.getByRole('tab', { name: 'Media' }).tap()
    await expect.poll(() => page.locator('.search-media-tile').count()).toBe(1)
    // Its tile stays plain until the picture is there: no mark for a missing one, no file name in it.
    const shown = () => page.locator('.search-media-tile img').evaluate((el) => getComputedStyle(el).opacity)
    // (One the chat had shown long enough to keep a copy of is there at once, from the device; an iPad's is the picture
    // itself, which the chat has drawn already.)
    const first = await page.locator('.search-media-tile img').evaluate((el) => ({ kept: (el.getAttribute('src') ?? '').startsWith('blob:'), opacity: getComputedStyle(el).opacity }))
    if (!first.kept && at !== PAGE.ipad) expect(first.opacity).toBe('0')
    send()
    await expect.poll(shown).toBe('1')
    // A tile is a copy about its own size from the hub, not the original (asked once the tile knows its size), unless
    // the picture is no larger than the tile, as on an iPad's; once the device keeps that copy, it is drawn from there and
    // says whose it is behind the #.
    await expect.poll(() => page.locator('.search-media-tile img').getAttribute('src')).toMatch(at === PAGE.ipad ? /^(?:blob:[^#]+#)?\/attachments\/.*harbour\.png/ : /^(?:blob:[^#]+#)?\/attachments\/.*[?&]width=\d+$/)
    await page.getByRole('tab', { name: 'Links' }).tap()
    await page.locator('.find-row', { hasText: 'https://example.com/flamingo' }).waitFor()
    await page.getByRole('tab', { name: 'Files' }).tap()
    await page.locator('.find-row', { hasText: 'release-notes.pdf' }).waitFor()
    expect(await page.locator('.find-row', { hasText: 'harbour.png' }).count()).toBe(0)
    await page.getByRole('tab', { name: 'Members' }).tap()
    // The panels bring no second frame or head of their own.
    expect(await p.locator('.side-panel').count()).toBe(1)
    expect(await page.locator('.panel-head').count()).toBe(1)
    await page.getByRole('tab', { name: 'Pins' }).tap()
    await page.getByText('No pinned messages').waitFor()
    await page.getByRole('tab', { name: 'Threads' }).tap()
    await page.locator('.thread-group', { hasText: 'Live deal board' }).waitFor()
    // A thread chosen there opens, and the page goes with the chat it was about.
    await page.locator('.thread-group').getByText('Live deal board').tap()
    await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${thread}`)
    await expect.poll(() => p.locator('.channel-panel').count()).toBe(0)
    // A thread's page: "Thread in #channel", and no Threads tab.
    await p.locator('.chat-header .chat-title').waitFor()
    await p.waitForTimeout(800)
    await p.locator('.chat-header .chat-title').tap()
    await page.waitFor()
    expect(await shownText(page.locator('.channel-page-name'))).toBe('Live deal board')
    expect(await shownText(page.locator('.channel-page-kind'))).toBe('Thread in #kimaki')
    expect(await shownTexts(page.getByRole('tab'))).toEqual(['Agent', 'Media', 'Pins', 'Links', 'Files'])
    // A thread's members: no Invite Members row and no crown, as Discord's.
    await page.locator('.member').first().waitFor()
    expect(await page.locator('.member').count()).toBe((await f.hub.twin.prisma.threadMember.count({ where: { channelId: thread } })))
    expect(await page.locator('.invite-row').count()).toBe(0)
    expect(await page.locator('.owner-crown').count()).toBe(0)
    // More: the chat's options open over the page, which stays under them as under its bell (Linked sessions and the
    // rest; the Workspace is in the bar). What the page itself shows is not said again.
    await page.getByRole('button', { name: 'More options' }).tap()
    const sheet = p.locator('.sheet-layer .sheet:not(.panel-sheet)')
    await sheet.waitFor()
    expect(await p.locator('.channel-panel').count()).toBe(1)
    for (const name of ['Notifications', 'Pinned Messages', 'Members', 'Search']) expect(await sheet.getByRole('menuitem', { name, exact: true }).count(), name).toBe(0)
    expect(await sheet.getByRole('menuitem', { name: 'Linked sessions' }).count()).toBe(1)
    expect(await sheet.getByRole('menuitem', { name: 'Workspace' }).count()).toBe(0)
    await p.keyboard.press('Escape')
    // Back leaves the options for the page, and the page for the chat.
    await expect.poll(() => sheet.count()).toBe(0)
    expect(await p.locator('.channel-panel').count()).toBe(1)
    await p.waitForTimeout(500)
    await page.getByRole('button', { name: 'Close panel', exact: true }).tap()
    await expect.poll(() => p.locator('.channel-panel').count()).toBe(0)
    await p.context().close()
  }, 90_000)
}

// A page is not left for what it opens: it stays under it, never out of sight for a frame, and is there again after.
inBoth('a phone: Search, Threads and Linked sessions opened from the page lie over it, and lead back to it', async (app) => {
  const p = await f.page('phone', { theme: 'dark' }, { touch: true, ...app })
  try {
    const page = p.locator('.channel-panel'), panel = p.locator('.app > .side-panel'), menu = p.locator('.sheet-layer .sheet:not(.panel-sheet)')
    const inFront = () => p.evaluate(() => { const at = document.elementFromPoint(innerWidth / 2, innerHeight / 2); return at?.closest('.app > .side-panel') ? 'panel' : at?.closest('.channel-panel') ? 'page' : at?.closest('.chat') ? 'chat' : null })
    const from = async (chat: string, open: () => Promise<void>) => {
      await f.go(p, `#/c/${chat}`)
      await p.locator('.chat-header .chat-title').tap()
      await page.waitFor()
      await expect.poll(inFront).toBe('page')
      await p.evaluate(() => {
        const w = window as unknown as { left: number; seen?: MutationObserver }
        w.left = 0; w.seen?.disconnect()
        w.seen = new MutationObserver(() => { if (!document.querySelector('.channel-panel')) w.left++ })
        w.seen.observe(document.body, { childList: true, subtree: true })
      })
      await open()
      await panel.waitFor()
      await expect.poll(inFront).toBe('panel')
      await p.waitForTimeout(400)
      await p.goBack()
      await expect.poll(() => panel.count()).toBe(0)
      await expect.poll(inFront).toBe('page')
      expect(await p.evaluate(() => (window as unknown as { left: number }).left)).toBe(0)
      // And from there to the chat.
      await p.waitForTimeout(300)
      await p.goBack()
      await expect.poll(() => page.count()).toBe(0)
      await expect.poll(inFront).toBe('chat')
    }
    const row = (name: string) => async () => { await page.getByRole('button', { name: 'More options' }).tap(); await menu.getByRole('menuitem', { name }).tap() }
    await from(f.demo.kimaki.id, async () => { await page.getByRole('button', { name: 'Search', exact: true }).tap() })
    await from(thread, row('Threads'))
    await from(thread, row('Linked sessions'))
    // A thread chosen in its Threads opens, and the page goes with the list.
    await f.go(p, `#/c/${thread}`)
    await p.locator('.chat-header .chat-title').tap()
    await row('Threads')()
    await panel.locator('.thread-row').first().waitFor()
    await p.waitForTimeout(400)
    const other = panel.locator('.thread-row', { hasNotText: 'Live deal board' }).first()
    await other.tap()
    await expect.poll(() => p.evaluate(() => location.hash)).not.toBe(`#/c/${thread}`)
    await expect.poll(() => p.locator('.side-panel, .sheet-layer').count()).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

// Discord's iPad stills and its iPhone film, which agree (HEAD-008).
for (const [name, size, at] of [['a phone', { width: 440, height: 956 }, PAGE.phone], ['an iPad', { width: 1376, height: 1032 }, PAGE.ipad]] as const) {
  inBoth(`${name}: the page's head, tile, rule and Invite Members stand and are drawn as Discord's`, async (app) => {
    const p = await f.page(size, { theme: 'dark' }, { touch: true, ...app })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.chat-header .chat-title').tap()
      await p.locator(`${at} .invite-row`).waitFor()
      await p.waitForTimeout(600)
      const seen = await p.locator(at).evaluate((page) => {
        const of = (s: string) => page.querySelector(s)!, r = (el: Element) => el.getBoundingClientRect()
        const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
        const rgb = (colour: string) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = colour; canvas.fillRect(0, 0, 1, 1); return [...canvas.getImageData(0, 0, 1, 1).data.slice(0, 3)] }
        const acts = [...page.querySelectorAll('.channel-page-acts svg')], mark = of('.channel-page-mark'), rule = of('.channel-page-tabs'), invite = of('.invite-row')
        return {
          fromEdge: acts.map((svg) => Math.round(r(page).right - (r(svg).left + r(svg).right) / 2)),
          drawn: acts.map((svg) => { const b = (svg.firstElementChild as SVGPathElement).getBBox(), line = svg.getAttribute('fill') === 'none' ? 2 : 0, scale = r(svg).width / 24; return [Math.round(b.width * scale) + line, Math.round(b.height * scale) + line, line ? 'line' : 'solid'] }),
          tab: rgb(getComputedStyle(of('.channel-page-tabs .tab[aria-selected="false"]')).color),
          mark: [r(mark).width, r(mark).height, getComputedStyle(mark).borderRadius, rgb(getComputedStyle(mark).backgroundColor), rgb(getComputedStyle(mark).color)],
          sign: (() => { const svg = mark.querySelector('svg')!, b = (svg.firstElementChild as SVGPathElement).getBBox(), scale = r(svg).width / 24; return [Math.round(b.width * scale) + 2, Math.round(b.height * scale) + 2] })(),
          rule: rgb(getComputedStyle(rule).borderBottomColor),
          invite: [Math.round(r(invite).top - r(rule).bottom), r(invite).height, rgb(getComputedStyle(invite).backgroundColor), rgb(getComputedStyle(invite).borderTopColor)],
          glyph: rgb(getComputedStyle(invite.querySelector('svg')!).color),
          card: Math.round(r(of('.member-card')).top - r(invite).bottom),
        }
      })
      expect(seen).toEqual({
        fromEdge: [184, 136, 88, 40],
        drawn: [[21, 21, 'line'], [18, 22, 'solid'], [22, 22, 'solid'], [17, 3, 'solid']],
        tab: [150, 151, 158],
        mark: [40, 40, '8px', [45, 45, 50], [251, 251, 251]],
        sign: [20, 20],
        rule: [50, 50, 55],
        invite: [24, 58, [50, 50, 55], [54, 54, 59]],
        glyph: [251, 251, 251],
        card: 50,
      })
    } finally { await p.context().close() }
  })
}

test.skipIf(!behaviour)('a computer: the name in the header opens no page, and the panels are as they were', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header .chat-title').click()
  await p.waitForTimeout(400)
  expect(await p.locator('.channel-panel').count()).toBe(0)
  await p.locator('.chat-header').getByRole('button', { name: 'Members', exact: true }).click()
  await p.locator('.side-panel.members-panel .member').first().waitFor()
  // The member column: the owner crowned, and no Invite Members row (that is the page's).
  expect(await p.locator('.members-panel .owner-crown').count()).toBe(1)
  expect(await p.locator('.members-panel .invite-row').count()).toBe(0)
  expect(await p.locator('.members-panel .member-card').count()).toBe(0)
  await p.context().close()
}, 60_000)

// FOLD_SHOTS takes the page on a phone and an iPad in both themes: Members, then each of Media,
// Links and Files that the build has.
for (const theme of ['vocorum', 'dark'] as const)
  for (const [device, size] of [['phone', { width: 440, height: 956 }], ['ipad', { width: 1376, height: 1032 }]] as const)
    test.skipIf(!stills)(`stills: the channel page, ${device}, ${theme} theme`, async () => {
      const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {}, { touch: true })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.chat-header .chat-title').tap()
      const page = p.locator(device === 'phone' ? PAGE.phone : PAGE.ipad)
      await page.locator('.member').first().waitFor()
      await still(p, `channel-members-${device}-${theme}`)
      for (const tab of ['Media', 'Links', 'Files']) {
        if (!(await page.getByRole('tab', { name: tab }).count())) continue
        await page.getByRole('tab', { name: tab }).tap()
        await page.locator('.search-media-tile, .find-row').first().waitFor()
        await still(p, `channel-${tab.toLowerCase()}-${device}-${theme}`)
      }
      await p.context().close()
    }, 90_000)
