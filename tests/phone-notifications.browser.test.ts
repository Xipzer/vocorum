// A phone's Inbox is Discord's iPhone Notifications page (shots in ref/notifications-1219):
// "Notifications" with Bookmarks, Reminders and More in its head and no tabs; Recent Activity, each
// row a round 48 avatar, one sentence with the verb bold, how long ago at its end, and what was said
// as a quote clamped to ten lines; no buttons on a row (ours had Jump, > and X there: chopped). A tap
// opens the message; a hold opens a sheet with Remove Notification first; More has Discord's sheet.
import fs from 'node:fs'
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, type TextChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const long = Array.from({ length: 16 }, (_, i) => `the deploy check ${i + 1} **passed**`).join('\n')
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.demo.website.send(`<@${f.owner}> the release notes are ready\n${long}`)
  await f.demo.kimaki.send(`<@${f.owner}> can you look at the footer?`)
  await f.hub.events.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const settle = (p: Page) => p.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished))).then(() => p.waitForTimeout(200))
async function open(width: number) {
  const p = await f.page({ width, height: width === 430 ? 932 : 844 }, { theme: 'dark' }, { ios: true, touch: true })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.user-panel .inbox-button').tap()
  const page = p.locator('.inbox-panel')
  // Core's rows (for the before shot) or the notification rows.
  await page.locator('.notif, .mention-row').first().waitFor()
  await settle(p)
  return { p, page }
}

for (const width of [390, 430])
  test.skipIf(!behaviour)(`a phone at ${width}: the Inbox is Discord's Notifications page`, async () => {
    const { p, page } = await open(width)
    try {
      if (process.env['SHOTS_TO']) {
        fs.mkdirSync(process.env['SHOTS_TO'], { recursive: true })
        await p.screenshot({ path: `${process.env['SHOTS_TO']}/${process.env['STAGE'] ?? 'after'}-${width}-${engine}.png` })
      }
      // Its head: the name, then Bookmarks, Reminders and More; no tabs.
      expect(await page.locator('.panel-head .panel-title').innerText()).toBe('Notifications')
      expect(await page.locator('.panel-head').getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')).filter((l) => l !== 'Close panel'))).toEqual(['Bookmarks', 'Reminders', 'More'])
      expect(await page.getByRole('tablist').count()).toBe(0)
      expect(await page.locator('.notif-section').innerText()).toBe('Recent Activity')
      // A mention's row: avatar, sentence, age, quote; nothing to press on it.
      const row = page.locator('.notif', { hasText: 'the release notes are ready' })
      const g = await row.evaluate((el) => {
        const box = el.getBoundingClientRect(), avatar = el.querySelector('.notif-avatar')!.getBoundingClientRect()
        const quote = el.querySelector<HTMLElement>('.notif-quote')!, q = quote.getBoundingClientRect()
        return {
          avatar: [Math.round(avatar.left - box.left), Math.round(avatar.width), Math.round(avatar.height), getComputedStyle(el.querySelector('.notif-avatar .avatar')!).borderRadius !== '0px'],
          verb: el.querySelector('.notif-line b')?.textContent, tone: el.getAttribute('data-tone'),
          sentence: /mentioned you in .+ - #website:(now|\d+[mhd])$/.test(el.querySelector('.notif-line')!.textContent!.trim()),
          ago: /^(now|\d+[mhd])$/.test(el.querySelector('.notif-ago')!.textContent!),
          // Straight after the last of its words, also where they take two lines; at the start of a line where that one is full.
          agoAfter: (() => {
            const line = el.querySelector('.notif-line')!, ago = line.querySelector('.notif-ago')!, words = document.createRange()
            words.setStart(line, 0); words.setEndBefore(ago)
            const last = [...words.getClientRects()].at(-1)!, time = ago.getBoundingClientRect()
            return time.top >= last.bottom - 2 ? Math.abs(time.left - line.getBoundingClientRect().left) <= 9 : Math.abs(time.left - last.right - 8) <= 1
          })(),
          buttons: el.querySelectorAll('button:not(.hold-row-a11y)').length,
          lines: Math.round(q.height / parseFloat(getComputedStyle(quote.querySelector('.markdown') ?? quote).lineHeight)),
          clamped: quote.scrollHeight > quote.clientHeight,
          rendered: quote.querySelector('strong') !== null && !quote.textContent!.includes('**'),
        }
      })
      expect(g).toEqual({ avatar: [24, 48, 48, true], verb: 'mentioned you in', tone: null, sentence: true, ago: true, agoAfter: true, buttons: 0, lines: 10, clamped: true, rendered: true })
      // A hold: its sheet, Remove Notification first when the hub can remove it.
      const face = row.locator('.notif-open')
      const b = (await face.boundingBox())!
      if (engine === 'chromium') {
        const cdp = await p.context().newCDPSession(p)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 120, y: b.y + 20 }] })
        await p.waitForTimeout(700)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      } else await face.dispatchEvent('contextmenu')
      const items = p.locator('.sheet-layer .sheet-item')
      await items.first().waitFor()
      const labels = (await items.allInnerTexts()).map((t) => t.trim())
      // Remove Notification first, then its words, then the one of Mark As Read and Mark Unread that the row's state gives.
      expect(labels.slice(0, 2)).toEqual(['Remove Notification', 'Copy Text'])
      expect(labels.length).toBe(3)
      expect(['Mark As Read', 'Mark Unread']).toContain(labels[2])
      await p.keyboard.press('Escape')
      await items.first().waitFor({ state: 'detached' })
      // More: Discord's sheet.
      await page.getByRole('button', { name: 'More' }).tap()
      await items.first().waitFor()
      const more = (await items.allInnerTexts()).map((t) => t.split('\n')[0]!.trim())
      // The kimaki mention is still unread here, so Mark All as Read is offered.
      expect(more).toEqual(['Show Role Mentions', 'Show Indirect Mentions', 'Mark All as Read', 'Bookmarks', 'Reminders', 'Scheduled Messages', 'Notification Settings'])
      await p.keyboard.press('Escape')
      await items.first().waitFor({ state: 'detached' })
      // A tap opens the message.
      await face.tap()
      await expect.poll(() => p.url()).toContain(f.demo.website.id)
      await expect.poll(() => page.count()).toBe(0)
    } finally { await p.context().close() }
  }, 60_000)

async function hold(p: Page, row: ReturnType<Page['locator']>) {
  const face = row.locator('.notif-open')
  if (engine === 'chromium') {
    const b = (await face.boundingBox())!
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 120, y: b.y + 20 }] })
    await p.waitForTimeout(700)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } else await face.dispatchEvent('contextmenu')
  const items = p.locator('.sheet-layer .sheet-item')
  await items.first().waitFor()
  return items
}
const sheetGone = (p: Page) => p.locator('.sheet-layer .sheet-item').first().waitFor({ state: 'detached' })
const mention = async (text: string) => {
  const sent = await f.demo.kimaki.send(`<@${f.owner}> ${text}`)
  await f.hub.events.flush()
  return sent.id
}

// An agent asks him something in a new session thread, as the demo's does.
const question = async (name: string) => {
  const starter = await f.hub.twin.simulateUserMessage({ channelId: f.demo.kimaki.id, userId: f.owner, content: `Start ${name}` })
  const thread = await f.demo.kimaki.threads.create({ name, startMessage: starter.id })
  await thread.send({ content: '**Question:** Which way?', components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('a').setLabel('This way').setStyle(ButtonStyle.Success))] })
  await f.hub.events.flush()
}

// An agent that asks him by name sent one message and got two rows under each other, one waiting and
// one a mention, the first with its text cut to a line.
test.skipIf(!behaviour)('a phone: a question that names him is one row, whole, and is removed and brought back as one', async () => {
  const starter = await f.hub.twin.simulateUserMessage({ channelId: f.demo.kimaki.id, userId: f.owner, content: 'Start the orchard' })
  const thread = await f.demo.kimaki.threads.create({ name: 'Prune the orchard', startMessage: starter.id })
  const words = `**Question:** <@${f.owner}> which trees first?\n${Array.from({ length: 8 }, (_, i) => `row ${i + 1} has old wood that wants cutting back`).join('\n')}`
  await thread.send({ content: words, components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('a').setLabel('The pears').setStyle(ButtonStyle.Success))] })
  await f.hub.events.flush()
  const { p, page } = await open(390)
  try {
    const rows = page.locator('.notif', { hasText: 'Prune the orchard' })
    const verbs = () => rows.locator('.notif-line b').allInnerTexts()
    await rows.first().waitFor()
    await expect.poll(verbs).toEqual(['is waiting for you in'])
    expect(await rows.getAttribute('data-tone')).toBe('waits')
    expect(await rows.locator('.notif-quote').innerText()).toContain('row 8 has old wood')
    if (process.env['SHOTS_TO']) await p.screenshot({ path: `${process.env['SHOTS_TO']}/one-row-${engine}.png` })
    await (await hold(p, rows)).filter({ hasText: 'Remove Notification' }).tap()
    await sheetGone(p)
    await expect.poll(verbs).toEqual([])
    await p.waitForTimeout(600)
    expect(await verbs()).toEqual([])
    await page.getByRole('button', { name: 'Undo' }).tap()
    await expect.poll(verbs).toEqual(['is waiting for you in'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a phone: a question that names him and has its buttons in the next message is one row, with its words', async () => {
  const starter = await f.hub.twin.simulateUserMessage({ channelId: f.demo.kimaki.id, userId: f.owner, content: 'Start the hedge' })
  const thread = await f.demo.kimaki.threads.create({ name: 'Trim the hedge', startMessage: starter.id })
  await thread.send({ content: `<@${f.owner}> the hedge can be cut now or in March. Which one?` })
  await thread.send({ content: '', components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId('a').setLabel('Now').setStyle(ButtonStyle.Success), new ButtonBuilder().setCustomId('b').setLabel('In March').setStyle(ButtonStyle.Success))] })
  await f.hub.events.flush()
  const { p, page } = await open(390)
  try {
    const rows = page.locator('.notif', { hasText: 'Trim the hedge' })
    const verbs = () => rows.locator('.notif-line b').allInnerTexts()
    await rows.first().waitFor()
    await expect.poll(verbs).toEqual(['is waiting for you in'])
    expect(await rows.locator('.notif-quote').innerText()).toContain('now or in March. Which one?')
    await (await hold(p, rows)).filter({ hasText: 'Remove Notification' }).tap()
    await sheetGone(p)
    await expect.poll(verbs).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

// batch440 M1: More's sheet covers the list. A question that arrives while it is open is not in
// "Mark All as Read": it marks what was listed when the sheet opened, and the new one stays.
test.skipIf(!behaviour)('a phone: Mark All as Read marks what was listed when More opened, not what came under the sheet', async () => {
  await question('Tidy the ledger')
  const { p, page } = await open(390)
  try {
    const first = page.locator('.notif', { hasText: 'Tidy the ledger' })
    await first.waitFor()
    await page.getByRole('button', { name: 'More' }).tap()
    const items = p.locator('.sheet-layer .sheet-item')
    await items.first().waitFor()
    await question('Paint the gate')
    const second = page.locator('.notif', { hasText: 'Paint the gate' })
    await second.waitFor()
    await items.filter({ hasText: 'Mark All as Read' }).tap()
    await sheetGone(p)
    await first.waitFor({ state: 'detached' })
    await p.waitForTimeout(500)
    expect(await second.count()).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

// batch500 N3: a listed chat that got a newer mention under More's sheet keeps only that one counted:
// the ones listed when the sheet opened are read, and its badge says what is left.
test.skipIf(!behaviour)('a phone: Mark All as Read takes the listed mentions off a chat\'s count and keeps the one that came under the sheet', async () => {
  const hedges = (await f.demo.kimaki.guild.channels.create({ name: 'hedges', type: ChannelType.GuildText })) as TextChannel
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    // A device's first sight is read: the count is of what comes while he is here.
    const count = () => p.locator('.channel', { hasText: 'hedges' }).locator('.badge').first().textContent({ timeout: 1000 }).catch(() => '')
    await p.locator('.channel', { hasText: 'hedges' }).waitFor()
    await hedges.send(`<@${f.owner}> the first hedge is counted`)
    await f.hub.events.flush()
    await expect.poll(count).toBe('1')
    await p.locator('.user-panel .inbox-button').tap()
    const page = p.locator('.inbox-panel')
    await page.locator('.notif', { hasText: 'the first hedge is counted' }).waitFor()
    await settle(p)
    await page.getByRole('button', { name: 'More' }).tap()
    const items = p.locator('.sheet-layer .sheet-item')
    await items.first().waitFor()
    await hedges.send(`<@${f.owner}> the second hedge came later`)
    await f.hub.events.flush()
    await expect.poll(count).toBe('2')
    await items.filter({ hasText: 'Mark All as Read' }).tap()
    await sheetGone(p)
    await expect.poll(count).toBe('1')
    await p.waitForTimeout(800)
    expect(await count()).toBe('1')
  } finally { await p.context().close() }
}, 60_000)

// batch440 F1: Remove Notification leaves focus on the list, not on the bell behind the page; Undo
// puts it on the row that came back.
test.skipIf(!behaviour)('a phone: focus after Remove stays on the list, after Undo on the row', async () => {
  await mention('third: the gate is painted')
  const { p, page } = await open(390)
  try {
    const row = page.locator('.notif', { hasText: 'the gate is painted' })
    await row.waitFor()
    const items = await hold(p, row)
    await items.filter({ hasText: 'Remove Notification' }).tap()
    await row.waitFor({ state: 'detached' })
    await sheetGone(p)
    const where = () => p.evaluate(() => {
      const el = document.activeElement
      return el?.closest('.inbox-button') ? 'bell' : el?.matches('.panel-body.notifications') ? 'list' : el?.closest('.notif')?.textContent?.includes('the gate is painted') ? 'row' : el?.tagName ?? 'none'
    })
    await expect.poll(where).toBe('list')
    await page.getByRole('button', { name: 'Undo' }).tap()
    await row.waitFor()
    await expect.poll(where).toBe('row')
  } finally { await p.context().close() }
}, 60_000)

// batch440: "Notification removed" says what the hub did. A refused removal says so, and the row comes back.
test.skipIf(!behaviour)('a phone: a removal the hub refuses says it failed, not "Notification removed"', async () => {
  await mention('fifth: the hedge is trimmed')
  const { p, page } = await open(390)
  try {
    await p.route('**/client/mentions/dismiss', (r) => r.fulfill({ json: { message_ids: [] } }))
    const row = page.locator('.notif', { hasText: 'the hedge is trimmed' })
    await row.waitFor()
    const items = await hold(p, row)
    await items.filter({ hasText: 'Remove Notification' }).tap()
    await sheetGone(p)
    await page.getByRole('alert').filter({ hasText: /^Could not remove the notification/ }).waitFor({ state: 'attached' })
    await p.locator('.error-pill [data-words^="Could not remove the notification"]').waitFor()
    expect(await page.getByRole('button', { name: 'Undo' }).count()).toBe(0)
    await row.waitFor()
  } finally { await p.context().close() }
}, 60_000)

// batch440 P1: a mention on screen as a row retires its notice, as the Inbox's cards do.
test.skipIf(!behaviour)('a phone: a mention shown as a row takes its notice away', async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await mention('fourth: the shed is locked')
    await p.locator('.notice').waitFor()
    await p.locator('.user-panel .inbox-button').tap()
    await p.locator('.inbox-panel .notif', { hasText: 'the shed is locked' }).waitFor()
    await expect.poll(() => p.locator('.notice').count(), { timeout: 1500 }).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer keeps its Inbox: its tabs and cards', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.inbox-button').first().click()
    const page = p.locator('.inbox-panel')
    await page.getByRole('tablist').waitFor()
    expect(await page.locator('.panel-title').first().innerText()).toMatch(/^Inbox/)
    expect(await page.locator('.notif').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

// An iPad's is the same page over the whole window, as Discord's iPad app (it was a
// popover from the bell): Back at the start of its head gives focus back to the bell; Bookmarks and
// Reminders push inside it, with their back arrow at the start of their head.
for (const [width, height] of [[820, 1180], [1180, 820]] as const)
  test.skipIf(!behaviour)(`an iPad at ${width}x${height}: Notifications is the whole page`, async () => {
    const p = await f.page({ width, height }, { theme: 'dark' }, { ios: true, touch: true })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      const bell = p.locator('.user-panel .inbox-button').first()
      await bell.tap()
      const page = p.locator('.inbox-panel')
      await page.locator('.notif').first().waitFor()
      await settle(p)
      if (process.env['SHOTS_TO']) await p.screenshot({ path: `${process.env['SHOTS_TO']}/${process.env['STAGE'] ?? 'after'}-ipad-${width}-${engine}.png` })
      // The whole window, as Discord's iPad app: no popover, no column.
      const box = (await page.boundingBox())!
      expect([Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)]).toEqual([0, 0, width, height])
      expect(await page.evaluate((el) => [el.classList.contains('whole-page'), el.classList.contains('popout')])).toEqual([true, false])
      expect(await page.locator('.panel-head .panel-title').innerText()).toBe('Notifications')
      expect(await page.locator('.panel-head').getByRole('button').filter({ visible: true }).evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))).toEqual(['Close panel', 'Bookmarks', 'Reminders', 'More'])
      expect(await page.getByRole('tablist').count()).toBe(0)
      expect(await page.locator('.notif', { hasText: 'the release notes are ready' }).locator('button:not(.hold-row-a11y)').count()).toBe(0)
      // Its Back closes it, and focus goes back to the bell; so does Escape from a keyboard.
      await page.getByRole('button', { name: 'Close panel', exact: true }).tap()
      await expect.poll(() => page.count()).toBe(0)
      expect(await bell.evaluate((el) => el === document.activeElement)).toBe(true)
      await bell.tap()
      await page.locator('.notif').first().waitFor()
      await p.keyboard.press('Escape')
      await expect.poll(() => page.count()).toBe(0)
      expect(await bell.evaluate((el) => el === document.activeElement)).toBe(true)
      // Bookmarks pushes inside the page; its back arrow comes back to Notifications.
      await bell.tap()
      await page.locator('.notif').first().waitFor()
      await page.getByRole('button', { name: 'Bookmarks' }).tap()
      await expect.poll(() => page.locator('.panel-head .panel-title').innerText()).toBe('Bookmarks')
      await page.locator('.panel-head .panel-back').filter({ visible: true }).first().tap()
      await expect.poll(() => page.locator('.panel-head .panel-title').innerText()).toBe('Notifications')
      expect(await page.evaluate((el) => el.classList.contains('whole-page'))).toBe(true)
    } finally { await p.context().close() }
  }, 60_000)

// Back from Bookmarks or Reminders draws Notifications again as a new panel; it is the same page, so
// leaving it gives focus to the bell that first opened it, not to the body (the panel drawn again took
// the pushed page's control as its opener: Panels.tsx PanelFrame, a re-keyed panel keeps its first opener).
for (const [device, size] of [['a phone', { width: 390, height: 844 }], ['an iPad', { width: 1180, height: 820 }]] as const)
  for (const child of ['Bookmarks', 'Reminders'] as const)
    for (const out of ['Back', 'Escape'] as const)
      test.skipIf(!behaviour)(`${device}: after ${child} and back, ${out} from Notifications gives focus to the bell`, async () => {
        const p = await f.page(size, { theme: 'dark' }, { ios: true, touch: true })
        try {
          await f.go(p, `#/c/${f.demo.website.id}`)
          if (device === 'a phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
          const bell = p.locator('.user-panel .inbox-button').filter({ visible: true }).first()
          await bell.tap()
          const page = p.locator('.inbox-panel')
          await page.locator('.notif, .mention-row').first().waitFor()
          await settle(p)
          await page.locator('.panel-head').getByRole('button', { name: child, exact: true }).tap()
          await expect.poll(() => page.locator('.panel-head .panel-title').innerText()).toBe(child)
          await settle(p)
          await page.locator('.panel-head .panel-back').filter({ visible: true }).first().tap()
          await expect.poll(() => page.locator('.panel-head .panel-title').innerText()).toBe('Notifications')
          await settle(p)
          if (out === 'Back') await page.getByRole('button', { name: 'Close panel', exact: true }).filter({ visible: true }).first().tap()
          else await p.keyboard.press('Escape')
          await expect.poll(() => page.count()).toBe(0)
          await expect.poll(() => bell.evaluate((el) => el === document.activeElement)).toBe(true)
        } finally { await p.context().close() }
      }, 60_000)
