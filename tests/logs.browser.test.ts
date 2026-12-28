// Logs in Machines: several machines' Kimaki logs as one list. What repeats is one row that opens; a search steps
// through its hits; lines keep their place while he reads; the lines he picks can be copied or handed to an agent.
// FOLD_SHOTS=after takes stills.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { engine, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

type Line = { at: number; level: 'info' | 'warn' | 'error'; text: string }
const START = Date.UTC(2026, 11, 22, 22, 30)
const at = (s: number) => START + s * 1000
const line = (s: number, text: string, level: Line['level'] = 'info'): Line => ({ at: at(s), level, text })
const logs = (): Record<string, Line[]> => ({
  studio: [
    ...Array.from({ length: 38 }, (_, i) => line(i * 14, `[EVENTS] event came late, taken in order, ${i === 9 ? 412 : 180 + i} ms`, 'warn')),
    ...Array.from({ length: 6 }, (_, i) => line(20 + i * 60, `[USAGE] limits read for ${3 + i} accounts`)),
    line(395, `[EVENTS] run started in thread ${f.demo.thread.id}`),
    line(400, `[HUB] connect ECONNREFUSED 127.0.0.1:5432 in thread ${f.demo.thread.id}`, 'error'),
    line(401, '[HUB] gave up, trying again in 5 s', 'error'),
    line(560, '[JOBS] job card done'),
  ].sort((a, b) => a.at - b.at),
  laptop: [line(300, '[EVENTS] run started in thread 123456789012345678'), line(478, '[BUILD] build finished in 48 s'), ...Array.from({ length: 9 }, (_, i) => line(480 + i, `[TYPING] typing sent to ${i % 3 + 1} threads`))],
})
const letters = (i: number) => String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26))

async function open(size: 'desktop' | 'phone' = 'desktop', theme = 'dark', now = logs(), clock = '24') {
  const p = await f.page(size, { theme, timeFormat: clock })
  await p.clock.install({ time: at(600) })
  const reads: string[] = []
  await p.route('**/client/state*', async (r) => {
    const response = await r.fetch({ headers: { ...r.request().headers(), 'x-vocorum-state': '' } }), state = await response.json()
    if (state.features) { state.features = [...new Set([...state.features, 'machine-log'])]; state.machines = ['studio', 'laptop', 'attic'] }
    await r.fulfill({ json: state })
  })
  await p.route('**/client/overview', (r) => r.fulfill({ json: { machines: [{ name: 'studio', online: true, running: 1, waiting: 0, failed: 0 }, { name: 'laptop', online: true, running: 0, waiting: 0, failed: 0 }, { name: 'attic', online: false, running: 0, waiting: 0, failed: 0 }], sessions: [] } }))
  await p.route('**/client/machines/*/log', (r) => {
    const name = new URL(r.request().url()).pathname.split('/')[3]!
    reads.push(name)
    return name === 'attic' ? r.fulfill({ status: 409, json: { error: 'offline' } }) : r.fulfill({ json: { lines: now[name]!.slice(-200) } })
  })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (size === 'phone') await p.locator('.chat-header .menu').first().tap()
  const button = p.locator('.machines-button').first(), tab = panel(p).getByRole('tab', { name: 'Logs', exact: true })
  await (size === 'phone' ? button.tap() : button.click())
  await (size === 'phone' ? tab.tap() : tab.click())
  await rows(p).first().waitFor()
  const more = async (name: string, ...lines: Line[]) => { now[name]!.push(...lines); await p.clock.fastForward(10_100); await p.waitForTimeout(150) }
  return { p, reads, more }
}
const panel = (p: Page) => p.locator('.machines-panel')
const rows = (p: Page) => panel(p).locator('.log-row')
const row = (p: Page, text: string) => rows(p).filter({ hasText: text })
const words = async (l: Locator) => (await l.innerText()).replace(/\s+/g, ' ').trim()
const chip = (p: Page, name: string) => panel(p).getByRole('group', { name: 'Machines' }).getByRole('button', { name })
const pressed = (l: Locator) => l.getAttribute('aria-pressed')

test.skipIf(!ready)('the machines that are on are one list by time; what repeats is one row that opens', async () => {
  const { p } = await open()
  try {
    await row(p, 'build finished').waitFor()
    const all = (await rows(p).allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
    expect(all.map((t) => t.split(' ')[0])).toEqual(all.map((t) => t.split(' ')[0]).toSorted())
    expect(new Set(all.map((t) => t.split(' ')[1]))).toEqual(new Set(['Studio', 'Laptop']))
    expect(await words(row(p, 'limits read'))).toMatch(/^\d\d:35:20 Studio ×6 ?\[USAGE\] limits read for 8 accounts 3 to 8, since \d\d:30:20$/)
    // A problem parts what led to it from what came after: the late events before it and after it are two rows.
    expect(await row(p, 'event came late').count()).toBe(2)
    const each = row(p, 'typing sent').getByRole('button', { name: '9 times. Show each' })
    await each.click()
    expect(await row(p, 'typing sent').locator('.log-each > span').count()).toBe(9)
    expect(await row(p, 'typing sent').getAttribute('data-picked')).toBe(null)
    await row(p, 'typing sent').getByRole('button', { name: '9 times. Close' }).click()
    expect(await row(p, 'typing sent').locator('.log-each').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a machine is turned off and on; the last one off brings the others back; one that is offline says so', async () => {
  const { p, reads, more } = await open()
  try {
    await row(p, 'build finished').waitFor()
    expect([await pressed(chip(p, 'Studio')), await pressed(chip(p, 'Laptop')), await pressed(chip(p, 'Attic'))]).toEqual(['true', 'true', 'false'])
    await chip(p, 'Laptop').click()
    await expect.poll(() => row(p, 'build finished').count()).toBe(0)
    // Alone, a machine needs no name on each line, and the other is not read.
    expect(await panel(p).locator('.log-source').count()).toBe(0)
    const n = reads.length
    await more('studio')
    expect(reads.slice(n)).toEqual(['studio'])
    await chip(p, 'Studio').click()
    await row(p, 'build finished').waitFor()
    expect([await pressed(chip(p, 'Studio')), await pressed(chip(p, 'Laptop'))]).toEqual(['true', 'true'])
    await chip(p, 'Attic').click()
    await panel(p).getByText('Attic: No log while it is offline.').waitFor()
    expect(await row(p, 'build finished').count()).toBe(1)
    // It alone: the reason, and no empty box or search under it.
    await chip(p, 'Studio').click(); await chip(p, 'Laptop').click()
    await panel(p).locator('.empty').getByText('No log while it is offline', { exact: true }).waitFor()
    expect(await panel(p).locator('.log-frame, .log-tools').count()).toBe(0)
    await chip(p, 'Studio').click()
    await panel(p).locator('.log-row').first().waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a search steps through its hits, the newest first, and leaves the lines around them', async () => {
  const { p } = await open()
  try {
    await row(p, 'build finished').waitFor()
    const count = await rows(p).count(), search = panel(p).getByRole('textbox', { name: 'Find in the log' }), found = panel(p).locator('.log-found')
    await search.fill('run started')
    await expect.poll(() => found.innerText()).toBe('2 of 2')
    expect(await rows(p).count()).toBe(count)
    expect(await words(panel(p).locator('.log-row[data-hit]'))).toContain(f.demo.thread.id)
    await search.press('Enter')
    expect(await found.innerText()).toBe('1 of 2')
    expect(await words(panel(p).locator('.log-row[data-hit]'))).toContain('123456789012345678')
    await panel(p).getByRole('button', { name: 'Newer' }).click()
    expect(await found.innerText()).toBe('2 of 2')
    // A number said only in the middle of a repeat opens that row at it.
    await search.fill('412 ms')
    await expect.poll(() => found.innerText()).toBe('1 of 1')
    expect(await panel(p).locator('.log-row[data-hit] .log-each mark').allInnerTexts()).toEqual(['412 ms'])
    await search.fill('nowhere')
    await expect.poll(() => found.innerText()).toBe('Nothing')
    // Escape empties the search; the panel stays.
    await search.press('Escape')
    expect(await search.inputValue()).toBe('')
    const problems = panel(p).getByRole('button', { name: /problems$/ })
    expect(await words(problems)).toBe('4 problems')
    await problems.click()
    expect(await rows(p).evaluateAll((all) => all.every((r) => !r.classList.contains('info')))).toBe(true)
    expect(await rows(p).count()).toBe(4)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('it follows the newest line; once he reads further up the lines stay, and what is new is counted', async () => {
  const many = { studio: Array.from({ length: 180 }, (_, i) => line(i, `[STEP] step ${letters(i)} taken`)), laptop: [line(1, '[EVENTS] up')] }
  const { p, more } = await open('desktop', 'dark', many)
  try {
    const body = panel(p).getByRole('log')
    const gap = () => body.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))
    expect(await gap()).toBeLessThanOrEqual(1)
    await more('studio', line(181, '[STEP] one more'))
    await row(p, 'one more').waitFor()
    expect(await gap()).toBeLessThanOrEqual(1)
    expect(await panel(p).locator('.log-new').count()).toBe(0)
    await body.evaluate((el) => { el.scrollTop = 900 })
    const back = panel(p).locator('.log-new')
    await back.waitFor()
    const it = row(p, `step ${letters(60)} taken`), y = async () => (await it.boundingBox())!.y, was = await y()
    // The machine sends its newest 200 lines: the oldest of them fall out of its answer, not out of this list.
    await more('studio', ...Array.from({ length: 60 }, (_, i) => line(190 + i, `[NEW] new ${letters(i)} said`)))
    await expect.poll(() => words(back)).toBe('60 new')
    expect(Math.abs(await y() - was)).toBeLessThanOrEqual(1)
    expect(await row(p, `step ${letters(0)} taken`).count()).toBe(1)
    await back.click()
    await expect.poll(() => back.count()).toBe(0)
    expect(await gap()).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

// An iPhone's own glide ends as soon as the list's position is written, also with the one it has.
test.skipIf(!ready)('while the list still runs, a new line leaves its position alone, and what he reads stays', async () => {
  const now = logs()
  now['laptop']!.unshift(...Array.from({ length: 40 }, (_, i) => line(i * 7, `[ONCE] ${letters(i)} line`)))
  const { p, more } = await open('phone', 'dark', now)
  try {
    const list = panel(p).locator('.db-log-body')
    await list.evaluate((el) => { el.scrollTop = 300 })
    await p.waitForTimeout(200)
    const top = () => row(p, '[ONCE] az line').evaluate((el) => el.getBoundingClientRect().top)
    const before = await top()
    await list.evaluate((el) => {
      const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
      Object.defineProperty(el, 'scrollTop', { configurable: true, get() { return own.get!.call(this) }, set(to) { el.dataset['wrote'] = String(Number(el.dataset['wrote'] ?? 0) + 1); own.set!.call(this, to) } })
    })
    await more('laptop', line(590, '[ONCE] zz line'))
    await row(p, '[ONCE] zz line').waitFor({ state: 'attached' })
    expect(await list.getAttribute('data-wrote')).toBe(null)
    expect(await top()).toBe(before)
  } finally { await p.context().close() }
})

test.skipIf(!ready)('at its end it shows the newest line, also when that is one from further up that says itself again', async () => {
  const many = { studio: Array.from({ length: 180 }, (_, i) => line(i, `[STEP] step ${letters(i)} taken`)), laptop: [line(1, '[EVENTS] up')] }
  const { p, more } = await open('desktop', 'dark', many)
  try {
    const body = panel(p).getByRole('log'), last = async () => ({ gap: await body.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight)), text: await words(rows(p).last()) })
    // The list is as long as before: the row only goes from the middle to the end.
    for (const i of [90, 91, 176]) {
      const text = `[STEP] step ${letters(i)} taken`
      await more('studio', line(181 + i, text))
      await expect.poll(async () => (await last()).text).toContain(`step ${letters(i)} taken`)
      await p.waitForTimeout(300)
      expect((await last()).gap, text).toBeLessThanOrEqual(1)
    }
    expect(await panel(p).locator('.log-new').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('less room for the lines is not his way up; his way up counts before the scroll event that tells it', async () => {
  const many = { studio: Array.from({ length: 180 }, (_, i) => line(i, `[STEP] step ${letters(i)} taken`)), laptop: [line(1, '[EVENTS] up')] }
  const { p, more } = await open('desktop', 'dark', many)
  try {
    const body = panel(p).getByRole('log')
    // A keyboard comes, or the window gets lower, in the step that brings new lines.
    await body.evaluate((el) => new MutationObserver((_, me) => { me.disconnect(); el.style.flex = 'none'; el.style.height = `${el.clientHeight - 100}px` }).observe(el, { childList: true }))
    await more('studio', ...Array.from({ length: 3 }, (_, i) => line(181 + i, `[NEW] new ${letters(i)} said`)))
    await row(p, `new ${letters(2)} said`).waitFor()
    await expect.poll(() => body.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))).toBeLessThanOrEqual(1)
    expect(await panel(p).locator('.log-new').count()).toBe(0)
    // What is said over the lines changes in the step in which he goes up.
    expect(await body.evaluate(async (el) => {
      el.scrollTop = 900
      document.querySelector('.log-said')!.append(document.createComment(''))
      await Promise.resolve()
      return el.scrollTop
    })).toBe(900)
    await panel(p).locator('.log-new').waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready || engine === 'webkit')('picked lines are copied, or handed to the agent of the thread they name', async () => {
  const { p } = await open()
  try {
    await p.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await row(p, 'ECONNREFUSED').click()
    await row(p, 'gave up').click({ modifiers: ['Shift'] })
    const bar = panel(p).locator('.log-picked')
    expect(await words(bar.locator('.log-picked-words'))).toMatch(/^2 lines Studio, \d\d:36:41$/)
    await bar.getByRole('button', { name: 'Copy' }).click()
    await expect.poll(() => p.evaluate(() => navigator.clipboard.readText())).toMatch(new RegExp(`^\\d\\d:36:40 Studio \\[HUB\\] connect ECONNREFUSED 127\\.0\\.0\\.1:5432 in thread ${f.demo.thread.id}\\n\\d\\d:36:41 Studio \\[HUB\\] gave up, trying again in 5 s$`))
    await bar.getByRole('button', { name: 'Ask agent' }).click()
    const card = p.getByRole('dialog', { name: 'Ask an agent' })
    expect(await card.locator('.ask-to b').innerText()).toBe(f.demo.thread.name)
    expect(await card.getByRole('textbox', { name: 'Message' }).inputValue()).toMatch(/^From Kimaki's log on Studio:\n```\n[^]*gave up, trying again in 5 s\n```\nFind out what is wrong and fix it\.$/)
    await p.keyboard.press('Escape')
    await card.waitFor({ state: 'detached' })
    // By keyboard: up from the newest line, Space picks. Escape lets the lines go and leaves the panel.
    await bar.getByRole('button', { name: 'Let go of these lines' }).click()
    const body = panel(p).getByRole('log')
    await body.focus()
    await body.press('ArrowUp'); await body.press('ArrowUp'); await body.press('Space')
    await bar.waitFor()
    await body.press('Escape')
    await expect.poll(() => bar.count()).toBe(0)
    expect(await panel(p).isVisible()).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('phone: a machine is told by its colour, a tap picks, and nothing is wider than the sheet', async () => {
  const { p } = await open('phone')
  try {
    await row(p, 'build finished').waitFor()
    expect(await panel(p).locator('.log-source').first().isVisible()).toBe(false)
    const colour = (l: Locator) => l.evaluate((el) => getComputedStyle(el).borderLeftColor)
    expect(await colour(row(p, 'build finished'))).not.toBe(await colour(row(p, 'limits read')))
    expect(await chip(p, 'Laptop').locator('i').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(await colour(row(p, 'build finished')))
    await row(p, 'gave up').tap()
    const bar = panel(p).locator('.log-picked')
    for (const b of await bar.locator('.button').all()) expect((await b.boundingBox())!.height).toBe(32)
    expect(await panel(p).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    expect(await panel(p).getByRole('log').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

for (const theme of ['vocorum', 'dark', 'light'] as const) for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!stills)(`stills: Logs, ${size}, ${theme}`, async () => {
    const { p } = await open(size, theme)
    const press = (l: Locator) => (size === 'phone' ? l.tap() : l.click())
    try {
      await row(p, 'build finished').waitFor()
      await still(p, `logs-${size}-${theme}`)
      await panel(p).getByRole('textbox', { name: 'Find in the log' }).fill('econn')
      await press(row(p, 'ECONNREFUSED'))
      await press(row(p, 'gave up'))
      await still(p, `logs-picked-${size}-${theme}`)
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!ready)('the time of a line stands in one line, on a clock with AM and PM too', async () => {
  for (const clock of ['12', '24']) {
    const { p } = await open('desktop', 'dark', logs(), clock)
    try {
      const said = await rows(p).first().locator('.log-at').first().evaluate((e) => {
        const r = document.createRange()
        r.selectNodeContents(e)
        return { words: e.textContent!, lines: new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size, out: e.scrollWidth > e.clientWidth }
      })
      expect(said).toMatchObject({ words: expect.stringMatching(clock === '12' ? /[AP]M$/i : /\d$/), lines: 1, out: false })
    } finally { await p.context().close() }
  }
}, 60_000)
