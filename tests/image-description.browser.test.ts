// Reading ALT is its own action. It must not open a picture, reveal a spoiler,
// trigger a message hold, or close the viewer underneath its description.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { AttachmentBuilder } from 'discord.js'
import sharp from 'sharp'
import { engine, ready, shots, stage, startFold, type Fold } from './fold-kit.ts'
import { holdRow } from './hold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold, message: string
const alt = 'Rain over the hills.\nTwo tents stand beside the stream.'
const hidden = 'A bridge across the valley.\n' + 'A path leads down the hill.\n'.repeat(25) + 'x'.repeat(180)

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const owner = await pairedDevice(f.hub, 'Photographer')
  const ids: string[] = []
  const descriptions: Record<string, string> = {}
  for (const [name, background, description] of [['hills', '#476987', alt], ['trees', '#498369', ''], ['SPOILER_valley', '#946350', hidden]] as const) {
    const bytes = await sharp({ create: { width: 640, height: 480, channels: 3, background } }).png().toBuffer()
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), `${name}.png`)
    const upload = await owner.fetch('/client/uploads', { method: 'POST', body: form })
    const { id } = await upload.json() as { id: string }
    ids.push(id)
    if (description) descriptions[id] = description
  }
  const sent = await owner.fetch(`/client/channels/${f.demo.website.id}/messages`, { method: 'POST', json: { content: 'Camp by the stream', attachmentIds: ids, descriptions } })
  expect(sent.status).toBe(200)
  message = (await sent.json() as { id: string }).id
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const [mode, size, flags] of [
  ['desktop', 'desktop', { windows: true }],
  ['phone', 'phone', { touch: true }], ['phone-app', 'phone', { touch: true, ios: true }],
  ['tablet', { width: 1376, height: 1032 }, { touch: true }], ['tablet-app', { width: 1376, height: 1032 }, { touch: true, ios: true }],
] as const) test.skipIf(!ready)(`${mode}: ALT reads just the described picture, including in the viewer`, async () => {
  for (const theme of stage ? ['vocorum', 'dark'] : ['dark']) {
    const p = await f.page(size, { theme }, flags)
    const touch = mode !== 'desktop'
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      const mosaic = p.locator(`#m-${message} .mosaic`)
      const first = mosaic.locator('.media-cell').first()
      const badge = first.getByRole('button', { name: 'Image description' })
      const description = p.getByRole('dialog', { name: 'Image description' })
      const viewer = p.locator('.lightbox')
      await mosaic.scrollIntoViewIfNeeded()
      await expect.poll(() => first.locator('img').getAttribute('alt')).toBe(alt)
      await expect.poll(() => first.locator('img').evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
      if (stage) await mosaic.screenshot({ path: `${shots}/${stage}-${mode}-${theme}.png` })
      if (stage === 'before') continue
      expect(await mosaic.locator('.alt-badge').count()).toBe(1)
      expect(await mosaic.getByAltText(hidden).count()).toBe(0)
      if (touch && engine === 'chromium') {
        const cdp = await p.context().newCDPSession(p)
        const r = (await badge.boundingBox())!
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }] })
        await p.waitForTimeout(650) // beyond both the image and the message hold
        expect(await p.locator('.sheet-layer, .lightbox').count()).toBe(0)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      } else if (touch) {
        // WebKit has no session to hold a browser's own touch with (CDP is Chromium's; the step ended
        // as "CDP session is only available in Chromium"). There the finger is the hold kit's: the
        // page's own pointer and touch events, which the image's and the message's holds hear all the
        // same. Events made in the page raise no click, so the lift is followed by a tap.
        await holdRow(badge, { ms: 650, held: async () => { expect(await p.locator('.sheet-layer, .lightbox').count()).toBe(0) } })
        await badge.tap()
      } else {
        await badge.focus()
        await p.keyboard.press('Enter')
      }
      await description.waitFor()
      expect(await description.locator('.alt-text').textContent()).toBe(alt)
      expect(await viewer.count()).toBe(0)
      // Its last line keeps room to the card's foot: a computer's and an iPad's ended on the edge.
      expect(await description.locator('.alt-text').evaluate(el => el.closest('.modal')!.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(8)
      if (stage) await p.screenshot({ path: `${shots}/open-${mode}-${theme}.png` })
      await p.keyboard.press('Escape')
      await description.waitFor({ state: 'detached' })
      if (!touch) expect(await badge.evaluate(el => el === document.activeElement)).toBe(true)
      const open = first.locator('.media-open')
      await (touch ? open.tap() : open.click())
      await viewer.waitFor()
      expect(await viewer.locator('.lightbox-meta, .lightbox-count').textContent()).toMatch(/^1 of 2/)
      expect(await viewer.locator('.lightbox-bar').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      if (stage) await p.screenshot({ path: `${shots}/viewer-${mode}-${theme}.png` })
      const read = viewer.getByRole('button', { name: 'Image description' })
      await (touch ? read.tap() : read.press('Space'))
      await description.waitFor()
      expect(await description.locator('.alt-text').textContent()).toBe(alt)
      if (touch) await p.touchscreen.tap(36, 100)
      else await description.getByRole('button', { name: 'Close' }).click()
      await description.waitFor({ state: 'detached' })
      if (!touch) expect(await read.evaluate(el => el === document.activeElement)).toBe(true)
      // An iPad's viewer has no arrows for a finger: a swipe turns its pages.
      await (mode.startsWith('tablet') ? p.keyboard.press('ArrowRight') : viewer.getByRole('button', { name: 'Next' }).click())
      expect(await read.count()).toBe(0)
      await p.keyboard.press('ArrowRight')
      expect(await viewer.locator('img').getAttribute('alt')).toBe(alt)
      await p.keyboard.press('Escape')
      await viewer.waitFor({ state: 'detached' })
      const reveal = mosaic.getByRole('button', { name: 'Show spoiler' })
      await (touch ? reveal.tap() : reveal.click())
      expect(await mosaic.locator('.alt-badge').count()).toBe(2)
      expect(await mosaic.getByAltText(hidden).count()).toBe(1)
      const second = mosaic.locator('.alt-badge').last()
      await (touch ? second.tap() : second.click())
      expect(await description.locator('.alt-text').textContent()).toBe(hidden)
      expect(await description.locator('.modal-body').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      expect(await viewer.count()).toBe(0)
    } finally { await p.context().close() }
  }
}, 60_000)

test.skipIf(!ready)('what an agent says of a picture it posts is read there too', async () => {
  const picture = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#476987' } }).png().toBuffer()
  const sent = await f.demo.website.send({ content: 'From an agent', files: [new AttachmentBuilder(picture, { name: 'plain.png' }), new AttachmentBuilder(picture, { name: 'gate.png', description: 'The outer gate at dusk' })] })
  expect(sent.attachments.map((a) => a.description ?? null)).toEqual([null, 'The outer gate at dusk'])
  const p = await f.page('phone', { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const badge = p.locator(`#m-${sent.id} .alt-badge`)
    await badge.waitFor()
    expect(await badge.count()).toBe(1)
    await badge.tap()
    await p.getByRole('dialog', { name: 'Image description' }).getByText('The outer gate at dusk').waitFor()
  } finally { await p.context().close() }
}, 60_000)
