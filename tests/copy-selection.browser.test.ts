// What a selection copies is what was lit: a list with its numbers, a table as a table, dots for what is covered, and neither a
// button's name nor a count. The menu's Copy Selection gives the same as the keys, in words and with its look.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { bare, clipboard, copiedNow, emptied, fillWords, keysCopy, lit, openWords, type Filled } from './copy-kit.ts'

let f: Fold, s: Filled
beforeAll(async () => { if (behaviour) { f = await startFold(); s = await fillWords(f) } }, 180_000)
afterAll(async () => { if (f) await f.stop() })

const row = (kind: string) => `#m-${s.ids[kind]}`
const keys = async (p: Page, from: Parameters<typeof lit>[1], to?: Parameters<typeof lit>[2]) => {
  await emptied(p)
  await lit(p, from, to)
  const { text, html } = await keysCopy(p)
  return { text, html: bare(html) }
}

test.skipIf(!behaviour)('one message: its words as they stand there, and their look for another program', async () => {
  const p = await openWords(f, s, 'computer')
  try {
    const whole = async (kind: string) => keys(p, [row(kind)])
    expect((await whole('names')).text).toMatch(/^@Sam and @harbour crew: see #Garden pages, :anchor: on .+, run \/model\. @unknown-user was there\.$/)
    expect((await whole('names')).html).not.toMatch(/<svg|<img|<button|\d{17}|127\.0\.0\.1|localhost/)
    expect(await whole('markdown')).toEqual({
      text: 'The plan\n1. Lamps first\n2. then the rope\n  • a long one\n• by the pier\n\n> Mind the step.\n\nif (dark) light()\nIt is the timetable, npm test is green.\nin small print',
      html: '<h2>The plan</h2><ol><li value="1"><strong>Lamps</strong> first</li><li value="2">then the <em>rope</em><ul><li>a long one</li></ul></li></ol><ul><li>by the pier</li></ul><div><br></div><blockquote>Mind the step.</blockquote><div><br></div><pre><code>if (dark) light()</code></pre><div>It is <a href="https://example.com/timetable">the timetable</a>, <code>npm test</code> is green.</div><div>in small print</div>',
    })
    const boats = { text: '| Boat | Seats |\n| --- | --- |\n| Ida | 12 |\n| Rose | 8 |', html: '<table><thead><tr><th>Boat</th><th>Seats</th></tr></thead><tbody><tr><td>Ida</td><td>12</td></tr><tr><td>Rose</td><td>8</td></tr></tbody></table>' }
    expect(await whole('table in words')).toEqual({ text: `Two boats:\n\n${boats.text}`, html: `<div>Two boats:</div><div><br></div>${boats.html}` })
    expect(await whole('table')).toEqual({ text: '|  | Seats | Price |\n| --- | --- | --- |\n| Ida | 12 | 4 |\n| Rose | 8 | 6 |', html: '<table><thead><tr><th></th><th>Seats</th><th>Price</th></tr></thead><tbody><tr><td>Ida</td><td>12</td><td>4</td></tr><tr><td>Rose</td><td>8</td><td>6</td></tr></tbody></table>' })
    expect((await whole('records')).text).toBe('Boat Ida\nSeats 12\nPrice 4\n\nBoat Rose\nSeats 8\nPrice 6')
    expect((await whole('answer with a footer')).text).toBe('All lit.\nharbour ⋅ main ⋅ 3m 11s ⋅ 62% ⋅ Claude Opus 5.6 high ⋅ build')
    // Neither a button's name nor a count of votes.
    expect((await whole('several parts')).text).toBe('First the lamps.\n\nThen the rope.\n\nLast the paint.\n\nThat is all.')
    expect((await whole('poll')).text).toBe('Which day suits you?\nMonday\nFriday')
    expect((await whole('pinned line')).text).toBe('owner pinned a message to this thread.')
    expect((await whole('voice note that plays')).text).toBe('Voice note\nBring the long rope.')
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('a part of it: a list keeps its numbers, one item alone has none; a cell is its words, a row goes into cells', async () => {
  const p = await openWords(f, s, 'computer')
  try {
    const plan = row('markdown'), boats = row('table in words')
    expect(await keys(p, [plan, 'Lamps'], [plan, 'Lamps'])).toEqual({ text: 'Lamps', html: '<strong>Lamps</strong>' })
    expect((await keys(p, [plan, 'first'], [plan, 'long one'])).text).toBe('first\n2. then the rope\n  • a long one')
    expect((await keys(p, [plan, 'then the'], [plan, 'by the pier'])).text).toBe('2. then the rope\n  • a long one\n• by the pier')
    expect(await keys(p, [plan, 'timetable'])).toEqual({ text: 'timetable', html: '<a href="https://example.com/timetable">timetable</a>' })
    expect(await keys(p, [plan, 'dark'])).toEqual({ text: 'dark', html: '<code>dark</code>' })
    expect(await keys(p, [plan, 'Mind the step.'])).toEqual({ text: 'Mind the step.', html: 'Mind the step.' })
    expect((await keys(p, [boats, 'Rose'], [boats, '8'])).text).toBe('Rose\t8')
    expect((await keys(p, [boats, 'Rose'])).text).toBe('Rose')
    expect((await keys(p, [boats, 'Ida'], [boats, '8'])).text).toBe('|  |  |\n| --- | --- |\n| Ida | 12 |\n| Rose | 8 |')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('what is covered stays covered until it was pressed', async () => {
  const p = await openWords(f, s, 'computer')
  try {
    const covered = await keys(p, [row('password')]), closed = await keys(p, [row('spoiler')])
    expect(covered).toEqual({ text: 'The password is •••••• until noon.', html: 'The password is <code>••••••</code> until noon.' })
    expect(closed).toEqual({ text: 'The winner is Spoiler, by a length.', html: 'The winner is Spoiler, by a length.' })
    await p.locator(`${row('password')} .hidden-value`).click()
    await p.locator(`${row('spoiler')} .spoiler`).click()
    expect((await keys(p, [row('password')])).text).toBe('The password is hunter2x9 until noon.')
    expect((await keys(p, [row('spoiler')])).text).toBe('The winner is the small boat, by a length.')
    expect((await keys(p, [row('covered box')])).text).toBe('Spoiler')
    await p.locator(`${row('covered box')} .spoiler-file`).click()
    expect((await keys(p, [row('covered box')])).text).toBe('The small boat won.')
    // A key that is asked for has its name in a field; what was put in beside it goes nowhere.
    await p.locator(`${row('keys asked for')} .secret-ask-value`).fill('plum-42-river')
    expect((await keys(p, [row('keys asked for')])).text).toBe('1 key for deploying the shop\nRENDER_API_KEY')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('several messages: who wrote and when before each, nothing of the steps\' button, a reaction or an edit', async () => {
  const { room } = s, words = await room.send('The rope is here.')
  await room.send('-# ┣ bash _Paint the boat_')
  const lines = await hisOwn('Is it **dry**?'), last = await room.send('Dry since noon.')
  await last.react('👍')
  const p = await openWords(f, s, 'computer')
  try {
    await p.locator(`#m-${last.id} .reaction`).first().waitFor()
    const { text, html } = await keys(p, [`#m-${words.id}`], [`#m-${last.id}`])
    expect(text).toMatch(/^The rope is here\.\n\nowner \d\d:\d\d\nIs it dry\?\n\nWorkstation \d\d:\d\d\nDry since noon\.$/)
    expect(html).toMatch(/^<div>The rope is here\.<\/div><div><br><\/div><div><strong>owner<\/strong> \d\d:\d\d<\/div><div>Is it <strong>dry<\/strong>\?<\/div><div><br><\/div><div><strong>Workstation<\/strong> \d\d:\d\d<\/div><div>Dry since noon\.<\/div>$/)
    // Opened, the steps are words like any others.
    await p.locator('button.steps').last().click()
    expect((await keys(p, [`#m-${words.id}`], [`#m-${lines.id}`])).text).toMatch(/^The rope is here\.\n┣ bash Paint the boat\n\nowner \d\d:\d\d\nIs it dry\?$/)
  } finally { await p.context().close() }
}, 90_000)
const hisOwn = (content: string) => f.hub.twin.simulateUserMessage({ channelId: s.room.id, userId: f.owner, content })

for (const screen of ['computer', 'iPad'] as const) test.skipIf(!behaviour)(`${screen}: Copy Selection in the menu gives the same as the keys`, async () => {
  const p = await openWords(f, s, screen)
  try {
    for (const kind of ['markdown', 'table', 'password', 'covered box']) {
      const by = await keys(p, [row(kind)])
      await emptied(p)
      const at = await lit(p, [row(kind)])
      // An iPad has it with a trackpad or a mouse: a finger's hold is the message's own.
      await p.mouse.click(at.x, at.y, { button: 'right' })
      await p.getByRole('menuitem', { name: 'Copy Selection', exact: true }).click()
      expect(await copiedNow(p)).toBe(by.text)
      expect(bare((await clipboard(p)).html)).toBe(by.html)
      await expect.poll(() => p.getByRole('menuitem').count()).toBe(0)
    }
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('outside of what was written the browser copies as it always did, and in a field too', async () => {
  const p = await openWords(f, s, 'computer')
  try {
    const box = p.locator('.composer textarea').first()
    await box.fill('My **own** words')
    await box.selectText()
    expect((await keysCopy(p)).text).toBe('My **own** words')
    await box.fill('')
    await emptied(p)
    await p.evaluate(() => { const title = document.querySelector('.chat-title .title-text')!; getSelection()!.selectAllChildren(title) })
    expect((await keysCopy(p)).text.trim()).toBe('Every kind of words')
  } finally { await p.context().close() }
}, 60_000)
