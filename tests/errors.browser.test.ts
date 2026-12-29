// What failed has two forms and no third. What stays until something is done is the red row (ErrorRow.tsx): a red edge at the very
// start of the row that fades out into it, what failed in soft red, its buttons, no box and no outline. What just failed and is
// simply done again is the red pill over the message box. Here: a message the hub refused, on a computer, an iPad and a phone, the
// strip in a message box, a bot's own red card, a refusal that pops up, and the hub out of reach.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

// How it is drawn: from where its red begins, and that nothing is round it.
const drawn = (row: Locator) => row.evaluate((el) => {
  const band = el.closest<HTMLElement>('.message') && !el.matches('.strip, .container') ? el.closest<HTMLElement>('.message')! : el as HTMLElement
  const s = getComputedStyle(band), mine = getComputedStyle(el), r = band.getBoundingClientRect(), home = band.parentElement!.closest<HTMLElement>('.messages, .footer, .selection-dock')!.getBoundingClientRect()
  const text = el.querySelector<HTMLElement>('.error-row-text')
  // A strip lies in the round corners of its box: its edge is the straight bar of the cards, cut by the corner and never bent round it.
  const straight = (el: Element) => { const bar = getComputedStyle(el, '::before'); return bar.content !== 'none' && bar.boxShadow === 'none' && bar.backgroundImage.startsWith('linear-gradient(to right, rgb(210, 45, 57) 4px') }
  return {
    fades: s.backgroundImage.startsWith('linear-gradient(90deg'), edge: el.matches('.strip') ? s.boxShadow === 'none' && straight(el) : s.boxShadow.includes('2px 0px 0px 0px inset'), from: Math.round(r.left - home.left),
    outline: [s.borderTopWidth, mine.borderTopWidth], lines: text ? Math.round(text.getBoundingClientRect().height / 20) : 0,
    buttons: [...el.querySelectorAll<HTMLElement>('.error-row-acts > *')].map((b) => [b.innerText.trim(), b.offsetHeight]),
  }
})
const ROW = { fades: true, edge: true, from: 0, outline: ['0px', '0px'], lines: 1 }
const sends = (p: Page, status: number, error: string) =>
  p.route('**/client/channels/*/messages', (r) => r.request().method() === 'POST' ? r.fulfill({ status, json: { error } }) : r.fallback())
const write = async (p: Page, text: string) => {
  const box = p.locator('.composer textarea')
  await box.fill(text)
  const send = p.locator('.composer .send').first()
  if (await send.isVisible()) await send.tap()
  else await box.press('Enter')
}

for (const [name, size, touch] of [['a computer', { width: 1440, height: 900 }, false], ['an iPad', { width: 820, height: 1180 }, true], ['a phone', { width: 390, height: 844 }, true]] as const)
  test.skipIf(!behaviour)(`${name}: a message the hub refused is a red row, Retry first, and says why only when trying again will not help`, async () => {
    const p = await f.page(size, { theme: 'dark' }, touch ? { touch: true, ios: true } : undefined)
    try {
      // A thread of its own: a refusal that stands is kept, and would be the next case's too.
      const t = await f.demo.kimaki.threads.create({ name: `Refused on ${name}` })
      await t.send('A first message')
      await f.go(p, `#/c/${t.id}`)
      await p.locator('.messages .message').first().waitFor()
      await sends(p, 500, 'Bad multipart body')
      await write(p, 'zz-refused once')
      const note = p.locator('.messages .message.unsent .error-row')
      await note.waitFor()
      expect(await drawn(note)).toEqual({ ...ROW, buttons: [['Retry', 32], ['Delete', 32]] })
      expect(await note.locator('.error-row-text').innerText()).toBe('Message not sent')
      // Its raw reason does not change what he would do: it is the row's title only.
      expect(await note.getAttribute('title')).toBe('Bad multipart body')
      // Retry sends again from the row itself.
      await p.unroute('**/client/channels/*/messages')
      await note.getByRole('button', { name: 'Retry' }).click()
      await expect.poll(() => p.locator('.messages .message.unsent').count()).toBe(0)
      await p.locator('.messages .message:not(.sending)', { hasText: 'zz-refused once' }).waitFor()
      // A refusal that stands: no Retry, and it says why, as that is what he would act on.
      await sends(p, 403, 'You cannot send messages here')
      await write(p, 'zz-refused for good')
      await note.waitFor()
      expect(await drawn(note)).toEqual({ ...ROW, buttons: [['Delete', 32]] })
      expect(await note.locator('.error-row-text').innerText()).toBe('Can’t be sent: You can’t post here')
    } finally { await p.context().close() }
  }, 90_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: a key that was not saved is a strip from the box's own edge, and a refused pin a pill over the box that names it`, async () => {
  const p = await f.page(size === 'desktop' ? { width: 1280, height: 800 } : 'phone', { theme: 'dark' }, { touch: size === 'phone' })
  try {
    const t = await f.demo.kimaki.threads.create({ name: `Two forms ${size}` })
    await t.send('A first message')
    const card = await t.send({ flags: 32768, components: [{ type: 17, accent_color: 0xed4245, components: [{ type: 10, content: 'The run stopped.' }] }] } as never)
    const blue = await t.send({ flags: 32768, components: [{ type: 17, accent_color: 0x5865f2, components: [{ type: 10, content: 'The run goes on.' }] }] } as never)
    await f.go(p, `#/c/${t.id}`)
    // A bot's red card is the row too; one in another colour stays a card.
    expect(await drawn(p.locator(`#m-${card.id} .container.red`))).toEqual({ ...ROW, lines: 0, buttons: [] })
    expect(await p.locator(`#m-${blue.id} .container.accented`).evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('1px')
    await p.route('**/client/channels/*/{messages,pins}/**', (r) => (r.request().method() === 'PUT' ? r.fulfill({ status: 403, json: { error: 'You can’t pin messages here.' } }) : r.fallback()))
    await p.locator(`#m-${blue.id} .markdown`).first().click({ button: 'right' })
    await p.getByRole('menuitem', { name: /^Pin Message$/i }).first().click()
    await p.getByRole('button', { name: 'Pin', exact: true }).or(p.getByRole('menuitem', { name: 'Pin', exact: true })).first().click()
    const pill = p.locator('.footer .snackbar.bad')
    await pill.waitFor()
    await p.waitForTimeout(500)
    const at = await pill.evaluate((el) => { const s = getComputedStyle(el), r = el.getBoundingClientRect(), box = el.closest('.footer')!.getBoundingClientRect(); return { round: parseFloat(s.borderRadius), over: r.bottom <= box.top + 1, middle: Math.abs((r.left + r.right) / 2 - (box.left + box.right) / 2) <= 1, inside: r.left >= 0 && r.right <= innerWidth, outline: s.borderTopWidth } })
    expect(at).toEqual({ round: 16, over: true, middle: true, inside: true, outline: '0px' })
    expect(await pill.innerText()).toContain('pin')
    await pill.getByRole('button', { name: 'Dismiss' }).click()
    await p.route('**/client/secrets**', (r) => (r.request().method() === 'GET' ? r.fallback() : r.fulfill({ status: 500, json: { error: 'x' } })))
    await write(p, `Use ANTHROPIC_KEY=sk-ant-api03-${'aB3dE5gH7jK9mN1pQ3sT5vW7'.repeat(3)}`)
    await p.getByRole('button', { name: 'Move to vault' }).click()
    await p.getByRole('button', { name: 'Save to vault and send' }).click()
    const strip = p.locator('.secret-bar .error-row')
    await strip.waitFor()
    await p.waitForTimeout(500)
    // (Within the box's own rule, on a computer.)
    const box = await p.locator('.footer').first().evaluate((el, phone) => (phone ? el.querySelector('.composer-box')! : el).getBoundingClientRect().left, size === 'phone')
    expect(Math.round((await strip.boundingBox())!.x - box)).toBeLessThanOrEqual(1)
    expect({ ...await drawn(strip), from: 0 }).toEqual({ ...ROW, buttons: [] })
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('the hub out of reach: one small pill on one line, and its Retry tries at once', async () => {
  // A phone's browser: the iPhone app's events come through its own bridge, not this socket.
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true })
  try {
    // The events socket refused from the start, while the case says so. The page's own questions whether the hub is there
    // (line-back.ts) all through it: an answer to one brings the hub back too, often before Retry is pressed.
    let refuse = true
    await p.route('**/client/auth/status', (r) => (r.request().method() === 'HEAD' ? r.abort() : r.fallback()))
    await p.routeWebSocket(/client\/events/, (ws) => { if (refuse) ws.close(); else ws.connectToServer() })
    const cut = Date.now()
    await f.go(p, `#/c/${f.demo.thread.id}`)
    // (Connecting at first, calm; once a try has failed, the error.)
    const note = p.locator('.offline-notice:not(.restarting):not(.leaving)')
    await note.waitFor({ timeout: 15_000 })
    // Discord's pill.
    expect(await note.evaluate((el: HTMLElement) => [el.offsetHeight, parseFloat(getComputedStyle(el).borderRadius), el.offsetWidth < 300, el.hasAttribute('data-edge')])).toEqual([32, 16, true, false])
    expect(await note.locator('.offline-words').innerText()).toBe('Couldn’t connect to the hub')
    // Retry tries now, not when the doubling wait is due: refused from 0 to 9 s, the socket's next try of
    // its own is about 15 s in (0.5, 1, 2, 4 and 8 s apart).
    await p.waitForTimeout(Math.max(0, 9_000 - (Date.now() - cut)))
    refuse = false
    const at = Date.now()
    await note.getByRole('button', { name: 'Retry' }).tap()
    await note.waitFor({ state: 'detached', timeout: 5_000 })
    expect(Date.now() - at).toBeLessThan(2_500)
  } finally { await p.context().close() }
}, 90_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: a short red card is red as a whole, a long one only in the bold words it begins with, both ways a bot writes one`, async () => {
  const t = await f.demo.kimaki.threads.create({ name: `Red cards ${size}` })
  const brief = 'The step **Build** failed: see [the log](https://example.com/log) and `make all`.'
  const long = '**The pier is not painted.** The paint of [the shop](https://example.com/shop) is too thin, so `coat two` ran down the rail.\n\nThe rail needs **a day** to dry before anybody paints it again.'
  const late = `The trial showed that **the paint is too thin**, ${'and the rail is wet '.repeat(8)}today.`
  const ids: string[][] = []
  for (const words of [brief, long, late]) {
    const card = await t.send({ flags: 32768, components: [{ type: 17, accent_color: 0xed4245, components: [{ type: 10, content: words }] }] } as never)
    const written = await t.send(`<callout accent="#ed4245">\n${words}\n</callout>`)
    ids.push([card.id, written.id])
  }
  for (const theme of ['dark', 'light', 'ash', 'onyx', 'vocorum']) {
    const p = await f.page(size === 'desktop' ? { width: 1280, height: 800 } : 'phone', { theme }, { touch: size === 'phone' })
    try {
      await f.go(p, `#/c/${t.id}`)
      const colours = async (id: string) => {
        const card = p.locator(`#m-${id} .container.red`)
        await card.waitFor()
        return card.evaluate((el) => {
          const name = new Map<string, string>()
          for (const token of ['--text-strong', '--text', '--danger-text']) { const i = el.appendChild(document.createElement('i')); i.style.color = `var(${token})`; name.set(getComputedStyle(i).color, token); i.remove() }
          const of = (at: Element | null | undefined) => at ? name.get(getComputedStyle(at).color) ?? 'its own' : 'none'
          const plain = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, (n) => n.parentElement!.closest('strong, a, code') || !n.textContent!.trim() ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_ACCEPT)
          const words = new Set<string>(); while (plain.nextNode()) words.add(of(plain.currentNode.parentElement))
          return { sign: of(el.querySelector(':scope > svg')), words: [...words], bold: [...el.querySelectorAll('strong')].map((b) => of(b) === '--danger-text' ? 'red' : 'as in a message'), apart: ['a', 'code'].every((q) => !el.querySelector(q) || of(el.querySelector(q)) !== '--danger-text') }
        })
      }
      const [short, lead, wall] = ids as [string[], string[], string[]]
      for (const id of short) expect(await colours(id), theme).toEqual({ sign: '--danger-text', words: ['--danger-text'], bold: ['red'], apart: true })
      for (const id of lead) expect(await colours(id), theme).toEqual({ sign: '--danger-text', words: ['--text'], bold: ['red', 'as in a message'], apart: true })
      for (const id of wall) expect(await colours(id), theme).toEqual({ sign: '--danger-text', words: ['--text'], bold: ['as in a message'], apart: true })
      if (process.env['RED_CARDS']) await p.screenshot({ path: `${process.env['RED_CARDS']}/${size}-${theme}.png` })
    } finally { await p.context().close() }
  }
}, 120_000)
