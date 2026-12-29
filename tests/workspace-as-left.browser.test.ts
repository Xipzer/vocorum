// Every kind of thing in the Workspace is as he left it: in another chat and back, in the app started anew, and in the next
// version its agent writes. The one place for that is web/src/item-places.ts; each reader keeps its own part there.
import type { ThreadChannel } from 'discord.js'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { pdf } from './pdf-kit.ts'

const lines = (n: number, word: string) => Array.from({ length: n }, (_, i) => `${word} ${i + 1} is long enough to be broken into several lines on a phone, so that another width gives it another height, and all below moves with it.`)
const report = (v: number) => `# Pass ${v}\n\n${v > 1 ? 'A word that is new.\n\n'.repeat(5) : ''}${lines(80, 'Paragraph').join('\n\n')}`
const stock = (v: number) => ['stall,price', ...(v > 1 ? ['Newcomer,3'] : []), ...Array.from({ length: 30_000 }, (_, i) => `Stall ${i + 1},${(i * 7) % 1000}`)].join('\n')
const page = (v: number) => `<!doctype html><meta charset="utf-8"><title>Stock</title><body style="margin:0;font:16px/24px sans-serif"><h1>Stock ${v}</h1>
<button id="one">One</button><button id="two">Two</button><p id="says">One</p><button id="big">Look</button><div id="cover" hidden style="position:fixed;inset:0;background:#fff">Large</div>
<input name="find" aria-label="Find"><input name="pin" aria-label="Your PIN"><select aria-label="Size"><option>Small<option>Large</select><label><input type="checkbox">Gift</label>
<details><summary>More</summary><p>Folded</p></details><button id="ask">Ask</button><p id="asked"></p><button id="sure">Clear</button><p id="cleared"></p>${v > 1 ? '<p>New here</p>'.repeat(6) : ''}${lines(60, 'Row').map((l) => `<p>${l}</p>`).join('')}
<script>for (const id of ['one', 'two']) document.getElementById(id).addEventListener('click', (e) => { says.textContent = e.target.textContent })
big.addEventListener('click', () => { cover.hidden = false }); addEventListener('keydown', (e) => { if (e.key === 'Escape') cover.hidden = true })
sure.addEventListener('click', () => { if (confirm('Clear all?')) cleared.textContent = 'Cleared' })
let n = 0; ask.addEventListener('click', () => { asked.textContent = 'Asked ' + ++n; parent.postMessage({ jsonrpc: '2.0', id: n, method: 'ui/message', params: { role: 'user', content: [{ type: 'text', text: 'Hello' }] } }, '*') })</script>`

// What he must not find kept: a code on a keypad and in boxes of one sign, a password he looks at. And a press that asks late.
const till = `<!doctype html><meta charset="utf-8"><title>Till</title><body><input id="word" type="password"><button id="show">Show</button>
<div id="pad">${'1234567890'.replace(/./g, '<button>$&</button>')}<button>Enter</button></div><p id="dial"></p>${'<input class="box" maxlength="1">'.repeat(4)}<input id="plain" aria-label="Stall">
<button id="late">Order</button><p id="count">0</p><button id="tab">List</button><p id="tabs">Shut</p>
<script>show.addEventListener('click', () => { word.type = 'text' }); pad.addEventListener('click', (e) => { dial.textContent += '*' }); tab.addEventListener('click', () => { tabs.textContent = 'Open' })
late.addEventListener('click', () => { count.textContent++; setTimeout(() => parent.postMessage({ jsonrpc: '2.0', id: 1, method: 'ui/message', params: { role: 'user', content: [{ type: 'text', text: 'One loaf' }] } }, '*'), 1500) })</script>`

let f: Fold, work: ThreadChannel, other: ThreadChannel
const put = async (id: string, kind: string, type: string, body: string | Buffer) => {
  const r = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'x-ws-kind': kind, 'content-type': type, 'x-ws-title': id }, body: body as BodyInit })
  if (!r.ok) throw new Error(await r.text())
}
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Market notes' })
  other = await f.demo.kimaki.threads.create({ name: 'Elsewhere' })
  await work.send('Hello')
  await other.send('Hello')
  await put('report', 'doc', 'text/markdown', report(1))
  await put('stock', 'doc', 'text/csv', stock(1))
  await put('scan', 'doc', 'application/pdf', pdf(12))
  await put('page', 'html', 'text/html', page(1))
  await put('till', 'html', 'text/html', till)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const pop = (p: Page) => p.locator('.workspace-pop')
const go = (p: Page, to: string) => p.evaluate((h) => { location.hash = h }, to)
const open = async (p: Page, id: string, shows: Locator) => { await go(p, `#/c/${work.id}?w=${id}`); await shows.first().waitFor() }
const leave = async (p: Page) => { await go(p, `#/c/${other.id}`); await pop(p).waitFor({ state: 'detached' }) }
/** The words at the top of the view. */
const topWords = (p: Page) => pop(p).locator('.look-body').evaluate((el) => {
  const r = el.getBoundingClientRect(), at = document.caretRangeFromPoint(r.left + 60, r.top + 12)!, before = document.createRange()
  before.setStart(el, 0)
  before.setEnd(at.startContainer, at.startOffset)
  return Number([...before.toString().matchAll(/Paragraph (\d+)/g)].at(-1)?.[1] ?? 0)
})

test.skipIf(!behaviour)('a document: another chat, the app anew, turned, a new version', async () => {
  let p = await f.page('phone')
  const context = p.context(), title = (v: number) => pop(p).locator('h1', { hasText: `Pass ${v}` })
  try {
    await f.go(p, `#/c/${other.id}`)
    await open(p, 'report', title(1))
    await pop(p).getByRole('button', { name: 'Full screen' }).click()
    await pop(p).locator('.look-body').evaluate((el) => { el.scrollTop = 3000 })
    const was = await topWords(p)
    expect(was).toBeGreaterThan(10)
    // A scroll is heard of late in WebKit when nobody's finger made it.
    await expect.poll(() => p.evaluate(() => (localStorage.getItem('ws-places') ?? '').includes('"words":{'))).toBe(true)
    await p.setViewportSize({ width: 874, height: 402 })
    await expect.poll(() => topWords(p)).toBe(was)
    await p.setViewportSize({ width: 402, height: 874 })
    await expect.poll(() => topWords(p)).toBe(was)
    await leave(p)
    await open(p, 'report', title(1))
    await expect.poll(() => topWords(p)).toBe(was)
    // As large as it stood, too.
    await expect.poll(() => pop(p).getAttribute('data-mode')).toBe('full')
    await p.close()
    p = await context.newPage()
    await f.go(p, `#/c/${work.id}?w=report`)
    await title(1).waitFor()
    await expect.poll(() => topWords(p)).toBe(was)
    await expect.poll(() => pop(p).getAttribute('data-mode')).toBe('full')
    await put('report', 'doc', 'text/markdown', report(2))
    await title(2).waitFor()
    await expect.poll(() => topWords(p)).toBe(was)
  } finally { await context.close() }
}, 60_000)

test.skipIf(!behaviour)('a table: read to its end, with its filter, its order and its row in the next version', async () => {
  const p = await f.page('desktop'), rows = pop(p).locator('.ws-table-wrap'), says = pop(p).locator('.look-filter [role=status]')
  const first = () => rows.evaluate((el) => { const top = el.getBoundingClientRect().top + el.querySelector('thead')!.getBoundingClientRect().height + 2; return [...el.querySelectorAll('tr[data-i]')].find((r) => r.getBoundingClientRect().bottom > top)?.textContent })
  try {
    await f.go(p, `#/c/${work.id}?w=stock`)
    await says.filter({ hasText: '30,000 of 30,000 rows' }).waitFor()
    await rows.evaluate((el) => { el.scrollTop = el.scrollHeight })
    await pop(p).getByRole('cell', { name: 'Stall 30000', exact: true }).waitFor()
    expect(await rows.locator('tr').count()).toBeLessThan(500)
    await pop(p).getByLabel('Filter table rows').fill('Stall 29')
    await says.filter({ hasText: /^\d,\d+ of 30,000 rows/ }).waitFor()
    await pop(p).getByRole('button', { name: /^price/ }).click()
    await expect.poll(() => rows.evaluate((el) => el.scrollTop)).toBe(0)
    await rows.evaluate((el) => { el.scrollTop = 9000 })
    await expect.poll(first).toMatch(/^Stall \d+/)
    await p.waitForTimeout(400)
    const was = await first()
    await leave(p)
    await open(p, 'stock', rows)
    await expect.poll(first).toBe(was)
    expect(await pop(p).getByLabel('Filter table rows').inputValue()).toBe('Stall 29')
    await put('stock', 'doc', 'text/csv', stock(2))
    await says.filter({ hasText: /^\d,\d+ of 30,001 rows/ }).waitFor()
    await expect.poll(first).toBe(was)
    // Of two columns with one name it is the one he pressed.
    await put('twins', 'doc', 'text/csv', 'stall,price,price\nBread,1,9\nCheese,2,8')
    await open(p, 'twins', rows)
    await rows.getByRole('button', { name: 'price' }).nth(1).click()
    await expect.poll(first).toBe('Cheese28')
    await leave(p)
    await open(p, 'twins', rows)
    await expect.poll(first).toBe('Cheese28')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a PDF: the same line of the same page, and the old one stays until the next is here', async () => {
  const p = await f.page('desktop')
  const at = () => pop(p).locator('.pdf-pages').evaluate((el) => { const top = el.getBoundingClientRect().top; const page = [...el.querySelectorAll<HTMLElement>('[data-page]')].find((x) => x.getBoundingClientRect().bottom > top)!, r = page.getBoundingClientRect(); return `${page.dataset['page']} ${((top - r.top) / r.height).toFixed(2)}` })
  try {
    await f.go(p, `#/c/${work.id}?w=scan`)
    await pop(p).locator('.pdf-page img').first().waitFor()
    await pop(p).locator('.pdf-pages').evaluate((el) => { const r = el.querySelector('[data-page="7"]')!.getBoundingClientRect(); el.scrollTop += r.top - el.getBoundingClientRect().top + r.height / 4 })
    await expect.poll(at).toBe('7 0.25')
    await p.waitForTimeout(300)
    for (let i = 0; i < 2; i++) {
      await leave(p)
      await open(p, 'scan', pop(p).locator('.pdf-page img'))
      await expect.poll(at).toBe('7 0.25')
    }
    await pop(p).getByRole('button', { name: 'Cover the chat' }).click()
    await expect.poll(at).toMatch(/^7 0\.2/)
    await put('scan', 'doc', 'application/pdf', pdf(13))
    await pop(p).locator('.pdf-pager', { hasText: '/ 13' }).waitFor()
    await expect.poll(at).toMatch(/^7 0\.2/)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a page: what he typed, chose and pressed is there again, and nothing of it is asked twice', async () => {
  let p = await f.page('desktop')
  const context = p.context(), shown = () => pop(p).locator('.wsp-arriving:not([data-waiting])'), page_ = () => p.frameLocator('.wsp-frame')
  const stands = () => page_().locator('body').evaluate(() => {
    const el = (q: string) => document.querySelector(q) as HTMLInputElement
    const row = [...document.querySelectorAll('p')].find((x) => /^Row/.test(x.textContent!) && x.getBoundingClientRect().bottom > 30)
    return { says: el('#says').textContent, find: el('[name=find]').value, pin: el('[name=pin]').value, size: el('select').value, gift: el('[type=checkbox]').checked, fold: document.querySelector('details')!.open, cover: el('#cover').hidden, asked: el('#asked').textContent, cleared: el('#cleared').textContent, row: /\d+/.exec(row?.textContent ?? '')?.[0] }
  })
  try {
    await f.go(p, `#/c/${work.id}?w=page`)
    await shown().waitFor()
    await page_().locator('#two').click()
    await page_().getByLabel('Find').click()
    await p.keyboard.type('bread')
    await page_().getByLabel('Your PIN').click()
    await p.keyboard.type('4821')
    await page_().getByLabel('Size').selectOption('Large')
    await page_().getByLabel('Gift').click()
    await page_().locator('summary').click()
    await page_().locator('#big').click()
    await p.keyboard.press('Escape')
    let questions = 0
    context.on('dialog', (d) => { questions++; void d.accept() })
    await page_().locator('#sure').click()
    await page_().locator('#cleared', { hasText: 'Cleared' }).waitFor()
    await page_().locator('#ask').click()
    await page_().locator('#asked', { hasText: 'Asked 1' }).waitFor()
    // What went with the question is not written again; what he types after it is.
    await page_().getByLabel('Find').click()
    await p.keyboard.type(' rolls')
    await page_().locator('body').evaluate(() => scrollTo(0, 1500))
    await expect.poll(() => p.evaluate(() => ['bread rolls', '"words":"Row '].every((one) => (localStorage.getItem('ws-places') ?? '').includes(one)))).toBe(true)
    const was = await stands()
    expect(was).toMatchObject({ says: 'Two', find: 'bread rolls', pin: '4821', asked: 'Asked 1', cleared: 'Cleared' })
    const kept = await p.evaluate(() => JSON.stringify(localStorage))
    expect(kept).toContain('bread rolls')
    expect(kept).not.toContain('4821')
    const back = { ...was, pin: '', asked: '', cleared: '', size: 'Small', gift: false }
    await leave(p)
    await open(p, 'page', shown())
    await expect.poll(stands).toEqual(back)
    expect(questions).toBe(1)
    await p.close()
    p = await context.newPage()
    await f.go(p, `#/c/${work.id}?w=page`)
    await shown().waitFor()
    await expect.poll(stands).toEqual(back)
    // Its agent writes it anew while he types: it waits until he is done, and he is where he was.
    await page_().getByLabel('Find').evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }))
    await p.waitForTimeout(300)
    await put('page', 'html', 'text/html', page(2))
    await pop(p).locator('.wsp-older').waitFor()
    await p.waitForTimeout(800)
    expect(await page_().locator('h1').textContent()).toBe('Stock 1')
    await page_().getByLabel('Find').evaluate((el) => (el as HTMLElement).blur())
    await page_().locator('h1', { hasText: 'Stock 2' }).waitFor()
    await shown().waitFor()
    await expect.poll(stands).toEqual(back)
  } finally { await context.close() }
}, 90_000)

test.skipIf(!behaviour)('a page: no code he pressed or typed is kept, and what it asks for late is not asked again', async () => {
  const p = await f.page('desktop'), on = (q: string) => p.frameLocator('.wsp-frame').locator(q), box = p.locator('.app > .chat .composer textarea').first()
  const shown = pop(p).locator('.wsp-arriving:not([data-waiting])'), kept = () => p.evaluate(() => localStorage.getItem('ws-places') ?? '')
  try {
    await f.go(p, `#/c/${work.id}?w=till`)
    await shown.waitFor()
    await on('#show').click()
    await on('#word').click()
    await p.keyboard.type('swordfish')
    for (const key of [4, 2, 1, 3]) await on('#pad').getByRole('button', { name: String(key) }).click()
    await on('#pad').getByRole('button', { name: 'Enter' }).click()
    await on('.box').first().click()
    await p.keyboard.type('Q')
    await on('#plain').click()
    await p.keyboard.type('Cakes')
    await on('#late').click()
    await on('#tab').click()
    await expect.poll(() => box.inputValue()).toContain('One loaf')
    await box.fill('')
    await on('#plain').click()
    await p.keyboard.type(' and pies')
    await expect.poll(kept).toContain('and pies')
    const steps = JSON.stringify(JSON.parse(await kept()).places.flatMap(([, { parts }]: [string, { parts: { page?: { steps: string[][] } } }]) => parts.page?.steps ?? []))
    expect(steps).toContain('Order')
    for (const never of ['swordfish', '"Q"', '#pad', 'Enter']) expect(steps).not.toContain(never)
    await leave(p)
    await open(p, 'till', shown)
    await expect.poll(() => on('#count').textContent()).toBe('1')
    expect(await on('#dial').textContent()).toBe('')
    await p.waitForTimeout(2200)
    expect(await box.inputValue()).toBe('')
    // It asked, so that press is not made a third time. His own is heard at once.
    await on('#late').click()
    await expect.poll(() => box.inputValue()).toContain('One loaf')
    await expect.poll(kept).not.toContain('Order')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what he left goes with the item', async () => {
  const p = await f.page('desktop')
  try {
    await put('short', 'doc', 'text/markdown', report(1))
    await f.go(p, `#/c/${work.id}?w=short`)
    await pop(p).locator('h1').waitFor()
    await pop(p).locator('.look-body').evaluate((el) => { el.scrollTop = 900 })
    const kept = () => p.evaluate(() => (localStorage.getItem('ws-places') ?? '').includes('item:short'))
    await expect.poll(kept).toBe(true)
    await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/short`, { method: 'DELETE', headers: { authorization: `Bot ${f.demo.credential}` } })
    await expect.poll(kept).toBe(false)
  } finally { await p.context().close() }
}, 60_000)
