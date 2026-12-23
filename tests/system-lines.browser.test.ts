// The "started a thread" line opens the channel's list; the card below opens that one thread.
// Its time, and the times on other system lines, carry the same date tooltip as a message.
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let started = '', sibling = '', other = '', closed = '', gone = ''
const notices: string[] = []
const yesterday = new Date()
yesterday.setDate(yesterday.getDate() - 1)
yesterday.setHours(16, 8, 0, 0)

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const parent = f.demo.kimaki
  other = (await f.demo.website.threads.create({ name: 'Another channel' })).id
  sibling = (await parent.threads.create({ name: 'Deployment notes' })).id
  const thread = await parent.threads.create({ name: 'Release_checklist_for_the_documentation_website_and_the_mobile_companion' })
  await thread.send('Ready for review.')
  started = thread.id
  await f.hub.twin.prisma.message.create({ data: {
    id: started, channelId: parent.id, authorId: f.owner, content: thread.name, type: 18,
    timestamp: yesterday, messageReference: JSON.stringify({ channel_id: started, guild_id: parent.guildId }),
  } })
  // One closed since, and one that is not here (deleted on Discord before it was copied).
  closed = (await parent.threads.create({ name: 'Closed since' })).id
  gone = (await parent.send('Deleted since')).id
  for (const [id, content] of [[closed, 'Closed since'], [gone, 'Deleted since']] as const) {
    const data = { content, type: 18, messageReference: JSON.stringify({ channel_id: id === gone ? '1234567890123456789' : id, guild_id: parent.guildId }) }
    await f.hub.twin.prisma.message.upsert({ where: { id }, create: { ...data, id, channelId: parent.id, authorId: f.owner }, update: data })
  }
  await f.hub.twin.simulateThreadArchive({ channelId: closed, archived: true })
  for (const type of [6, 7, 4, 12]) {
    const id = (await parent.send('Notice')).id
    notices.push(id)
    await f.hub.twin.prisma.message.update({ where: { id }, data: { type, content: type === 4 ? 'Release notes' : type === 12 ? 'Announcements' : '', ...(type === 6 && { messageReference: JSON.stringify({ message_id: gone, channel_id: parent.id }) }) } })
  }
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('a thread that is not here has its line and no card; a closed one still opens from its card', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const row = p.locator(`#m-${gone}.thread-created`)
    await row.waitFor()
    expect(await row.locator('.clip > span').first().innerText()).toContain('started a thread: Deleted since')
    expect(await row.locator('.thread-card, .thread-spine').count()).toBe(0)
    await p.locator(`#m-${closed} .thread-card`).click()
    await expect.poll(() => p.locator('.chat-title').allInnerTexts()).toContainEqual(expect.stringContaining('Closed since'))
  } finally { await p.context().close() }
}, 30_000)

// Who and what stand out, the words between them do not stand over them, and nothing is cut short: on a phone
// and an iPad the words are a message's own, as in Discord's app there, and on a computer its quiet grey.
for (const size of ['desktop', 'phone', 'tablet'] as const) test.skipIf(!behaviour)(`${size}: a line's names stand out and its words are whole`, async () => {
  const touch = size !== 'desktop'
  const p = await f.page(size === 'tablet' ? { width: 834, height: 1194 } : size, { theme: 'dark' }, { touch, ios: touch })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator(`#m-${notices.at(-1)}`).waitFor()
    for (const id of [started, ...notices]) {
      const line = await p.locator(`#m-${id}`).evaluate((row) => {
        const words = row.querySelector<HTMLElement>('.system-rename, .clip')!, look = (el: Element) => { const c = getComputedStyle(el); return `${c.color} ${c.fontWeight} ${c.fontSize}` }
        return { words: look(words.querySelector('span')!), bold: [...new Set([...words.querySelectorAll(':scope > span strong')].map(look))], glyph: getComputedStyle(row.querySelector(':scope > svg')!).color, cut: words.scrollWidth > words.clientWidth + 1 || getComputedStyle(words).whiteSpace === 'nowrap', line: getComputedStyle(row).lineHeight }
      })
      expect.soft(line, id).toEqual({
        words: `rgb(${touch ? '251, 251, 251' : '129, 130, 138'}) 400 16px`, bold: ['rgb(251, 251, 251) 500 16px'],
        glyph: id === notices[1] ? 'rgb(69, 163, 102)' : `rgb(${touch ? '171, 172, 178' : '129, 130, 138'})`, cut: false, line: size === 'phone' ? '21px' : '22px',
      })
    }
    const pin = p.locator(`#m-${notices[0]}`)
    expect(await pin.locator('.system-rename > span').innerText()).toMatch(/ pinned a message to this channel\. See all pinned messages\.$/)
    expect(await pin.getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label') ?? b.textContent))).toEqual(['a message', 'See all pinned messages'])
  } finally { await p.context().close() }
}, 60_000)

const shots = process.env['SYSTEM_LINE_PAIRS']
for (const theme of shots ? ['vocorum', 'dark'] : ['dark']) {
  for (const size of ['desktop', 'phone', 'tablet', 'landscape'] as const) {
    test.skipIf(!behaviour)(`${size}: a thread notice lists this channel's threads and keeps the draft (${theme})`, async () => {
      const touch = size !== 'desktop'
      const viewport = {
        desktop: { width: 1600, height: 1000 }, phone: 'phone',
        tablet: { width: 834, height: 1194 }, landscape: { width: 1194, height: 834 },
      } as const
      const p = await f.page(viewport[size], { theme }, { touch, ios: touch })
      try {
        await f.go(p, `#/c/${f.demo.kimaki.id}`)
        const row = p.locator(`#m-${started}.thread-created`)
        await row.locator('.thread-card').waitFor()
        await row.scrollIntoViewIfNeeded()
        if (shots) await p.screenshot({ path: path.join(shots, `${size}-${theme}.png`) })
        const all = row.getByRole('button', { name: 'See all threads', exact: true })
        expect(await all.count()).toBe(1)
        expect(await row.locator('.message-time').innerText()).toMatch(/^Yesterday at /)
        expect(await row.locator('.clip').first().evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
        // Wrapping a long thread name must not break the badge in the preview below it.
        for (const selector of ['.thread-card-author .bot-tag', '.message-time']) {
          const lines = await row.locator(selector).evaluate(el => {
            const range = document.createRange()
            range.selectNodeContents(el)
            return new Set([...range.getClientRects()].map(r => Math.round(r.top))).size
          })
          expect.soft(lines, `${selector} text lines`).toBe(1)
        }
        const box = p.locator('.app > .chat .composer textarea').first()
        await box.fill('Keep this draft')
        await box.blur()
        if (touch) await all.tap()
        else await all.press('Enter')
        const panel = p.locator('.threads-panel')
        await panel.locator(`[data-thread="${sibling}"]`).waitFor()
        expect(await panel.locator(`[data-thread="${started}"]`).count()).toBe(1)
        expect(await panel.locator(`[data-thread="${other}"]`).count()).toBe(0)
        await p.keyboard.press('Escape')
        await panel.waitFor({ state: 'detached' })
        expect(await box.inputValue()).toBe('Keep this draft')
        expect(await p.evaluate(() => location.hash)).toBe(`#/c/${f.demo.kimaki.id}`)
        if (!touch) {
          await row.locator('.thread-card').click()
          await p.locator('.split-panel').getByText('Ready for review.', { exact: true }).waitFor()
        }
      } finally { await p.context().close() }
    }, 60_000)
  }
}

test.skipIf(!behaviour)('system times give the full date on hover and retire their tooltip on leave', async () => {
  const p = await f.page('desktop', { timeFormat: 'auto' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    for (const id of [...notices, started]) {
      const time = p.locator(`#m-${id}.system .message-time`)
      await time.waitFor()
      const iso = await time.getAttribute('datetime')
      expect(iso).toBeTruthy()
      const full = await p.evaluate(s => new Date(s).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' }), iso!)
      expect(await time.getAttribute('aria-label')).toBe(full)
      await time.hover()
      const tip = p.locator('.tip:not(.out)')
      await expect.poll(() => tip.allTextContents()).toEqual([full])
      await p.mouse.move(800, 50)
      await expect.poll(() => tip.count()).toBe(0)
    }
  } finally { await p.context().close() }
}, 60_000)
