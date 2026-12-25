// A message with files is scheduled like one of words: from the + menu, with or without words, also while a
// file is still on its way up. The box is free afterwards, and the list says which files wait.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })
const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const FILES = [{ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('plan') }, { name: 'door.png', mimeType: 'image/png', buffer: picture }]
const shot = async (p: Awaited<ReturnType<Fold['page']>>, name: string) => { if (process.env['SHOTS']) await p.screenshot({ path: `${process.env['SHOTS']}-${name}.png` }) }

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: files are scheduled, with words and without, and one still going up is waited for`, async () => {
  const p = await f.page(size, {}, size === 'phone' ? { touch: true } : {})
  const channel = f.demo.website.id
  const box = p.locator('.composer textarea').first(), tiles = p.locator('.upload-tiles li, .upload-thumb')
  const uploading = Promise.withResolvers<void>()
  let slow = false
  await p.route('**/client/uploads*', async (r) => { if (slow) await uploading.promise; return r.fallback() })
  const schedule = async () => {
    await p.getByRole('button', { name: 'Add to message' }).click()
    if (size === 'phone') await p.locator('.attach-sheet, .attach-bar').getByRole('button', { name: 'Schedule' }).first().click()
    else await p.getByRole('menuitem', { name: 'Schedule message' }).click()
    await p.getByRole('menuitem', { name: /In 1 hour/ }).click()
  }
  const kept = async () => (await f.hub.schedules['rows']("status = 'pending' ORDER BY created_at", [])).map((s) => [s.content, s.files?.map((x) => x.filename)])
  try {
    await f.go(p, `#/c/${channel}`)
    const before = (await kept()).length
    await box.fill('The door and the plan')
    await p.locator('.composer input[type=file]').first().setInputFiles(FILES)
    await expect.poll(() => tiles.count()).toBe(2)
    await shot(p, `${size}-box`)
    await schedule()
    await expect.poll(async () => (await kept()).slice(before)).toEqual([['The door and the plan', ['plan.txt', 'door.png']]])
    await expect.poll(() => tiles.count()).toBe(0)
    expect(await box.inputValue()).toBe('')

    // No words, and its file is still going up: nothing is planned before it is there.
    slow = true
    await p.locator('.composer input[type=file]').first().setInputFiles(FILES[0]!)
    await expect.poll(() => tiles.count()).toBe(1)
    await schedule()
    await p.waitForTimeout(300)
    expect((await kept()).length).toBe(before + 1)
    expect(await tiles.count()).toBe(1)
    uploading.resolve()
    await expect.poll(async () => (await kept()).slice(before + 1)).toEqual([['', ['plan.txt']]])
    await expect.poll(() => tiles.count()).toBe(0)

    await p.locator('.scheduled-line, .schedule-line, button:has-text("scheduled")').first().click()
    await expect.poll(() => p.locator('.scheduled-file').allTextContents()).toEqual(expect.arrayContaining(['plan.txt', 'door.png', 'plan.txt']))
    await shot(p, `${size}-list`)
  } finally { await p.context().close() }
})

for (const back of ['after', 'before'] as const) test.skipIf(!behaviour)(`the chat left while a file goes up, and opened again ${back} it is scheduled: nothing of it waits in the box`, async () => {
  const p = await f.page('desktop', {})
  const answer = Promise.withResolvers<void>()
  await p.route('**/client/schedules', async (r) => { if (back === 'before' && r.request().method() === 'POST') await answer.promise; return r.fallback() })
  const uploading = Promise.withResolvers<void>()
  await p.route('**/client/uploads*', async (r) => { await uploading.promise; return r.fallback() })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.composer textarea').first().fill('With a plan')
    await p.locator('.composer input[type=file]').first().setInputFiles(FILES[0]!)
    await p.getByRole('button', { name: 'Add to message' }).click()
    await p.getByRole('menuitem', { name: 'Schedule message' }).click()
    await p.getByRole('menuitem', { name: /In 1 hour/ }).click()
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, f.demo.website.id)
    await p.getByPlaceholder('Message #website').waitFor()
    uploading.resolve()
    const said = p.getByText(/^Message scheduled for /), box = p.locator('.composer textarea').first()
    if (back === 'after') await said.waitFor()
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, f.demo.kimaki.id)
    await p.getByPlaceholder('Message #kimaki').waitFor()
    if (back === 'before') expect(await box.inputValue()).toBe('With a plan')
    answer.resolve()
    await said.waitFor()
    await expect.poll(() => box.inputValue()).toBe('')
    await expect.poll(() => p.locator('.upload-tiles li').count()).toBe(0)
    expect((await f.hub.schedules['rows']('channel_id = ?', [f.demo.kimaki.id])).slice(-1).map((s) => [s.content, s.files?.length])).toEqual([['With a plan', 1]])
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('a hub that keeps none says so, and the draft stays', async () => {
  const p = await f.page('desktop', {})
  try {
    await rewriteState(p, (s) => ({ ...s, features: s.features.filter((x: string) => x !== 'schedule-files') }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.composer textarea').first().fill('Words')
    await p.locator('.composer input[type=file]').first().setInputFiles(FILES[0]!)
    await p.getByRole('button', { name: 'Add to message' }).click()
    await p.getByRole('menuitem', { name: 'Schedule message' }).click()
    await p.getByText('Scheduled messages are text only. Remove the files to schedule it.').waitFor()
    expect(await p.locator('.composer textarea').first().inputValue()).toBe('Words')
  } finally { await p.context().close() }
})
