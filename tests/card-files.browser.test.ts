// A card that names a file of its own message shows it inside, as Discord does, and the file is not under it again.
import { AttachmentBuilder } from 'discord.js'
import { expect, test } from 'vitest'
import { cardFiles } from '../web/src/card-files.ts'
import { ready, startFold } from './fold-kit.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const file = (id: string, filename: string, more = {}) => ({ id, filename, url: `/attachments/${id}/${filename}`, size: 1, width: 600, height: 300, ...more })

test('only a file the card names by its name goes into it; a covered or lost one stays where it was', () => {
  const chart = file('1', 'chart.png'), notes = file('2', 'notes.txt'), logo = file('3', 'logo.png')
  const { embeds, files } = cardFiles([{ title: 'Report', image: { url: 'attachment://chart.png' }, footer: { text: 'Sam', icon_url: 'attachment://logo.png' } }], [chart, notes, logo] as never)
  expect(embeds[0]).toMatchObject({ image: { url: chart.url, width: 600, height: 300 }, footer: { icon_url: logo.url } })
  expect(files).toEqual([notes])
  for (const more of [{ spoiler: true }, { missing: true }]) {
    const held = [file('1', 'chart.png', more)], cards = [{ image: { url: 'attachment://chart.png' } }]
    expect(cardFiles(cards, held as never)).toEqual({ embeds: cards, files: held })
  }
  const plain = [{ url: 'https://example.com', image: { url: 'https://example.com/a.png' } }], all = [chart] as never
  expect(cardFiles(plain, all).embeds).toBe(plain)
  expect(cardFiles(plain, all).files).toBe(all)
})

for (const as of ['desktop', 'phone'] as const) test.skipIf(!ready)(`a bot's card with its own pictures shows them inside, and only the other file under it (${as})`, async () => {
  const f = await startFold()
  try {
    const files = ['chart.png', 'logo.png', 'loose.png'].map((name) => new AttachmentBuilder(PNG, { name }))
    const m = await f.demo.website.send({ files, embeds: [{ title: 'Weekly numbers', description: 'All green.', image: { url: 'attachment://chart.png' }, thumbnail: { url: 'attachment://logo.png' } }] })
    const p = await f.page(as)
    await f.go(p, `#/c/${f.demo.website.id}`)
    const row = p.locator(`#m-${m.id}`)
    await row.locator('.embed-media img').waitFor({ state: 'attached' })
    const id = (name: string) => m.attachments.find((a) => a.name === name)!.id
    const ids = (at: string) => row.locator(at).evaluateAll((all) => all.map((el) => /\/attachments\/(\d+)/.exec((el as HTMLImageElement).src)?.[1]))
    await expect.poll(() => ids('.embed-media img')).toEqual([id('chart.png')])
    await expect.poll(() => ids('.embed-thumb img')).toEqual([id('logo.png')])
    await expect.poll(() => ids('.attachments img')).toEqual([id('loose.png')])
    await expect.poll(() => row.locator('img:not(.avatar)').evaluateAll((all) => all.every((el) => (el as HTMLImageElement).naturalWidth > 0))).toBe(true)
  } finally { await f.stop() }
}, 60_000)

for (const as of ['desktop', 'phone'] as const) test.skipIf(!ready)(`several pictures of one page have the room of one, however short its title (${as})`, async () => {
  const f = await startFold()
  try {
    const names = ['a.png', 'b.png', 'c.png', 'd.png']
    const m = await f.demo.website.send({ files: names.map((name) => new AttachmentBuilder(PNG, { name })), embeds: names.map((name, i) => ({ url: 'https://shop.example.com/', ...(!i && { title: 'Four mugs' }), image: { url: `attachment://${name}` } })) })
    const p = await f.page(as)
    await f.go(p, `#/c/${f.demo.website.id}`)
    const row = p.locator(`#m-${m.id}`), media = row.locator('.embed-media')
    await media.locator('.media-cell').nth(3).waitFor()
    const [wide, words] = await Promise.all([media.evaluate((el) => el.getBoundingClientRect().width), row.locator('.embed-card').evaluate((el) => el.parentElement!.getBoundingClientRect().width)])
    expect(Math.round(wide)).toBeGreaterThanOrEqual(as === 'desktop' ? 400 : Math.floor(words * 0.85))
    expect(wide).toBeLessThanOrEqual(401)
    expect(await row.locator('.attachments').count()).toBe(0)
  } finally { await f.stop() }
}, 60_000)
