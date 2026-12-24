// Small faults of the cards in a chat, each seen in a still: a short diff broke its first line under the hidden
// copy button, the note on a link preview straddled its thumbnail's corner, a picture narrower than its card had
// two square corners, and on a phone the command an agent asks about stood above the middle of its box.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { AttachmentBuilder } from 'discord.js'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { amount } from '../web/src/jobs.ts'

let f: Fold
const ids: Record<string, string> = {}
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const say = async (name: string, body: Parameters<typeof f.demo.website.send>[0]) => { ids[name] = (await f.demo.website.send(body)).id }
  const png = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
  const saved = await f.hub.attachments.save({ id: '1500000000000000001', filename: 'pier.png', contentType: 'image/png', data: png, uploadedBy: 'hub:preview' })
  await say('diff', '```diff\n@@ -1,2 +1,2 @@\n-const a = 1\n+const a = 2\n```')
  await say('card', { embeds: [{ url: 'https://example.com/pier', title: 'Pier survey', description: `Every plank, counted. ${'The north side is sound. '.repeat(6)}` }] })
  await f.hub.twin.prisma.message.update({ where: { id: ids['card']! }, data: { embeds: JSON.stringify([{ type: 'link', url: 'https://example.com/pier', title: 'Pier survey', description: `Every plank, counted. ${'The north side is sound. '.repeat(6)}`, thumbnail: { url: saved.url, proxy_url: saved.url, width: 192, height: 192 }, image: { url: saved.url, proxy_url: saved.url, width: 192, height: 192 } }]) } })
  await say('ask', { content: '⚠️ **Permission Required**\n**Type:** `bash`\n**Pattern:** `ls pier`', components: [{ type: 1, components: [{ type: 2, style: 3, label: 'Accept', custom_id: 'permission_once:x' }] }] } as never)
  // The WebKit of this Linux ends the page at any sound.
  if (engine !== 'webkit') await say('files', { files: [new AttachmentBuilder(Buffer.alloc(900, 7), { name: 'waves.wav' }), new AttachmentBuilder(Buffer.alloc(900, 7), { name: 'pier.zip' })] })
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const [name, size, opts] of [['computer', 'desktop', {}], ['phone app', 'phone', { ios: true, touch: true }]] as const) test.skipIf(!ready)(`${name}: diff, link card, question and files are drawn whole`, async () => {
  const p = await f.page(size, {}, opts)
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const row = (id: string) => p.locator(`#m-${ids[id]}`)
    await row('ask').waitFor()
    const diff = await row('diff').locator('.codeblock').evaluate((e) => {
      const lines = [...e.querySelectorAll('.diff-line')].map((l) => l.getBoundingClientRect()), tools = e.querySelector('.codeblock-tools')!.getBoundingClientRect()
      const text = document.createRange(); text.selectNodeContents(e.querySelector('.diff-line')!)
      return { heights: lines.map((l) => Math.round(l.height)), clear: tools.left - text.getBoundingClientRect().right, inside: e.getBoundingClientRect().right - tools.right }
    })
    const line = size === 'phone' ? 20 : 18
    expect(diff.heights).toEqual([line, line, line])
    expect(diff.clear).toBeGreaterThanOrEqual(0)
    expect(diff.inside).toBeGreaterThan(0)

    const card = await row('card').locator('.embed-card').evaluate((e) => {
      const at = (s: string) => { const r = e.querySelector(s)!.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom } }
      return { thumb: at('.embed-thumb'), note: at('.preview-info-dot'), corners: getComputedStyle(e.querySelector('.embed-media img') ?? e).borderTopRightRadius, picture: !!e.querySelector('.embed-media img') }
    })
    expect(card.note.l).toBeGreaterThanOrEqual(card.thumb.l)
    expect(card.note.r).toBeLessThanOrEqual(card.thumb.r)
    expect(card.note.t).toBeGreaterThanOrEqual(card.thumb.t)
    expect(card).toMatchObject({ picture: true, corners: '4px' })
    // Its picture is 192 wide: the words take the card's own width, not the picture's.
    expect(await row('card').locator('.embed-card').evaluate((e) => e.getBoundingClientRect().width)).toBeGreaterThan(size === 'phone' ? 290 : 400)

    const off = await row('ask').locator('.approval-code').evaluate((e) => {
      const text = document.createRange(); text.selectNodeContents(e.querySelector('code')!)
      const box = e.getBoundingClientRect(), t = text.getBoundingClientRect()
      return Math.abs((t.top + t.bottom) / 2 - (box.top + box.bottom) / 2)
    })
    expect(off).toBeLessThanOrEqual(1)

    if (engine === 'webkit') return
    const lefts = await row('files').locator('.file-link').evaluateAll((all) => all.map((e) => e.getBoundingClientRect().left))
    expect(lefts).toHaveLength(2)
    expect(lefts[0]).toBe(lefts[1])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('reactions keep the order they were added in when a chat is opened again', async () => {
  const sent = await f.demo.kimaki.send('Reactions in order')
  const added = ['👍', '🎉', '✅', '👀', '❤️']
  for (const e of added) await sent.react(e)
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const pills = p.locator(`#m-${sent.id} .reaction:not(.add)`)
    await expect.poll(() => pills.count()).toBe(5)
    expect(await pills.evaluateAll((all) => all.map((e) => e.getAttribute('aria-label') ?? e.textContent))).toEqual(added.map((e) => expect.stringContaining(e)))
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('on a phone the time of a line that wraps follows its words', async () => {
  const ids: string[] = []
  for (const type of [6, 4]) {
    const { id } = await f.demo.kimaki.send('Notice')
    ids.push(id)
    await f.hub.twin.prisma.message.update({ where: { id }, data: { type, content: type === 4 ? 'Release checklist for the documentation website and the mobile companion' : '' } })
  }
  const p = await f.page('phone', {}, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    for (const id of ids) {
      const at = await p.locator(`#m-${id} .system-rename`).evaluate((e) => {
        const words = document.createRange(); words.selectNodeContents(e.querySelector(':scope > span') ?? e)
        const lines = [...words.getClientRects()].filter((r) => r.width > 1), last = lines.at(-1)!
        const time = e.closest('.message')!.querySelector('.message-time')!.getBoundingClientRect()
        const box = e.getBoundingClientRect()
        return { rows: new Set(lines.map((l) => Math.round(l.bottom / 4))).size, after: time.left - last.right, below: time.top >= last.bottom - 4, indent: time.left - box.left }
      })
      expect(at.rows).toBeGreaterThan(1)
      if (at.below) expect(Math.abs(at.indent)).toBeLessThanOrEqual(1)
      else expect(at.after).toBeCloseTo(4, 0)
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('on a phone the picture viewer shows a short name whole', async () => {
  const png = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
  const { id } = await f.demo.website.send({ files: [new AttachmentBuilder(png, { name: 'sign-in-new.png' })] })
  const p = await f.page('phone', {}, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator(`#m-${id} img`).first().tap()
    const bar = p.locator('.lightbox-bar')
    await bar.waitFor()
    expect(await bar.locator('.lightbox-name').evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0)
    const download = (await bar.getByRole('link', { name: 'Download' }).boundingBox())!
    expect([Math.round(download.width), Math.round(download.height)]).toEqual([44, 44])
    // A link that is a button takes a tap as a button does: no square flash of the browser's own.
    expect(await bar.getByRole('link', { name: 'Download' }).evaluate((e) => getComputedStyle(e).getPropertyValue('-webkit-tap-highlight-color'))).toMatch(/^(rgba\(0, 0, 0, 0\)|transparent)?$/)
  } finally { await p.context().close() }
})

test.skipIf(!ready)('every list of choices has one arrow, clear of its edge, with its words in the middle', async () => {
  const p = await f.page('desktop')
  const look = (select: ReturnType<typeof p.locator>) => select.evaluate((e) => {
    const s = getComputedStyle(e)
    return { own: s.appearance === 'none' && s.backgroundImage.includes('svg'), room: parseFloat(s.paddingRight) >= 24, flex: s.display.includes('flex') }
  })
  const right = { own: true, room: true, flex: false }
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.user-panel-me').click()
    await p.getByRole('button', { name: /^Status:/ }).click()
    await p.getByRole('menuitem', { name: 'Set Custom Status' }).click()
    expect(await look(p.getByRole('dialog', { name: 'Set a custom status' }).getByRole('combobox'))).toEqual(right)
    await p.keyboard.press('Escape')
    // The role editor's was a flex box by a class it shared with the Add a device card: its words stood at the top.
    expect(await p.evaluate((guild) => fetch(`/client/guilds/${guild}/roles`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Orchard' }) }).then((r) => r.ok), f.demo.website.guildId)).toBe(true)
    await p.locator('.side-title').click()
    await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).click()
    const layer = p.getByRole('dialog', { name: 'Server settings' })
    await layer.getByRole('button', { name: 'Roles', exact: true }).click()
    await layer.getByRole('button', { name: 'Edit Orchard' }).click()
    expect(await look(layer.getByLabel('Add a member to this role'))).toEqual(right)
  } finally { await p.context().close() }
})

test('a job counted in percent says its percent once', () => {
  const job = { label: 'Index rebuild', state: 'running' as const, value: 40, max: 100, unit: '%', detail: null } as unknown as Parameters<typeof amount>[0]
  expect(amount(job)).toBe('40%')
  expect(amount({ ...job, max: 80, unit: 'files' })).toBe('40 of 80 files · 50%')
  // Its thousands apart, as in the rest of the app.
  const thousands = (n: number) => n.toLocaleString()
  expect(thousands(1204)).not.toBe('1204')
  expect(amount({ ...job, value: 1204, max: 4816, unit: 'files' })).toBe(`${thousands(1204)} of ${thousands(4816)} files · 25%`)
  expect(amount({ ...job, value: 1204, max: null, unit: 'files' })).toBe(`${thousands(1204)} files`)
})
