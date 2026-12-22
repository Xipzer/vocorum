// Draw and Send Back: a picture in a chat is drawn on in our own editor, and Done puts the drawing in that
// chat's message box, as a reply to the picture's message, beside whatever was already typed there.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { AttachmentBuilder } from 'discord.js'
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import { startFold, type Fold } from './fold-kit.ts'

let f: Fold, id = '', moving = ''
const flat = (format: 'png' | 'gif') => sharp({ create: { width: 640, height: 400, channels: 3, background: '#204060' } })[format]().toBuffer()
beforeAll(async () => {
  f = await startFold()
  id = (await f.demo.website.send({ content: 'The new sign-in screen.', files: [new AttachmentBuilder(await flat('png'), { name: 'sign-in.png' })] })).id
  moving = (await f.demo.website.send({ content: 'It moves.', files: [new AttachmentBuilder(await flat('gif'), { name: 'loop.gif' })] })).id
}, 90_000)
afterAll(async () => { await f?.stop() })

const row = (p: Page) => p.locator('.media-menu .sheet').getByRole('menuitem', { name: 'Draw and Send Back' })
const editor = (p: Page) => p.getByRole('dialog', { name: 'Edit image' })
const box = (p: Page) => p.locator('.composer textarea')
const hold = (p: Page, sel: string) => p.locator(sel).first().click({ button: 'right' })
async function line(p: Page) {
  const c = editor(p).locator('canvas')
  await c.waitFor()
  const r = (await c.boundingBox())!
  await p.mouse.move(r.x + r.width * 0.2, r.y + r.height * 0.5)
  await p.mouse.down()
  await p.mouse.move(r.x + r.width * 0.5, r.y + r.height * 0.5, { steps: 6 })
  await p.mouse.move(r.x + r.width * 0.8, r.y + r.height * 0.5, { steps: 6 })
  await p.mouse.up()
}

for (const [name, size, app] of [['a phone', { width: 390, height: 844 }, { ios: true, touch: true }], ['a computer', { width: 1440, height: 900 }, {}]] as const)
  test(`${name}: the drawing is attached as a reply, with the words already typed`, async () => {
    const p = await f.page(size, { theme: 'dark' }, app)
    await f.go(p, `#/c/${f.demo.website.id}`)
    await box(p).fill('Move this one')
    // Cancel leaves the message box as it was.
    await hold(p, `#m-${id} .media-cell img`)
    if (process.env['LOOK']) { await p.waitForTimeout(500); await p.screenshot({ path: `${process.env['LOOK']}/draw-menu-${size.width}.png` }) }
    await row(p).click()
    // The pen is in the hand already.
    await editor(p).getByRole('button', { name: 'Draw' }).and(p.locator('[aria-pressed=true]')).waitFor()
    await line(p)
    await editor(p).getByRole('button', { name: 'Cancel' }).click()
    await editor(p).waitFor({ state: 'detached' })
    expect(await p.locator('.upload-thumb-open, .reply-bar').count()).toBe(0)
    // From the viewer: it closes, and the editor opens on the same picture.
    await p.locator(`#m-${id} .media-open`).click()
    await p.locator('.lightbox-stage img').waitFor()
    await hold(p, '.lightbox-stage img')
    await row(p).click()
    await line(p)
    expect(await p.locator('.lightbox').count()).toBe(0)
    await editor(p).getByRole('button', { name: 'Done' }).click()
    await editor(p).waitFor({ state: 'detached' })
    await p.getByText('Replying to').waitFor()
    expect(await box(p).inputValue()).toBe('Move this one')
    await box(p).focus()
    if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/draw-back-${size.width}.png` })
    if (app && 'ios' in app) await p.locator('.composer').getByRole('button', { name: /^Send/ }).first().click()
    else await p.keyboard.press('Enter')
    await expect.poll(async () => (await f.demo.website.messages.fetch({ limit: 1 })).first()?.reference?.messageId, { timeout: 15_000 }).toBe(id)
    const sent = (await f.demo.website.messages.fetch({ limit: 1 })).first()!
    expect(sent.content).toBe('Move this one')
    const file = sent.attachments.first()!
    expect([file.name, file.width, file.height]).toEqual(['sign-in.png', 640, 400])
    const { data, info } = await sharp(Buffer.from(await (await fetch(new URL(file.url, f.origin))).arrayBuffer())).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)]
    expect(at(20, 20)).toEqual([0x20, 0x40, 0x60])
    expect(at(320, 200)).toEqual([0, 0xd2, 0xff])
    await p.context().close()
  }, 90_000)

test('a moving picture has no such row: it would come back still', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await hold(p, `#m-${moving} .media-cell img`)
  await p.locator('.media-menu .sheet').getByRole('menuitem', { name: 'Save Image' }).waitFor()
  expect(await row(p).count()).toBe(0)
  await p.context().close()
}, 60_000)
