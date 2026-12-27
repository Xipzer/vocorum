// A file arriving in the normal box while it holds a command belongs to
// that command alone. Check what the bot and the next chat message receive.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { plainText } from '../web/src/command-text.ts'
import { appKeyboard, behaviour, IOS_APP_FEATURES, startFold, type Fold } from './fold-kit.ts'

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
// What is in the box, with ordinary spaces for the room round its chips.
const words = async (p: Page) => plainText(await box(p).inputValue())
// The value of the command in the box: its chip has ended once it was sent, and what is typed behind it is in none.
const inValue = (p: Page, from = 'draft'.length) => box(p).evaluate((el: HTMLTextAreaElement, from) => {
  const at = el.value.indexOf('draft')
  el.focus()
  el.setSelectionRange(at + from, at + 'draft'.length)
}, from)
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

for (const theme of ['vocorum', 'dark'] as const) test.skipIf(!behaviour)(`a damaged command cannot hide the valid review or dispatch itself (${theme})`, async () => {
  const p = await f.page('desktop', { theme })
  try {
    let sent = 0
    await p.context().route('**/client/commands', route => {
      if (route.request().method() !== 'POST') return route.continue()
      sent++
      return route.fulfill({ status: 503 })
    })
    await pick(p, 'text-only')
    await box(p).press('Enter')
    await p.locator('.slash-error').waitFor()
    const damaged = await p.evaluate(() => {
      const key = Object.keys(localStorage).find(k => k.startsWith('outbox:command:'))!
      const form = JSON.parse(localStorage.getItem(key)!)
      const entries = [{ name: {} }, { picked: { option: null } }, { files: { file: null } }].map((change, i) => [key + i, JSON.stringify({ ...form, ...change })] as const)
      for (const [k, v] of entries) localStorage.setItem(k, v)
      return entries
    })
    await p.reload()
    const review = p.getByRole('button', { name: 'Review /text-only' })
    await expect.poll(() => review.count(), { timeout: 4000 }).toBe(1)
    await review.click()
    expect(await box(p).inputValue()).toContain('draft')
    expect(sent).toBe(1)
    expect(await p.evaluate(items => items.every(([k,v]) => localStorage.getItem(k) === v), damaged)).toBe(true)
  } finally { await p.context().close() }
})

for (const outcome of ['acknowledged', 'dismissed', 'replaced'] as const) test.skipIf(!behaviour)(`a second tab keeps its words but cannot resend after the command is ${outcome}`, async () => {
  const a = await f.page('desktop', { theme: outcome === 'dismissed' ? 'dark' : 'vocorum' })
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  let sends = 0
  try {
    await a.context().route('**/client/commands', async route => {
      if (route.request().method() !== 'POST') return route.continue()
      sends++
      if (outcome !== 'acknowledged') return route.fulfill({ status: 503 })
      const response = await route.fetch()
      await wait
      await route.fulfill({ response })
    })
    await pick(a, 'text-only')
    await box(a).press('Enter')
    await expect.poll(() => sends).toBe(1)
    const b = await a.context().newPage()
    await f.go(b, `#/c/${f.demo.website.id}`)
    await b.getByRole('button', { name: 'Review /text-only' }).click()
    await box(b).press('End')
    await box(b).pressSequentially(' revised')
    const written = await words(b)
    expect(written).toContain('draft revised')
    if (outcome === 'acknowledged') {
      release()
      await a.locator('.slash-head').waitFor({ state: 'detached' })
    } else {
      await a.locator('.slash-error').waitFor()
      if (outcome === 'dismissed') {
        await cancelCommand(a)
        await a.getByRole('button', { name: 'Dismiss', exact: true }).click()
        await a.getByRole('button', { name: 'Review /text-only' }).waitFor({ state: 'detached' })
      } else {
        await box(a).press('Enter')
        await expect.poll(() => sends).toBe(2)
      }
    }
    const before = sends
    await box(b).press('Enter')
    await expect.poll(async () => sends > before || (await b.locator('.slash-error').allTextContents()).some(s => s.includes('another window'))).toBe(true)
    expect(sends).toBe(before)
    expect((await words(b)).trimEnd()).toBe(written)
  } finally { release(); await a.context().close() }
}, 45_000)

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
    expect(await words(p)).toBe(`/submit-file note: draft file: ${name} `)
    await expect.poll(() => p.locator('.slash-head-line').textContent()).toBe('Submit a report')
    if (phone) await p.getByRole('button', { name: 'Run command' }).click()
    else await box(p).press('Enter')
    await nextMessage(p, `plain after ${how}`)
    expect(received.slice(start)).toEqual([name])
  } finally { await p.context().close() }
}, 45_000)

test.skipIf(!behaviour)('a failed command retains its file through reload and replaces the stale upload on explicit retry', async () => {
  const p = await f.page('phone', {}, { ios: true })
  try {
    const uploads: string[] = []
    const ids: string[] = []
    await p.route('**/client/uploads', async route => {
      const body = route.request().postDataBuffer()!
      uploads.push(body.toString().includes('sample') ? 'sample' : 'missing')
      // Keep fold-kit's WebKit localhost session route in the chain.
      await route.fallback()
    })
    await p.route('**/client/commands', async route => {
      if (route.request().method() !== 'POST') return route.fallback()
      ids.push(route.request().postDataJSON().options.find((o: { name: string }) => o.name === 'file').value)
      if (ids.length === 1 || ids[0] === ids.at(-1)) return route.fulfill({ status: 410 })
      return route.fallback()
    })
    await pick(p, 'submit-file')
    await offer(p, 'paste', 'saved.txt')
    const run = p.getByRole('button', { name: 'Run command' })
    await run.click()
    await expect.poll(() => ids.length).toBe(1)
    await p.reload()
    await p.getByRole('button', { name: 'Review /submit-file' }).click()
    await run.waitFor()
    expect(uploads).toEqual(['sample'])
    expect(ids).toHaveLength(1)
    await run.click()
    await expect.poll(() => ids.length).toBe(2)
    expect(uploads).toEqual(['sample', 'sample'])
    expect(ids[1]).not.toBe(ids[0])
    await p.locator('.slash-head').waitFor({ state: 'detached' })
    expect(received.at(-1)).toBe('saved.txt')
  } finally { await p.context().close() }
}, 45_000)

test.skipIf(!behaviour)('an explicit second run of an edited command uses fresh file bytes after acknowledgement', async () => {
  const p = await f.page('phone', {}, { ios: true })
  const gate = Promise.withResolvers<void>()
  const ids: string[] = [], uploaded: boolean[] = []
  try {
    await p.route('**/client/uploads', route => {
      uploaded.push(route.request().postDataBuffer()!.includes(Buffer.from('sample')))
      return route.fulfill({ json: { id: String(uploaded.length), filename: 'kept.txt' } })
    })
    await p.route('**/client/commands', async route => {
      if (route.request().method() !== 'POST') return route.fallback()
      const opts = route.request().postDataJSON().options
      ids.push(opts.find((o: {name: string}) => o.name === 'file').value)
      await gate.promise
      return route.fulfill({ json: { acknowledged: true, interactionId: String(ids.length) } })
    })
    await pick(p, 'submit-file')
    await offer(p, 'paste', 'kept.txt')
    expect(await words(p)).toContain('file: kept.txt')
    const run = p.getByRole('button', { name: 'Run command' })
    await run.tap()
    await expect.poll(async () => ({ ids, uploaded, alert: await p.locator('.slash-error').allTextContents() }), {timeout: 3000}).toEqual({ ids: ['1'], uploaded: [true], alert: [] })
    await box(p).fill('/submit-file note: revised file: kept.txt')
    gate.resolve()
    await p.locator('.slash-send:disabled').waitFor({ state: 'detached' })
    expect(await words(p)).toBe('/submit-file note: revised file: kept.txt')
    expect(uploaded).toEqual([true])
    await run.tap()
    await expect.poll(() => ids.length).toBe(2)
    expect(ids).toEqual(['1', '2'])
    expect(uploaded).toEqual([true, true])
    await expect.poll(() => box(p).inputValue()).toBe('')
  } finally { gate.resolve(); await p.context().close() }
})

test.skipIf(!behaviour)('a command without a file option declines chat drops and pastes without attaching to the next message', async () => {
  const p = await f.page()
  try {
    await pick(p, 'text-only')
    const uploads: string[] = []
    p.on('request', r => { if (r.url().endsWith('/client/uploads')) uploads.push(r.method()) })
    await offer(p, 'chat', 'dropped.txt')
    await offer(p, 'paste', 'pasted.txt')
    await p.getByText('This command doesn’t take files.', { exact: true }).first().waitFor()
    expect(await words(p)).toBe('/text-only note: draft')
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
    expect(await words(p)).toBe('/submit-file note: draft')
    const uploaded = p.waitForResponse(r => r.url().endsWith('/client/uploads'))
    await offer(p, 'chat', 'chosen.txt')
    await uploaded
    await expect.poll(() => p.locator('.slash-head-line').textContent()).toBe('Submit a report')
    await offer(p, 'paste', 'unexpected.txt')
    await p.getByText('File not added. Choose a file option in the command.', { exact: true }).first().waitFor()
    expect(await words(p)).toBe('/submit-file note: draft file: chosen.txt ')
    await cancelCommand(p)
    await nextMessage(p, 'after removing the file command')
    expect(uploads).toEqual(['POST'])
  } finally { await p.context().close() }
}, 45_000)

for (const theme of ['vocorum', 'dark']) {
  const shot = async (p: Page, name: string) => {
    const dir = process.env['HUB_SCREENSHOTS']
    if (dir) await p.screenshot({ path: `${dir}/${name}-${theme}-${p.viewportSize()!.width}.png` })
  }

  test.skipIf(!behaviour)(`an acknowledgement must not erase newer words in the same command ${theme}`, async () => {
    const p = await f.page({ width: 834, height: 1194 }, { theme }, { ios: true, touch: true })
    const gate = Promise.withResolvers<void>()
    const submitted: string[] = []
    try {
      await p.route('**/client/commands', async route => {
        if (route.request().method() !== 'POST') return route.fallback()
        submitted.push(route.request().postDataJSON().options[0].value)
        await gate.promise
        await route.fulfill({ json: { acknowledged: true, interactionId: String(submitted.length) } })
      })
      await pick(p, 'text-only')
      const run = p.getByRole('button', { name: 'Run command' })
      await run.tap()
      await expect.poll(() => submitted).toEqual(['draft'])
      await inValue(p)
      await p.keyboard.insertText(' revised')
      const revised = await box(p).inputValue()
      expect(revised).toContain('draft revised')
      gate.resolve()
      await p.locator('.slash-send:disabled').waitFor({ state: 'detached' })
      await shot(p, 'command-edited')
      expect(await box(p).inputValue()).toBe(revised)
      expect(await run.isEnabled()).toBe(true)
      await run.tap()
      await expect.poll(() => submitted).toEqual(['draft', 'draft revised'])
      await expect.poll(() => box(p).inputValue()).toBe('')
    } finally { gate.resolve(); await p.context().close() }
  })

  test.skipIf(!behaviour)(`a command answer during composition does not replace the marked range under the switcher ${theme}`, async () => {
    const p = await f.page('desktop', { theme })
    const gate = Promise.withResolvers<void>()
    const submitted: string[] = []
    try {
      await p.route('**/client/commands', async route => {
        if (route.request().method() !== 'POST') return route.fallback()
        submitted.push(route.request().postDataJSON().options[0].value)
        await gate.promise
        await route.fulfill({ json: { acknowledged: true, interactionId: String(submitted.length) } })
      })
      await pick(p, 'text-only')
      const field = box(p)
      await field.press('Enter')
      await expect.poll(() => submitted).toEqual(['draft'])
      const before = await field.inputValue()
      await inValue(p, 0)
      await field.evaluate((el) => el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })))
      await p.keyboard.press('Control+k')
      const search = p.locator('.switcher input')
      await search.fill('Different field')
      gate.resolve()
      // The answer is here once the run is no longer kept; a computer has no Send that would show it.
      await expect.poll(() => p.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('outbox:command:')).length)).toBe(0)
      await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      await shot(p, 'answer-under-switcher')
      expect(await search.inputValue()).toBe('Different field')
      expect(await search.evaluate(el => el === document.activeElement)).toBe(true)
      await field.evaluate(el => el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })))
      await p.keyboard.press('Escape')
      await search.waitFor({ state: 'detached' })
      await shot(p, 'answer-return')
      expect(await field.inputValue()).toBe(before)
      await p.keyboard.insertText('新しい')
      expect(await field.inputValue()).toBe(before.replace('draft', '新しい'))
      expect(submitted).toEqual(['draft'])
      await field.press('Enter')
      await expect.poll(() => submitted).toEqual(['draft', '新しい'])
      await expect.poll(() => field.inputValue()).toBe('')
    } finally { gate.resolve(); await p.context().close() }
  })

  test.skipIf(!behaviour)(`a delayed Files choice cannot fill a different command ${theme}`, async () => {
    const p = await f.page('phone', { theme }, { ios: true })
    try {
      let uploads = 0
      await p.route('**/client/uploads', route => { uploads++; return route.fulfill({ json: { id: '123', filename: 'old.txt' } }) })
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.composer .attach').tap()
      const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.locator('.attach-bar').getByText('Files', {exact:true}).tap()])
      await pick(p, 'submit-file', false)
      const form = await box(p).inputValue()
      await chooser.setFiles({ name: 'old.txt', mimeType: 'text/plain', buffer: Buffer.from('synthetic') })
      await shot(p, 'late-files')
      expect.soft(await box(p).inputValue()).toBe(form)
      expect(uploads).toBe(0)
      await cancelCommand(p)
      expect(await p.locator('.footer .upload-thumb').count()).toBe(0)
    } finally { await p.context().close() }
  })

  for (const size of [{width: 834, height: 1194}, {width: 1376, height: 1032}]) {
    test.skipIf(!behaviour)(`tablet drawer to typing and selection paste ${theme} ${size.width}`, async () => {
      const p = await f.page(size, { theme }, { ios:true, touch:true })
      try {
        await f.go(p, `#/c/${f.demo.website.id}`)
        const field = box(p)
        await field.fill('keep fragile tail')
        await field.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(5, 12))
        await appKeyboard(p, 330)
        const plus = p.locator('.composer .attach')
        await plus.tap()
        await appKeyboard(p, 0)
        await p.locator('.attach-bar').waitFor()
        await shot(p, 'drawer')
        expect(await field.evaluate(el => el === document.activeElement)).toBe(false)
        await p.evaluate(() => {
          const d = new DataTransfer()
          d.setData('text/plain', 'pasted 🧭\nnext')
          document.body.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: d }))
        })
        await p.locator('.attach-sheet').waitFor({state:'detached'})
        await p.keyboard.press('x')
        await shot(p, 'pasted')
        expect(await field.inputValue()).toBe('keep pasted 🧭\nnextx tail')
        expect(await field.evaluate(el => el === document.activeElement && scrollY === 0)).toBe(true)
        await p.reload()
        expect(await field.inputValue()).toBe('keep pasted 🧭\nnextx tail')
      } finally { await p.context().close() }
    })
  }
}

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
