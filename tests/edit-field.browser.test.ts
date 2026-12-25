import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appKeyboard, behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const LONG = Array.from({ length: 8 }, (_, i) => `line ${i + 1} of a longer message`).join('\n')
const post = (p: Page, channel: string, contents: string[]) => p.evaluate(async ([id, all]) => {
  for (const content of all) await fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }) })
}, [channel, contents] as const)
// A phone edits in the message box's place, everything else in the message's row.
const FIELD = '.edit-box textarea, .composer[data-edit] textarea'
const row = (p: Page, text: string) => p.locator('.messages .message').filter({ hasText: text }).last()
const top = (p: Page, text: string) => row(p, text).evaluate((e) => Math.round(e.getBoundingClientRect().top))
const edit = async (p: Page, text: string) => {
  await row(p, text).dispatchEvent('contextmenu', { button: 2, clientX: 200, clientY: 400 })
  await p.getByRole('menuitem', { name: /^Edit/ }).or(p.getByRole('button', { name: /^Edit/ })).last().click()
  await p.locator('.sheet-layer').waitFor({ state: 'detached' })
  return p.locator(FIELD)
}

for (const [name, size, how] of [['a computer', 'desktop', {}], ['a phone', 'phone', { touch: true, ios: true }], ['an iPad', { width: 1366, height: 1024 }, { touch: true, ios: true }]] as const)
  test.skipIf(!behaviour)(`${name}: a message is edited in a field as tall as its words, in the chat's own text, from its end`, async () => {
    const p = await f.page(size, {}, how)
    try {
      const { id } = await f.demo.kimaki.threads.create({ name: 'Long words' })
      await f.go(p, `#/c/${id}`)
      await post(p, id, [LONG])
      const words = row(p, 'line 8').locator('.markdown').first()
      await words.waitFor()
      const said = await words.evaluate((e) => ({ size: getComputedStyle(e).fontSize, line: getComputedStyle(e).lineHeight, height: e.getBoundingClientRect().height }))
      const field = await edit(p, 'line 8')
      const at = () => field.evaluate((e: HTMLTextAreaElement) => ({ caret: e.selectionStart, hidden: e.scrollHeight - e.clientHeight, size: getComputedStyle(e).fontSize, line: getComputedStyle(e).lineHeight, height: e.getBoundingClientRect().height }))
      const now = await at()
      expect(now.caret, 'the caret').toBe(LONG.length)
      expect(now.hidden, 'words out of view').toBeLessThanOrEqual(0)
      // In a phone's message box the words have the box's own text.
      const own = size === 'phone' ? await p.locator('.composer:not([data-edit]) textarea').evaluate((e) => ({ size: getComputedStyle(e).fontSize, line: getComputedStyle(e).lineHeight })) : said
      expect([now.size, now.line]).toEqual([own.size, own.line])
      expect(now.height).toBeGreaterThanOrEqual(said.height)
      await p.keyboard.press('Shift+Enter')
      await p.keyboard.type('and one more')
      expect(await field.inputValue()).toBe(`${LONG}\nand one more`)
      expect((await at()).hidden, 'words out of view after a line more').toBeLessThanOrEqual(0)
    } finally { await p.context().close() }
  }, 60_000)

for (const [name, size, keyboard] of [['a phone', 'phone', 336], ['an iPad', { width: 1366, height: 1024 }, 420]] as const)
  test.skipIf(!behaviour)(`${name}, as the app: a message high on the screen is edited in view over the keyboard, and the chat is back in its place after`, async () => {
    const p = await f.page(size, {}, { touch: true, ios: true })
    try {
      const { id } = await f.demo.kimaki.threads.create({ name: 'High up' })
      await f.go(p, `#/c/${id}`)
      await p.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
      await post(p, id, Array.from({ length: 44 }, (_, i) => `message number ${i + 1}.`))
      await row(p, 'number 44.').waitFor()
      const list = p.locator('.messages').first()
      await expect.poll(() => list.evaluate((l) => l.scrollHeight - l.clientHeight - l.scrollTop)).toBeLessThanOrEqual(1)
      const high = await list.evaluate((l) => [...l.querySelectorAll('.message')].find((e) => e.getBoundingClientRect().top > l.getBoundingClientRect().top + 90)!.querySelector('.markdown')!.textContent!)
      const before = await top(p, high)
      const field = await edit(p, high)
      await appKeyboard(p, keyboard)
      await p.waitForTimeout(300)
      const inView = () => field.evaluate((e) => {
        const row = e.closest('.edit-box')
        if (!row) return e.closest('.composer-box')!.getBoundingClientRect().bottom <= innerHeight - 336 + 1
        const box = row.getBoundingClientRect(), view = e.closest('.messages')!.getBoundingClientRect(), foot = document.querySelector('.composer')!.getBoundingClientRect()
        return box.top >= view.top && box.bottom <= foot.top
      })
      await expect.poll(inView, { message: 'the field between the header and the message box' }).toBe(true)
      await p.keyboard.press('Escape')
      await appKeyboard(p, 0)
      await expect.poll(async () => Math.abs(await top(p, high) - before), { message: 'the message where it was' }).toBeLessThanOrEqual(3)
      await expect.poll(() => list.evaluate((l) => l.scrollHeight - l.clientHeight - l.scrollTop), { message: 'at the newest message again' }).toBeLessThanOrEqual(3)
    } finally { await p.context().close() }
  }, 60_000)

for (const [name, size, how] of [['a computer', 'desktop', {}], ['a phone', 'phone', { touch: true, ios: true }]] as const)
  test.skipIf(!behaviour)(`${name}: a file sent without words is given some by Edit${size === 'phone' ? '' : ', a voice note is passed over'}`, async () => {
    const p = await f.page(size, {}, how)
    try {
      const { id } = await f.demo.kimaki.threads.create({ name: 'Files alone' })
      await f.go(p, `#/c/${id}`)
      const give = async (name: string) => {
        await p.locator('.composer input[type=file]').first().setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(name) })
        if (size === 'phone') await p.locator('.composer').getByRole('button', { name: 'Send', exact: true }).tap()
        else await p.locator('.composer textarea').press('Enter')
      }
      await give('plan.txt')
      const sent = async () => { const all = await f.hub.twin.prisma.message.findMany({ where: { channelId: id }, orderBy: { id: 'asc' } }); return all.map((m) => [m.content, JSON.parse(m.attachments).length]) }
      await expect.poll(sent).toEqual([['', 1]])
      const file = p.locator(`#m-${(await f.hub.twin.prisma.message.findFirstOrThrow({ where: { channelId: id } })).id}`)
      await file.waitFor()
      let field = p.locator(FIELD)
      if (size === 'phone') field = await edit(p, 'plan.txt')
      else { await p.locator('.composer textarea').press('ArrowUp'); await field.waitFor() }
      expect(await field.inputValue()).toBe('')
      await field.pressSequentially('This is the plan')
      if (size === 'phone') await p.locator('.composer[data-edit]').getByRole('button', { name: 'Save', exact: true }).tap()
      else await field.press('Enter')
      await expect.poll(sent).toEqual([['This is the plan', 1]])
      await field.waitFor({ state: 'detached' })
      expect(await file.innerText()).toMatch(/This is the plan[\s\S]*plan\.txt/)
      if (size === 'phone') return
      await give('hum.txt')
      await expect.poll(sent).toEqual([['This is the plan', 1], ['', 1]])
      const hum = (await f.hub.twin.prisma.message.findMany({ where: { channelId: id }, orderBy: { id: 'desc' }, take: 1 }))[0]!
      await f.hub.twin.prisma.message.update({ where: { id: hum.id }, data: { flags: 1 << 13 } })
      await p.reload()
      await p.locator(`#m-${hum.id}`).waitFor()
      await p.locator('.composer textarea').press('ArrowUp')
      await expect.poll(() => field.inputValue()).toBe('This is the plan')
    } finally { await p.context().close() }
  }, 60_000)
