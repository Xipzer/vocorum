// A wrong press loses nothing he made: what one press takes out of the message box or of a chat comes back with the
// notice's Undo, as it was and where it was. No question is asked first. Both engines (FOLD_ENGINE=webkit).
// A recording's bin: voice-undo.browser.test.ts.
import fs from 'node:fs'
import path from 'node:path'
import { ChannelType, type ForumChannel } from 'discord.js'
import sharp from 'sharp'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold, forum: ForumChannel, pictures: string[] = []
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  forum = (await f.demo.kimaki.guild.channels.create({ name: 'wrong-press', type: ChannelType.GuildForum })) as ForumChannel
  const dir = path.join(f.hub.options.paths.root, 'pictures')
  fs.mkdirSync(dir)
  pictures = await Promise.all(['#c2410c', '#0f766e', '#4338ca'].map(async (background, i) => {
    const file = path.join(dir, `shot-${i + 1}.png`)
    await sharp({ create: { width: 600, height: 400, channels: 3, background } }).png().toFile(file)
    return file
  }))
}, 120_000)
afterAll(async () => { await f?.stop() })

const SIZES = ['phone', 'desktop'] as const
type Size = (typeof SIZES)[number]
const press = (size: Size, what: ReturnType<Page['locator']>) => (size === 'phone' ? what.tap() : what.click())
const undo = (p: Page, says: string) => p.locator('.snackbar', { hasText: says }).getByRole('button', { name: 'Undo' })
const box = (p: Page) => p.locator('.composer:not([data-edit]) textarea')
async function open(size: Size, id?: string) {
  const p = await f.page(size, { theme: 'dark' }, size === 'phone' ? { touch: true, ios: true } : {})
  await f.go(p, `#/c/${id ?? (await f.demo.kimaki.threads.create({ name: 'A wrong press' })).id}`)
  await box(p).waitFor()
  return p
}
const still = async (p: Page, name: string) => {
  const dir = process.env['HUB_SCREENSHOTS']
  if (!dir) return
  fs.mkdirSync(dir, { recursive: true })
  await p.waitForTimeout(400)
  await p.screenshot({ path: path.join(dir, `${engine}-${name}.png`) })
}
/** The files in the box, in their order. */
const files = (p: Page) => p.evaluate(() => [...document.querySelectorAll(':is(.upload-thumb, .upload-tile):not(.leaving)')].map((t) => /shot-\d/.exec(t.outerHTML)?.[0]))
const attach = async (p: Page, all: string[]) => {
  await p.locator('.composer > input[type=file]').first().setInputFiles(all)
  await expect.poll(() => p.locator(':is(.upload-thumb, .upload-tile):not(.busy)').count()).toBe(all.length)
}
const last = (p: Page) => p.evaluate(async () => {
  const id = location.hash.split('/')[2]!.split('?')[0]
  const all = ((await fetch(`/client/channels/${id}/messages`).then((r) => r.json())) as { messages: { content: string; message_reference?: { message_id: string }; attachments: { filename: string; description?: string }[] }[] }).messages
  return all.at(-1)
})
/** The notice covers nothing he presses next. */
const clear = (p: Page) => p.evaluate(() => document.querySelector('.snackbar')!.getBoundingClientRect().bottom <= document.querySelector('.composer')!.getBoundingClientRect().top + 1)

for (const size of SIZES) test.skipIf(!behaviour)(`${size}: a file taken out of the box is back in its place, with what he wrote about it, and goes with the message`, async () => {
  const p = await open(size)
  try {
    await attach(p, pictures)
    if (size === 'desktop') {
      const tile = p.locator('.upload-tile').nth(1)
      await tile.hover()
      await tile.getByRole('button', { name: 'Modify Attachment' }).click()
      await p.getByPlaceholder('Add a description').fill('The green one')
      // Closed by the key next to it: it is there again.
      await p.keyboard.press('Escape')
      await p.getByRole('dialog').waitFor({ state: 'detached' })
      await tile.hover()
      await tile.getByRole('button', { name: 'Modify Attachment' }).click()
      expect(await p.getByPlaceholder('Add a description').inputValue()).toBe('The green one')
      await p.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
      await p.getByRole('dialog').waitFor({ state: 'detached' })
      await tile.hover()
    }
    await press(size, size === 'phone' ? p.getByRole('button', { name: 'Remove shot-2.png' }) : p.locator('.upload-tile').nth(1).getByRole('button', { name: 'Remove Attachment' }))
    await expect.poll(() => files(p)).toEqual(['shot-1', 'shot-3'])
    await undo(p, 'File removed').waitFor()
    await p.waitForTimeout(400)
    expect(await clear(p)).toBe(true)
    await still(p, `${size}-file`)
    await press(size, undo(p, 'File removed'))
    await expect.poll(() => files(p)).toEqual(['shot-1', 'shot-2', 'shot-3'])
    await expect.poll(() => p.locator(':is(.upload-thumb, .upload-tile):not(.busy)').count()).toBe(3)
    // The device has it again too.
    await p.waitForTimeout(500)
    await p.reload()
    await expect.poll(() => files(p)).toEqual(['shot-1', 'shot-2', 'shot-3'])
    await box(p).fill('All three')
    await (size === 'phone' ? p.locator('.composer .send').tap() : box(p).press('Enter'))
    await expect.poll(async () => (await last(p))?.attachments.map((a) => a.filename), { timeout: 15_000 }).toEqual(['shot-1.png', 'shot-2.png', 'shot-3.png'])
    if (size === 'desktop') expect((await last(p))!.attachments[1]!.description).toBe('The green one')
  } finally { await p.context().close() }
}, 90_000)

for (const size of SIZES) test.skipIf(!behaviour)(`${size}: Delete on a message that was not sent: words, files and reply are in the box again, and nothing goes by itself`, async () => {
  const t = await f.demo.kimaki.threads.create({ name: 'Not sent' })
  await t.send('What I answer to')
  const p = await open(size, t.id)
  try {
    let posts = 0
    await p.route(/\/channels\/\d+\/messages(\/when-uploaded)?$/, (r) => {
      if (r.request().method() !== 'POST') return r.fallback()
      posts++
      return r.fulfill({ status: 500, json: { error: 'Not now' } })
    })
    await p.locator('.message', { hasText: 'What I answer to' }).first().waitFor()
    await p.evaluate(() => { const row = [...document.querySelectorAll('.message')].at(-1)!; row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 })) })
    await press(size, p.getByRole('menuitem', { name: 'Reply' }).or(p.locator('.sheet').getByRole('button', { name: 'Reply' })).first())
    await p.locator('.reply-bar').waitFor()
    await attach(p, pictures.slice(0, 2))
    await box(p).fill('Many words that took a while')
    await (size === 'phone' ? p.locator('.composer .send').tap() : box(p).press('Enter'))
    const row = p.locator('.message.unsent')
    await row.locator('.error-row').waitFor({ timeout: 20_000 })
    expect(await box(p).inputValue()).toBe('')
    await box(p).fill('Typed since')
    await press(size, row.getByRole('button', { name: 'Delete' }))
    await row.waitFor({ state: 'detached' })
    const before = posts
    await still(p, `${size}-deleted`)
    await press(size, undo(p, 'Message deleted'))
    await expect.poll(() => box(p).inputValue()).toBe('Many words that took a while\nTyped since')
    await expect.poll(() => files(p)).toEqual(['shot-1', 'shot-2'])
    await p.locator('.reply-bar').waitFor()
    await p.waitForTimeout(1500)
    expect(posts).toBe(before)
    expect(await p.locator('.message.unsent').count()).toBe(0)
    await p.unroute(/\/channels\/\d+\/messages(\/when-uploaded)?$/)
    await p.reload()
    await expect.poll(() => files(p)).toEqual(['shot-1', 'shot-2'])
    expect(await box(p).inputValue()).toBe('Many words that took a while\nTyped since')
    await (size === 'phone' ? p.locator('.composer .send').tap() : box(p).press('Enter'))
    await expect.poll(async () => (await last(p))?.attachments.map((a) => a.filename), { timeout: 15_000 }).toEqual(['shot-1.png', 'shot-2.png'])
  } finally { await p.context().close() }
}, 90_000)

for (const size of SIZES) test.skipIf(!behaviour)(`${size}: an edit cancelled by mistake is open again with his words`, async () => {
  const p = await open(size)
  try {
    await box(p).fill('As it was')
    await (size === 'phone' ? p.locator('.composer .send').tap() : box(p).press('Enter'))
    const row = p.locator('.message:not(.sending)', { hasText: 'As it was' }).last()
    await row.waitFor()
    await expect.poll(async () => (await last(p))?.content).toBe('As it was')
    const edit = p.getByRole('textbox', { name: 'Edit message' }), start = () => p.evaluate(() => window.dispatchEvent(new CustomEvent('vocorum:edit-last', { detail: location.hash.split('/')[2] })))
    await start()
    // Nothing written: nothing is said.
    await edit.press('Escape')
    await edit.waitFor({ state: 'detached' })
    await p.waitForTimeout(300)
    expect(await p.locator('.snackbar').count()).toBe(0)
    await start()
    await edit.fill('A long correction')
    if (size === 'phone') await p.getByRole('button', { name: 'Cancel edit' }).tap(); else await edit.press('Escape')
    await edit.waitFor({ state: 'detached' })
    await press(size, undo(p, 'Edit cancelled'))
    await edit.waitFor()
    expect(await edit.inputValue()).toBe('A long correction')
    if (size === 'phone') await p.getByRole('button', { name: 'Save' }).tap(); else await edit.press('Enter')
    await expect.poll(async () => (await last(p))?.content).toBe('A long correction')
  } finally { await p.context().close() }
}, 60_000)

for (const size of SIZES) test.skipIf(!behaviour)(`${size}: a drawing is there again after Cancel`, async () => {
  const p = await open(size)
  try {
    await attach(p, pictures.slice(0, 1))
    if (size === 'phone') {
      await p.locator('.upload-thumb').first().getByRole('button').first().tap()
      await p.getByRole('button', { name: 'Edit Image' }).or(p.getByRole('menuitem', { name: 'Edit Image' })).first().tap()
    } else {
      await p.locator('.upload-tile').first().hover()
      await p.getByRole('button', { name: 'Modify Attachment' }).click()
      await p.getByRole('button', { name: 'Edit Image' }).click()
    }
    const editor = p.locator('.image-editor')
    await press(size, editor.getByRole('button', { name: 'Draw' }))
    const at = (await editor.locator('canvas').boundingBox())!
    await p.mouse.move(at.x + 40, at.y + 40)
    await p.mouse.down()
    await p.mouse.move(at.x + 120, at.y + 90, { steps: 6 })
    await p.mouse.up()
    const back = editor.getByRole('button', { name: 'Undo', exact: true })
    await expect.poll(() => back.isEnabled()).toBe(true)
    const drawn = () => editor.locator('canvas').evaluate((c) => (c as HTMLCanvasElement).toDataURL())
    const was = await drawn()
    await press(size, editor.getByRole('button', { name: 'Cancel' }))
    await editor.waitFor({ state: 'detached' })
    await press(size, undo(p, 'Changes discarded'))
    await editor.waitFor()
    await expect.poll(() => back.isEnabled()).toBe(true)
    await expect.poll(async () => (await drawn()) === was).toBe(true)
    // Step by step, as before: undone, the picture is as it came.
    await press(size, back)
    await expect.poll(() => back.isEnabled()).toBe(false)
  } finally { await p.context().close() }
}, 60_000)

for (const size of SIZES) test.skipIf(!behaviour)(`${size}: a form and a post, closed or cancelled, open again as he left them`, async () => {
  const p = await open(size, f.demo.thread.id)
  try {
    const form = p.getByRole('dialog', { name: 'Your answer' })
    await press(size, p.getByRole('button', { name: 'Other…' }))
    await form.waitFor()
    await p.keyboard.press('Escape')
    await form.waitFor({ state: 'detached' })
    await p.waitForTimeout(300)
    expect(await p.locator('.snackbar').count()).toBe(0)
    await press(size, p.getByRole('button', { name: 'Other…' }))
    await form.locator('textarea').fill('Half an answer')
    // A slip keeps it without a word; Cancel says so, and gives it back.
    await p.keyboard.press('Escape')
    await form.waitFor({ state: 'detached' })
    await p.waitForTimeout(300)
    expect(await p.locator('.snackbar').count()).toBe(0)
    await press(size, p.getByRole('button', { name: 'Other…' }))
    await form.waitFor()
    expect(await form.locator('textarea').inputValue()).toBe('Half an answer')
    await press(size, form.getByRole('button', { name: 'Cancel' }))
    await form.waitFor({ state: 'detached' })
    await still(p, `${size}-form`)
    await press(size, undo(p, 'Answers discarded'))
    await form.waitFor()
    expect(await form.locator('textarea').inputValue()).toBe('Half an answer')
    await press(size, form.getByRole('button', { name: 'Cancel' }))
    await form.waitFor({ state: 'detached' })

    await f.go(p, `#/c/${forum.id}`)
    await press(size, p.getByRole('button', { name: /New post/i }).first())
    await p.locator('.forum-new-title').fill('A title')
    await p.locator('.forum-new textarea').fill('And what it is about')
    await press(size, p.locator('.forum-new').getByRole('button', { name: 'Cancel' }))
    await p.locator('.forum-new').waitFor({ state: 'detached' })
    await press(size, undo(p, 'Post discarded'))
    expect(await p.locator('.forum-new-title').inputValue()).toBe('A title')
    expect(await p.locator('.forum-new textarea').inputValue()).toBe('And what it is about')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what he wrote beside a message to forward is there when Forward opens again', async () => {
  const t = await f.demo.kimaki.threads.create({ name: 'To forward' })
  await t.send('Worth passing on')
  const p = await open('desktop', t.id)
  try {
    const forward = async () => {
      await p.locator('.message', { hasText: 'Worth passing on' }).first().click({ button: 'right' })
      await p.getByRole('menuitem', { name: 'Forward' }).click()
    }
    const note = p.getByRole('textbox', { name: 'Add an optional message' })
    await forward()
    await note.fill('Please read this')
    await p.keyboard.press('Escape')
    await note.waitFor({ state: 'detached' })
    await p.waitForTimeout(300)
    await forward()
    await note.waitFor()
    expect(await note.inputValue()).toBe('Please read this')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a file taken out with no line and taken back is the hub\'s too once there is one', async () => {
  const p = await open('desktop')
  try {
    const big = path.join(path.dirname(pictures[0]!), 'shot-9.bin')
    fs.writeFileSync(big, Buffer.alloc(3_000_000, 7))
    await attach(p, [big])
    await p.context().setOffline(true)
    await p.locator('.upload-tile').first().hover()
    await p.locator('.upload-tile').first().getByRole('button', { name: 'Remove Attachment' }).click()
    await undo(p, 'File removed').click()
    await p.waitForTimeout(500)
    await p.context().setOffline(false)
    await expect.poll(() => p.locator('.upload-tile:not(.busy)').count(), { timeout: 40_000 }).toBe(1)
    // What he took out is let go of there meanwhile.
    await p.waitForTimeout(1500)
    await box(p).fill('With the file')
    await box(p).press('Enter')
    await expect.poll(async () => (await last(p))?.attachments.map((a) => a.filename), { timeout: 15_000 }).toEqual(['shot-9.bin'])
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('a message that had reached the hub and is deleted before that is heard: Undo says so, and puts nothing into the box', async () => {
  const t = await f.demo.kimaki.threads.create({ name: 'Heard late' })
  const p = await open('desktop', t.id)
  try {
    // He sends himself what waits: such a row has Delete.
    await p.evaluate(() => localStorage.setItem('send:hold', '1'))
    let away = false
    const lines = new Set<() => Promise<void>>()
    await p.routeWebSocket(/./, (line) => {
      if (away) return void line.close()
      line.connectToServer()
      lines.add(() => line.close())
    })
    await p.route(/\/client\//, async (r) => {
      if (away) return r.abort('connectionreset')
      if (r.request().method() !== 'POST' || !/\/channels\/\d+\/messages$/.test(r.request().url())) return r.fallback()
      away = true
      for (const close of lines) await close()
      expect((await r.fetch()).status()).toBe(200)
      await r.abort('connectionreset')
    })
    await p.reload()
    await box(p).waitFor()
    await box(p).fill('Heard once')
    await box(p).press('Enter')
    await p.locator('.message.waiting').getByRole('button', { name: 'Delete' }).click({ timeout: 30_000 })
    await undo(p, 'Message deleted').waitFor()
    away = false
    await p.evaluate(() => window.dispatchEvent(new Event('online')))
    await p.locator('.message', { hasText: 'Heard once' }).waitFor({ timeout: 8_000 })
    await undo(p, 'Message deleted').click()
    await p.getByText('It was already sent').first().waitFor()
    await p.waitForTimeout(1000)
    expect(await p.locator('.message', { hasText: 'Heard once' }).count()).toBe(1)
    expect(await box(p).inputValue()).toBe('')
  } finally { await p.context().close() }
}, 120_000)
