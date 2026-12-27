// Cards an agent sends with components, at a phone's width.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { AttachmentBuilder } from 'discord.js'
import { ready, startFold, type Fold } from './fold-kit.ts'

const V2 = 1 << 15
let f: Fold
const ids: Record<string, string> = {}
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const say = async (name: string, body: object) => { ids[name] = (await f.demo.website.send(body as never)).id }
  const section = (words: string, label: string) => ({ type: 9, components: [{ type: 10, content: words }], accessory: { type: 2, style: 2, label, custom_id: label } })
  const pick = (id: string) => ({ type: 1, components: [{ type: 3, custom_id: id, placeholder: 'Select an option', options: [{ label: 'One', value: '1' }] }] })
  await say('sections', { flags: V2, components: [{ type: 17, components: [section('**Breadcrumbs**\nTwo of nine pages', 'Open the comparison'), { type: 14 }, section('**Header**', 'Open')] }] })
  await say('lists', { content: 'Three lists', components: [pick('a'), pick('b'), pick('c')] })
  await say('box', { flags: V2, components: [{ type: 17, components: [pick('d'), pick('e')] }] })
  await say('hidden', { flags: V2, components: [{ type: 17, spoiler: true, components: [{ type: 10, content: 'The answer is nine' }] }] })
  await say('many', { content: 'Which of them?', components: [{ type: 1, components: [{ type: 3, custom_id: 'many', placeholder: 'Select an option', max_values: 12, options: Array.from({ length: 12 }, (_, i) => ({ label: `Option ${i + 1}`, value: String(i) })) }] }] })
  await say('form', { content: 'A form', components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Fill in', custom_id: 'fill' }] }] })
  await say('file', { content: 'The rows', files: [new AttachmentBuilder(Buffer.from('name,count\npears,12\n'), { name: 'rows.csv' })] })
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!ready).each([440, 320])('a button beside words leaves them their room and stands in their middle, at %i', async (width) => {
  const p = await f.page({ width, height: 800 }, {}, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const all = p.locator(`#m-${ids['sections']} .section`)
    await all.first().waitFor()
    const sections = await all.evaluateAll((all) => all.map((e) => {
      const words = e.querySelector('.section-body')!.getBoundingClientRect(), button = e.querySelector('button')!.getBoundingClientRect(), box = e.getBoundingClientRect()
      return { room: words.width >= 128, right: Math.round(box.right - button.right), under: button.top >= words.bottom, off: Math.abs((words.top + words.bottom - button.top - button.bottom) / 2) }
    }))
    expect(sections.map(({ off: _, ...s }) => s)).toEqual([{ room: true, right: 0, under: width === 320 }, { room: true, right: 0, under: false }])
    expect(sections[1]!.off).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready).each([440, 320])('lists of choices under one another are as far apart as in a box, at %i', async (width) => {
  const p = await f.page({ width, height: 800 }, {}, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const gaps = async (name: string) => {
      const all = p.locator(`#m-${ids[name]} .select-trigger`)
      await all.first().waitFor()
      return all.evaluateAll((all) => all.map((e) => e.getBoundingClientRect()).flatMap((r, i, a) => (i ? [Math.round(r.top - a[i - 1]!.bottom)] : [])))
    }
    expect(await gaps('box')).toEqual([8])
    expect(await gaps('lists')).toEqual([8, 8])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready).each([440, 320])('the card of a text file has its outline all round, at %i', async (width) => {
  const p = await f.page({ width, height: 800 }, {}, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const file = p.locator(`#m-${ids['file']} .text-file`)
    await file.locator('.text-file-foot').waitFor()
    const lines = await file.evaluate((e) => {
      const r = e.getBoundingClientRect(), s = getComputedStyle(e), body = e.querySelector('.text-file-body')!.getBoundingClientRect()
      return { line: [s.borderTopWidth, s.borderLeftWidth, s.borderRightWidth], inside: [body.top - r.top, body.left - r.left, r.right - body.right].map(Math.round) }
    })
    expect(lines).toEqual({ line: ['1px', '1px', '1px'], inside: [1, 1, 1] })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('nothing of a long list shows under the buttons at its foot', async () => {
  const p = await f.page({ width: 320, height: 640 }, {}, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator(`#m-${ids['many']} .select-trigger`).tap()
    const foot = p.locator('.choice-foot')
    await foot.waitFor()
    await p.waitForTimeout(700)
    const at = (await foot.boundingBox())!
    expect(at.y + at.height).toBeLessThan(640)
    // What is under the foot, down to the end of the screen, is the sheet and nothing else: one colour.
    const strip = await p.screenshot({ clip: { x: at.x, y: Math.ceil(at.y + at.height), width: at.width, height: Math.floor(640 - at.y - at.height) } })
    const { default: sharp } = await import('sharp')
    const { channels } = await sharp(strip).stats()
    expect(channels.map((c) => c.max - c.min)).toEqual(channels.map(() => 0))
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('the button of a file field is one of ours', async () => {
  const p = await f.page('phone', {}, { ios: true, touch: true })
  try {
    await p.route('**/client/interactions', (r) => r.fulfill({ json: { acknowledged: true, type: 9, interactionId: '701', data: { custom_id: 'form', title: 'The report', components: [{ type: 18, label: 'File', component: { type: 19, custom_id: 'file', required: false } }] } } }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator(`#m-${ids['form']} .button`).tap()
    const field = p.locator('.modal-body input[type=file]')
    await field.waitFor()
    // Safari's engine answers with the field's own style here, so there only the height tells.
    if (process.env['FOLD_ENGINE'] !== 'webkit') expect(await field.evaluate((e) => { const s = getComputedStyle(e, '::file-selector-button'); return { height: s.height, border: s.borderTopWidth, font: s.fontFamily.includes('Inter') } })).toEqual({ height: '32px', border: '0px', font: true })
    expect(Math.round((await field.boundingBox())!.height)).toBe(40)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a covered box of words does not look like a file', async () => {
  const p = await f.page('phone', {}, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const cover = p.locator(`#m-${ids['hidden']} .spoiler-file`)
    await cover.waitFor()
    expect(await cover.locator('.file-glyph').isVisible()).toBe(false)
    await cover.tap()
    await p.locator(`#m-${ids['hidden']} .container`).getByText('The answer is nine').waitFor()
  } finally { await p.context().close() }
}, 60_000)
