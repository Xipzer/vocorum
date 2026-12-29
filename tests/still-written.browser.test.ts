// An agent is still writing in the message he works with: its answer grows twenty times a second. What he has selected in it stays
// selected, and what he was asked about it stays until he answers: each growth used to end both. What he did not see (other words
// in their place) ends them as before (message-dialog-lifetime).
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })

type Size = 'phone' | 'desktop'
const HEAD = 'The first paragraph stands here complete and says what was done.\n\nThe second one has **bold words** and `code` in it.\n\n'
/** An answer in a thread of its own, or in the channel, open before him. */
async function answer(size: Size, tail: string, channel = false) {
  const chat = channel ? f.demo.website : await f.demo.kimaki.threads.create({ name: `Still written ${Math.random().toString(36).slice(2, 7)}` })
  const said = await chat.send(HEAD + tail), p = await f.page(size, {}, size === 'phone' ? { touch: true } : undefined)
  await f.go(p, `#/c/${chat.id}`)
  const row = p.locator(`#m-${said.id}`)
  await row.getByText('The first paragraph').waitFor()
  await p.waitForTimeout(300)
  let text = HEAD + tail, n = 0, on = false
  /** It goes on by the clock until this is called; then all of it is drawn. */
  const writes = () => {
    on = true
    const edits: Array<Promise<unknown>> = []
    const run = (async () => { while (on) { text += ` w${n++}`; edits.push(said.edit(text).catch(() => { on = false })); await new Promise((r) => setTimeout(r, 50)) } })()
    return async (drawn = true) => { on = false; await run; await Promise.all(edits); if (drawn) await row.getByText(`w${n - 1}`).first().waitFor() }
  }
  return { p, chat, said, row, writes, words: () => text, close: () => { on = false; return p.context().close() } }
}
/** Over the letters from `from` to `to` with the mouse, up on `at`. */
async function drag(p: Page, id: string, from: string, to: string, during?: () => Promise<unknown>) {
  const where = (words: string, end: boolean) => p.evaluate(({ id, words, end }) => {
    const walk = document.createTreeWalker(document.getElementById(`m-${id}`)!, NodeFilter.SHOW_TEXT)
    while (walk.nextNode()) {
      const text = walk.currentNode as Text, i = text.data.indexOf(words)
      if (i < 0) continue
      const r = document.createRange()
      r.setStart(text, end ? i + words.length - 1 : i)
      r.setEnd(text, end ? i + words.length : i + 1)
      const box = r.getBoundingClientRect()
      return { x: end ? box.right - 0.5 : box.left + 0.5, y: box.top + box.height / 2 }
    }
    throw new Error(`No ${words}`)
  }, { id, words, end })
  // Where it stands still: a line that has just come may be on its way in.
  const at = async (words: string, end: boolean) => {
    for (let was = await where(words, end); ; ) {
      await p.waitForTimeout(40)
      const now = await where(words, end)
      if (now.x === was.x && now.y === was.y) return now
      was = now
    }
  }
  const a = await at(from, false)
  await p.mouse.move(a.x, a.y)
  await p.mouse.down()
  await p.mouse.move(a.x + 12, a.y, { steps: 2 })
  await during?.()
  const b = await at(to, true)
  await p.mouse.move(b.x, b.y, { steps: 4 })
  await p.mouse.up()
}
const lit = (p: Page) => p.evaluate(() => getSelection()!.toString())

const TAILS: Record<string, [tail: string, from: string, to: string]> = {
  'a paragraph': ['Now it writes on and on in one paragraph', 'Now it', 'in one'],
  'words that are to be bold': ['Now it writes on in **words that are bold', 'Now it', 'that are'],
  'a list': ['- One point\n- Another point that goes on', 'One point', 'that goes'],
  'a code block': ['```ts\nconst a = 1\nconst b = 2', 'const a', 'const b'],
  'a table': ['| Name | What |\n| --- | --- |\n| One | first |\n| Two | second that goes on', 'One', 'second that'],
  'from what is complete into what is not': ['Now it writes on and on in one paragraph', 'first paragraph', 'in one'],
}
for (const [where, [tail, from, to]] of Object.entries(TAILS)) test.skipIf(!behaviour)(`computer: what he selects in ${where} stays selected as the answer goes on, and is what he copies`, async () => {
  const s = await answer('desktop', tail)
  try {
    const stop = s.writes()
    // Taken while it is written, and held for some seconds.
    await drag(s.p, s.said.id, from, to, () => s.p.waitForTimeout(200))
    const first = await lit(s.p)
    expect(first.replace(/\s+/g, ' '), first).toMatch(new RegExp(`^${from}.*${to}$`))
    const seen = new Set<string>()
    for (let i = 0; i < 20; i++) { await s.p.waitForTimeout(100); seen.add(await lit(s.p)) }
    await stop()
    expect([...seen, await lit(s.p)].filter((x) => x !== first)).toEqual([])
    const copied = await s.p.evaluate(() => new Promise<string>((go) => {
      document.addEventListener('copy', (e) => go(e.clipboardData!.getData('text/plain')), { once: true })
      document.execCommand('copy')
    }))
    expect(copied).toContain(to.split(' ').at(-1))
    expect(copied).not.toContain('w0')
  } finally { await s.close() }
}, 60_000)

test.skipIf(!behaviour)('computer: a selection drawn from its foot up stays so, and other words in its place are not selected', async () => {
  const s = await answer('desktop', 'Now it writes on and on in one paragraph')
  try {
    await s.p.evaluate((id) => {
      const walk = document.createTreeWalker(document.getElementById(`m-${id}`)!, NodeFilter.SHOW_TEXT)
      while (walk.nextNode()) if ((walk.currentNode as Text).data.includes('Now it')) {
        const at = (walk.currentNode as Text).data.indexOf('Now it')
        return getSelection()!.setBaseAndExtent(walk.currentNode, at + 16, walk.currentNode, at + 4)
      }
    }, s.said.id)
    const stop = s.writes()
    await s.p.waitForTimeout(500)
    await stop()
    expect(await s.p.evaluate(() => { const l = getSelection()!; return [l.toString(), l.anchorOffset - l.focusOffset] })).toEqual(['it writes on', 12])
    await s.said.edit(`${HEAD}Something else altogether stands there now`)
    await s.row.getByText('Something else').waitFor()
    expect(await lit(s.p)).toBe('')
  } finally { await s.close() }
}, 60_000)

const ASKED: Array<[what: string, channel: boolean, open: (p: Page, phone: boolean) => Promise<unknown>, is: (p: Page) => ReturnType<Page['locator']>, press: (p: Page, phone: boolean) => Promise<unknown>, wrote: RegExp]> = [
  ['Pin', false, (p) => item(p, 'Pin Message').click(), (p) => p.locator('.sheet').getByText('Pin message?'), (p) => p.locator('.sheet').getByRole('button', { name: 'Pin', exact: true }).or(item(p, 'Pin')).first().click(), /^PUT .*pins/],
  ['Delete', false, (p) => item(p, 'Delete Message').click(), (p) => p.locator('.sheet.confirm'), (p, phone) => p.locator('.sheet.confirm').getByRole('button', { name: phone ? 'Yes' : 'Delete', exact: true }).click(), /^DELETE .*messages/],
  ['Create Reminder', false, (p) => item(p, 'Create Reminder').click(), (p) => p.getByRole('menuitem', { name: 'In 1 Hour' }), (p) => p.getByRole('menuitem', { name: 'In 1 Hour' }).click(), /^POST .*schedules/],
  ['Forward', false, async (p) => { await item(p, 'Forward').click(); await p.getByRole('dialog', { name: 'Forward To' }).getByRole('option').first().click() }, (p) => p.getByRole('dialog', { name: 'Forward To' }), (p) => p.getByRole('dialog', { name: 'Forward To' }).getByRole('button', { name: 'Send' }).click(), /^POST .*messages/],
  ['Create Thread', true, (p) => item(p, 'Create Thread').click(), (p) => p.getByRole('dialog', { name: 'Create Thread' }), (p) => p.getByRole('dialog', { name: 'Create Thread' }).getByRole('button', { name: 'Create Thread' }).click(), /^POST .*threads/],
]
const item = (p: Page, name: string) => p.getByRole('menuitem', { name, exact: true })
for (const size of ['phone', 'desktop'] as const) for (const [what, channel, open, is, press, wrote] of ASKED) test.skipIf(!behaviour)(`${size}: ${what} on an answer that is still written stays until he has answered, and is done once`, async () => {
  const s = await answer(size, 'Now it writes on', channel), { p } = s, writes: string[] = []
  p.on('request', (r) => { if (r.method() !== 'GET' && wrote.test(`${r.method()} ${r.url()}`)) writes.push(r.method()) })
  try {
    const stop = s.writes()
    await s.row.locator('.markdown').first().click({ button: 'right', position: { x: 9, y: 9 } })
    await item(p, 'Forward').waitFor()
    await open(p, size === 'phone')
    await is(p).waitFor()
    await p.waitForTimeout(1200)
    expect(await is(p).count()).toBe(1)
    await press(p, size === 'phone')
    await expect.poll(() => writes.length).toBe(1)
    await is(p).waitFor({ state: 'detached' })
    if (what === 'Delete') await s.row.waitFor({ state: 'detached' })
    else await stop()
    await p.waitForTimeout(300)
    expect(writes.length).toBe(1)
  } finally { await s.close() }
}, 60_000)

test.skipIf(!behaviour)('computer: Shift and Delete on an answer that is still written: it goes when its time to undo is over', async () => {
  const s = await answer('desktop', 'Now it writes on')
  try {
    const stop = s.writes()
    await s.p.waitForTimeout(200)
    await s.row.focus()
    await s.p.keyboard.press('Shift+Delete')
    await s.row.getByRole('button', { name: 'Undo' }).waitFor()
    await s.p.waitForTimeout(1500)
    expect(await s.row.getByRole('button', { name: 'Undo' }).count()).toBe(1)
    // It goes while the answer still runs: a revision named once is an old one by the time the hub reads it.
    await s.row.waitFor({ state: 'detached', timeout: 12_000 })
    await stop(false)
  } finally { await s.close() }
}, 60_000)

test.skipIf(!behaviour)('phone: an answer he has ticked stays ticked as it goes on', async () => {
  const s = await answer('phone', 'Now it writes on')
  try {
    await s.row.locator('.markdown').first().click({ button: 'right', position: { x: 9, y: 9 } })
    await item(s.p, 'Select Messages').click()
    const tick = s.row.getByRole('checkbox')
    await expect.poll(() => tick.getAttribute('aria-checked')).toBe('true')
    const stop = s.writes()
    await s.p.waitForTimeout(500)
    await stop()
    expect([await tick.getAttribute('aria-checked'), await s.p.getByText('The selection changed').count()]).toEqual(['true', 0])
    await s.said.edit('Other words')
    await s.row.getByText('Other words').waitFor()
    await expect.poll(() => tick.getAttribute('aria-checked')).toBe('false')
  } finally { await s.close() }
}, 60_000)

// What he opened or uncovered in it, and what he presses while words go on coming.
for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`${size}: what he has opened in an answer stays open, a copy has all that stood there, and a held press goes where it began`, async () => {
  const code = Array.from({ length: 30 }, (_, i) => `const line${i} = ${i}`).join('\n')
  const s = await answer(size, `Here ||it is hidden|| and [the page](https://example.com/page) too.\n\n\`\`\`ts\n${code}\n\`\`\`\n\nNow it writes on`), { p, row } = s
  try {
    await p.evaluate(() => {
      const seen = window as unknown as { copies: string[]; opened: string[] }
      seen.copies = []
      seen.opened = []
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (text: string) => { seen.copies.push(text); return Promise.resolve() } } })
      document.addEventListener('click', (e) => { const a = (e.target as Element).closest('a'); seen.opened.push(a?.textContent ?? (e.target as Element).className); if (a) e.preventDefault() }, true)
    })
    const stop = s.writes()
    await row.locator('.spoiler').click()
    await row.getByRole('button', { name: /^Show all 30 lines/ }).click()
    await row.getByRole('button', { name: 'Copy code' }).click()
    await p.waitForTimeout(1000)
    expect(await row.locator('.spoiler.shown').count()).toBe(1)
    expect(await row.getByRole('button', { name: 'Show less' }).count()).toBe(1)
    expect(await p.evaluate(() => (window as unknown as { copies: string[] }).copies)).toEqual([code])
    // Down on the link, up a moment later where it was (held longer, a phone opens the link's menu).
    const link = row.getByText('the page', { exact: true })
    await link.scrollIntoViewIfNeeded()
    await p.waitForTimeout(400)
    await link.click({ delay: size === 'phone' ? 150 : 400 })
    expect(await p.evaluate(() => (window as unknown as { opened: string[] }).opened.at(-1))).toBe('the page')
    await stop()
    expect(await row.locator('.spoiler.shown').count()).toBe(1)
  } finally { await s.close() }
}, 60_000)

test.skipIf(!behaviour)('computer: a button under an answer that grows is pressed where the mouse went down on it', async () => {
  const s = await answer('desktop', 'Now it writes on'), { p } = s
  try {
    await s.chat.send({ content: 'Shall I put it live?', components: [{ type: 1, components: [{ type: 2, style: 3, custom_id: 'live', label: 'Put it live' }] }] } as never)
    const button = p.getByRole('button', { name: 'Put it live' })
    await button.waitFor()
    let sent = 0
    p.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/interactions')) sent++ })
    const stop = s.writes()
    await p.waitForTimeout(300)
    const at = (await button.boundingBox())!
    await p.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
    await p.mouse.down()
    await p.waitForTimeout(700)
    await p.mouse.up()
    await expect.poll(() => sent).toBe(1)
    await stop()
  } finally { await s.close() }
}, 60_000)
