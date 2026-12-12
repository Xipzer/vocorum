// A file arriving in the normal box while it holds a command belongs to
// that command alone. Check what the bot and the next chat message receive.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, IOS_APP_FEATURES, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const received: Array<string | undefined> = []
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const note = { type: 3, name: 'note', description: 'Caption', required: true }
  const file = { type: 11, name: 'file', description: 'Source file' }
  for (const [name, options] of [['submit-file', [note, file]], ['text-only', [note]]] as const) {
    await f.demo.bot.application!.commands.create({ name, description: 'Submit a report', options: [...options] }, f.hub.options.config.guildId)
  }
  f.demo.bot.on('interactionCreate', i => {
    if (i.isChatInputCommand() && i.commandName === 'submit-file') received.push(i.options.getAttachment('file')?.name)
  })
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const box = (p: Page) => p.locator('.composer textarea').first()
// A command goes as Discord's does: Escape (or Backspace at its name; the header has no x, 1f2d3c66).
// The box is then empty.
const cancelCommand = async (p: Page) => {
  // Escape closes an option's open choices first, as Discord's, and removes the command only when
  // none are open: so the choices are closed first when they show, then one Escape removes it.
  await box(p).focus()
  const choices = p.locator('.slash-choices')
  if (await choices.count()) {
    await box(p).press('Escape')
    await expect.poll(() => choices.count()).toBe(0)
  }
  await box(p).press('Escape')
  await expect.poll(() => box(p).inputValue()).toBe('')
}
async function pick(p: Page, name: string, navigate = true) {
  if (navigate) await f.go(p, `#/c/${f.demo.website.id}`)
  await box(p).fill(`/${name}`)
  await p.getByRole('listbox', { name: 'Commands' }).locator('.slash-item', { hasText: `/${name}` }).first().click()
  await p.locator('.slash-head').waitFor()
  await box(p).pressSequentially('draft')
}

function offer(p: Page, how: 'drop' | 'paste' | 'chat', ...names: string[]) {
  const target = how === 'chat' ? p.locator('.chat-history').first() : box(p)
  return target.evaluate((el, { how, names }) => {
    const data = new DataTransfer()
    for (const name of names) data.items.add(new File(['sample'], name, { type: 'text/plain' }))
    const init = { bubbles: true, cancelable: true }
    el.dispatchEvent(how === 'paste' ? new ClipboardEvent('paste', { ...init, clipboardData: data }) : new DragEvent('drop', { ...init, dataTransfer: data }))
  }, { how, names })
}

async function nextMessage(p: Page, text: string) {
  await p.locator('.slash-head').waitFor({ state: 'detached' })
  await box(p).fill(text)
  const posted = p.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(`/client/channels/${f.demo.website.id}/messages`))
  if (p.viewportSize()!.width < 600) await p.getByRole('button', { name: 'Send', exact: true }).click()
  else await box(p).press('Enter')
  const message = await (await posted).json()
  expect(message.content).toBe(text)
  expect(message.attachments ?? []).toEqual([])
}

for (const how of ['paste', 'drop'] as const) test.skipIf(!behaviour)(`${how} fills the command file option once and stays off the next message`, async () => {
  const phone = how === 'paste'
  const p = await f.page(phone ? 'phone' : 'desktop', {}, { ios: phone })
  try {
    await pick(p, 'submit-file')
    const name = `${how}.txt`, start = received.length
    const uploaded = p.waitForResponse(r => r.url().endsWith('/client/uploads'))
    await offer(p, how, name)
    await uploaded
    expect(await box(p).inputValue()).toBe(`/submit-file note: draft file: ${name}`)
    await expect.poll(() => p.locator('.slash-head-line').textContent()).toBe('Source file')
    if (phone) await p.getByRole('button', { name: 'Run command' }).click()
    else await box(p).press('Enter')
    await nextMessage(p, `plain after ${how}`)
    expect(received.slice(start)).toEqual([name])
  } finally { await p.context().close() }
}, 45_000)

test.skipIf(!behaviour)('a command without a file option declines chat drops and pastes without attaching to the next message', async () => {
  const p = await f.page()
  try {
    await pick(p, 'text-only')
    const uploads: string[] = []
    p.on('request', r => { if (r.url().endsWith('/client/uploads')) uploads.push(r.method()) })
    await offer(p, 'chat', 'dropped.txt')
    await offer(p, 'paste', 'pasted.txt')
    await p.getByText('This command doesn’t take files.', { exact: true }).first().waitFor()
    expect(await box(p).inputValue()).toBe('/text-only note: draft')
    await cancelCommand(p)
    await nextMessage(p, 'after cancellation')
    expect(uploads).toEqual([])
  } finally { await p.context().close() }
}, 45_000)

test.skipIf(!behaviour)('a multi-file drop is declined as a whole; a later paste cannot replace a filled option', async () => {
  const p = await f.page()
  try {
    await pick(p, 'submit-file')
    const uploads: string[] = []
    p.on('request', r => { if (r.url().endsWith('/client/uploads')) uploads.push(r.method()) })
    await offer(p, 'drop', 'one.txt', 'two.txt')
    await p.getByText('No files added. Add one file at a time.', { exact: true }).first().waitFor()
    expect(await box(p).inputValue()).toBe('/submit-file note: draft')
    const uploaded = p.waitForResponse(r => r.url().endsWith('/client/uploads'))
    await offer(p, 'chat', 'chosen.txt')
    await uploaded
    await expect.poll(() => p.locator('.slash-head-line').textContent()).toBe('Source file')
    await offer(p, 'paste', 'unexpected.txt')
    await p.getByText('File not added. Choose a file option in the command.', { exact: true }).first().waitFor()
    expect(await box(p).inputValue()).toBe('/submit-file note: draft file: chosen.txt')
    await cancelCommand(p)
    await nextMessage(p, 'after removing the file command')
    expect(uploads).toEqual(['POST'])
  } finally { await p.context().close() }
}, 45_000)

test.skipIf(!behaviour)('phone app: the message drawer cannot open behind a command or appear on cancellation', async () => {
  const p = await f.page('phone', {}, { ios: true })
  try {
    await pick(p, 'submit-file')
    const add = p.getByRole('button', { name: 'Add to message' })
    if (await add.isVisible()) await add.tap()
    expect.soft(await add.isVisible()).toBe(false)
    expect(await p.locator('.attach-sheet').count()).toBe(0)
    await cancelCommand(p)
    await add.waitFor()
    expect(await p.locator('.attach-sheet').count()).toBe(0)
    await add.tap()
    await p.getByRole('region', { name: 'Add to message' }).waitFor()
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('phone app: a late Photos selection cannot attach to the message after a command', async () => {
  const p = await f.page('phone', {}, { ios: [...IOS_APP_FEATURES, 'photos', 'photos-pick'] })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.evaluate(() => {
      const shell = (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__
      const invoke = shell.invoke.bind(shell)
      shell.invoke = async (cmd, args) => {
        if (cmd === 'photos_status') return 'granted'
        if (cmd === 'photos_recent') return []
        if (cmd !== 'photos_pick') return invoke(cmd, args)
        document.documentElement.dataset.picking = 'yes'
        await new Promise<void>(resolve => window.addEventListener('finish-pick', () => resolve(), { once: true }))
        return [{ id: 'later', kind: 'image', name: 'later.jpg' }]
      }
    })
    await p.getByRole('button', { name: 'Add to message' }).tap()
    await p.locator('.attach-bar').getByRole('button', { name: 'Photos' }).tap()
    await p.waitForFunction(() => document.documentElement.dataset.picking === 'yes')
    await pick(p, 'text-only', false)
    await cancelCommand(p)
    await p.evaluate(() => window.dispatchEvent(new Event('finish-pick')))
    await p.getByText('Photos not added. The message box changed. Choose them again.', { exact: true }).first().waitFor()
    expect(await p.locator('.footer .upload-thumb').count()).toBe(0)
    await nextMessage(p, 'plain after the delayed photo')
  } finally { await p.context().close() }
}, 45_000)
