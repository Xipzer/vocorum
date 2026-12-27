// A name in a blue block does something. A command's, in a text or over what it answered, puts the command into the message box,
// ready for him to run, and never runs it. Where the chat's agent has no such command, and for a page of the server's there is
// not, the block is grey and no button. FOLD_ENGINE=webkit: the iPhone's engine.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { plainText } from '../web/src/command-text.ts'
import { ready, startFold, type Fold, type Size } from './fold-kit.ts'

const check = test.skipIf(!ready)
let f: Fold, room: { id: string }, feed: { id: string }, beside: { id: string }, card = ''
const bot = (channelId: string, content: string, options: object = {}) => f.hub.twin.simulateUserMessage({ channelId, userId: f.hub.options.config.botUserId, content, ...options })
/** An answer to a command he used: `name` over it. */
async function answer(channelId: string, content: string, name: string, extra?: object) {
  const { id } = await bot(channelId, content, extra && { extra })
  await f.hub.twin.prisma.message.update({ where: { id }, data: { interactionMetadata: JSON.stringify({ id: '77', type: 2, name, user: { id: f.owner, username: 'sam', global_name: 'Sam', discriminator: '0', avatar: null } }) } })
}
const TEXT = 'Use </pick-model:1>, </abort:2>, </water-plants:3> or </theme:4>.', PAGES = 'See <id:customize>, <id:browse>, <id:guide> and <id:linked-roles>.'
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  room = await f.demo.website.threads.create({ name: 'Checkout page' })
  feed = await f.demo.website.threads.create({ name: 'Garden log' })
  await f.hub.store.setOutputView(f.owner, feed.id, true)
  const under = await f.demo.website.send('Which beds are free?')
  card = under.id
  beside = await under.startThread({ name: 'Free beds' })
  for (const { id } of [room, feed, beside, f.demo.website]) {
    await bot(id, TEXT)
    await bot(id, PAGES)
    await answer(id, 'The run is stopped.', 'abort')
    await answer(id, 'Water is on its way.', 'water-plants')
    await answer(id, 'Looked at.', 'abort', { type: 23 })
  }
}, 120_000)
afterAll(async () => { await f?.stop() })

const SIZES = [['phone', 'phone'], ['tablet', { width: 1024, height: 1366 }], ['desktop', 'desktop']] as [string, Size][]
async function open(size: string, view: Size, hash: string) {
  const p = await f.page(view, {}, size === 'desktop' ? {} : { touch: true, ios: true }), asked: string[] = []
  p.on('request', (r) => { if (r.method() === 'POST' && /\/(messages|commands|interactions)(\?|$)/.test(r.url())) asked.push(new URL(r.url()).pathname) })
  await f.go(p, hash)
  return { p, asked, press: (l: Locator) => (size === 'desktop' ? l.click() : l.tap()) }
}
const box = (p: Page) => p.locator('.composer textarea').first(), inBox = (p: Page) => box(p).inputValue().then((text) => plainText(text).trim())
const inText = (p: Page, name: string) => p.locator('.markdown .command-mention', { hasText: name })
const used = (p: Page, said: string) => p.locator('.message', { hasText: said }).locator('.used-command')
const look = (l: Locator) => l.evaluate((e) => { const s = getComputedStyle(e); return [s.color, s.backgroundColor] })
const tokens = (p: Page, color: string, ground: string) => p.evaluate(([c, g]) => { const e = document.createElement('i'); e.style.cssText = `color: ${c}; background: ${g}`; document.body.append(e); const s = getComputedStyle(e), v = [s.color, s.backgroundColor]; e.remove(); return v }, [color, ground])
const grey = (p: Page) => tokens(p, 'var(--text-muted)', 'rgb(var(--tint-rgb) / 0.06)')

for (const [size, view] of SIZES) check(`${size}: a command pressed by its name stands in the message box, with its option, and does not run`, async () => {
  const { p, asked, press } = await open(size, view, `#/c/${room.id}`)
  try {
    const pick = inText(p, 'pick-model')
    await pick.waitFor()
    await press(pick)
    // As from the list: the caret in what it needs.
    await expect.poll(() => inBox(p)).toBe('/pick-model model:')
    await expect.poll(() => box(p).evaluate((e) => document.activeElement === e)).toBe(true)
    await p.locator('.slash-head-line').waitFor()
    // Pressed again it stays as it is, and one with nothing in it yet makes room for the next.
    await press(pick)
    expect(await inBox(p)).toBe('/pick-model model:')
    await press(used(p, 'The run is stopped.'))
    await expect.poll(() => inBox(p)).toBe('/abort')
    expect(asked).toEqual([])
    expect(await p.locator('.snackbar').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

for (const [size, view] of [SIZES[0]!, SIZES[2]!]) check(`${size}: what he has begun to write stays, and he is told why`, async () => {
  const { p, asked, press } = await open(size, view, `#/c/${room.id}`), says = () => p.locator('.snackbar').allInnerTexts().then((all) => all.join(' '))
  try {
    await inText(p, 'abort').waitFor()
    await box(p).fill('Is the shed dry?')
    await press(inText(p, 'abort'))
    await expect.poll(says).toContain('Keep or clear your draft first.')
    expect(await box(p).inputValue()).toBe('Is the shed dry?')
    // So do the words in a command's option.
    await box(p).fill('')
    await press(inText(p, 'pick-model'))
    await expect.poll(() => inBox(p)).toBe('/pick-model model:')
    await p.keyboard.type('gpt')
    await expect.poll(() => inBox(p)).toBe('/pick-model model: gpt')
    await press(used(p, 'The run is stopped.'))
    await p.waitForTimeout(150)
    expect(await inBox(p)).toBe('/pick-model model: gpt')
    expect(asked).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

for (const [size, view] of SIZES) check(`${size}: a command the chat does not take, one of a menu, and a page there is not are grey and no button`, async () => {
  const { p, press } = await open(size, view, `#/c/${room.id}`)
  try {
    const none = await grey(p), page = (name: string) => p.locator('.markdown .mention', { hasText: name })
    await inText(p, 'water-plants').waitFor()
    // Also one named as one of the app's own: it was another's.
    for (const pill of [inText(p, 'water-plants'), inText(p, 'theme'), used(p, 'Water is on its way.'), used(p, 'Looked at.'), page('Browse Channels'), page('Server Guide'), page('Linked Roles')]) {
      const name = await pill.innerText()
      expect(await look(pill), name).toEqual(none)
      expect(await pill.getAttribute('role'), name).toBe(null)
      if (size === 'desktop') { await pill.hover(); await p.waitForTimeout(200); expect(await look(pill), `${name}, under the mouse`).toEqual(none) }
    }
    await press(used(p, 'Water is on its way.'))
    expect(await inBox(p)).toBe('')
    for (const pill of [inText(p, 'abort'), used(p, 'The run is stopped.'), page('Channels & Roles')]) {
      expect(await look(pill)).not.toEqual(none)
      expect(await pill.getAttribute('role')).toBe('button')
    }
    if (size !== 'desktop') {
      // A finger hits it above and beside too, but not in the line of the writer's name, and its line is where the grey one's is.
      const at = (pill: Locator) => pill.evaluate((e) => {
        const r = e.getBoundingClientRect(), row = e.closest('.message')!.getBoundingClientRect(), hit = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('.used-command') === e
        return { hit: [hit(r.left + 9, r.top - 7), hit(r.left + 9, r.bottom + 1), hit(r.right + 6, r.top + 9)], name: hit(r.left + 9, r.bottom + 5), top: r.top - row.top, height: row.height }
      })
      const [blue, muted] = [await at(used(p, 'The run is stopped.')), await at(used(p, 'Water is on its way.'))]
      expect(blue).toEqual({ ...muted, hit: [true, true, true], name: false })
      expect(muted.hit).toEqual([false, false, false])
      // Where he has the messages close together it leaves alone what stands above.
      await p.evaluate(() => document.documentElement.style.setProperty('--group-gap', '0px'))
      expect((await at(used(p, 'The run is stopped.'))).hit).toEqual([false, true, true])
    }
    await press(page('Channels & Roles'))
    await p.getByRole('heading', { name: 'Channels', exact: true }).first().waitFor()
  } finally { await p.context().close() }
}, 60_000)

check('in a chat without a message box no command is blue', async () => {
  const { p } = await open('desktop', 'desktop', `#/c/${feed.id}`)
  try {
    await inText(p, 'abort').waitFor()
    expect(await box(p).count()).toBe(0)
    const none = await grey(p)
    for (const pill of [inText(p, 'abort'), used(p, 'The run is stopped.')]) {
      expect(await look(pill)).toEqual(none)
      expect(await pill.getAttribute('role')).toBe(null)
    }
  } finally { await p.context().close() }
}, 60_000)

check('a key presses it too, and with a thread beside its channel each goes into its own box', async () => {
  const { p } = await open('desktop', { width: 1600, height: 1000 }, `#/c/${f.demo.website.id}`)
  try {
    const main = p.locator('.app > .chat'), pane = p.locator('.chat.split'), words = (chat: Locator) => chat.locator('.composer textarea').inputValue().then((text) => plainText(text).trim())
    await main.locator('.command-mention', { hasText: 'abort' }).focus()
    await p.keyboard.press('Enter')
    await expect.poll(() => words(main)).toBe('/abort')
    await main.locator(`#m-${card} .thread-card`).click()
    await pane.locator('.command-mention', { hasText: 'pick-model' }).click()
    await expect.poll(() => words(pane)).toBe('/pick-model model:')
    expect(await words(main)).toBe('/abort')
    await main.locator('.command-mention', { hasText: 'pick-model' }).click()
    await expect.poll(() => words(main)).toBe('/pick-model model:')
  } finally { await p.context().close() }
}, 60_000)
