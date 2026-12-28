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

// From the screen's upper half it rose out of view with the list and glided back in; further down, the keyboard lay over it first.
for (const [where, share] of [['high', 0.1], ['low', 0.8]] as const)
  test.skipIf(!behaviour)(`an iPad, as the app: a message ${where} on the screen goes one way into its place over the keyboard, and one way back`, async () => {
    const p = await f.page({ width: 1024, height: 1366 }, {}, { touch: true, ios: true })
    try {
      const { id } = await f.demo.kimaki.threads.create({ name: `One way ${where}` })
      await f.go(p, `#/c/${id}`)
      await p.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
      await post(p, id, Array.from({ length: 60 }, (_, i) => `message number ${i + 1}.`))
      await row(p, 'number 60.').waitFor()
      const list = p.locator('.messages').first()
      await expect.poll(() => list.evaluate((l) => l.scrollHeight - l.clientHeight - l.scrollTop)).toBeLessThanOrEqual(1)
      const words = await list.evaluate((l, share) => { const b = l.getBoundingClientRect(); return [...l.querySelectorAll('.message')].find((e) => e.getBoundingClientRect().top > b.top + b.height * share)!.querySelector('.markdown')!.textContent! }, share)
      await edit(p, words)
      await p.waitForTimeout(600)
      const film = (up: number) => p.evaluate(async (up) => {
        const root = document.documentElement, box = document.querySelector('.messages .edit-box')!, header = document.querySelector('.chat-header')!.getBoundingClientRect().bottom
        const y = () => { const b = box.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom)] as [number, number] }
        const seen = [y()]
        root.dataset['kbAt'] = String(Date.now())
        for (const [k, v] of [['duration', '250ms'], ['height', `${up}px`], ['cover', `${up}px`]] as const) root.style.setProperty(`--kb-${k}`, v)
        root.dataset['kb'] = up ? 'open' : 'closed'
        for (const end = performance.now() + 1500; performance.now() < end;) { await new Promise(requestAnimationFrame); seen.push(y()) }
        return { seen, header, foot: innerHeight - up }
      }, up)
      /** Each move against the way it goes as a whole. */
      const back = (tops: number[]) => { const way = Math.sign(tops.at(-1)! - tops[0]!); return Math.max(0, ...tops.slice(1).map((t, i) => (way ? -way * (t - tops[i]!) : Math.abs(t - tops[i]!)))) }
      const { seen, header, foot } = await film(420), tops = seen.map(([top]) => top)
      expect(Math.min(...tops), 'never under the header').toBeGreaterThanOrEqual(header)
      expect(seen.at(-1)![1], 'over the message box').toBeLessThanOrEqual(foot)
      expect(back(tops), `one way: ${tops.join(' ')}`).toBeLessThanOrEqual(2)
      const down = (await film(0)).seen.map(([top]) => top)
      expect(back(down), `one way back: ${down.join(' ')}`).toBeLessThanOrEqual(2)
      expect(Math.abs(down.at(-1)! - tops[0]!), 'where it was').toBeLessThanOrEqual(2)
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
