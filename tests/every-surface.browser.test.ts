// Rules every surface keeps, read on the surfaces themselves, so a new one cannot bring an old fault back: no button
// taller than Discord's, no icon too large for its words, one line for what stands under each other, and one look for one part.
// SURFACES (a pattern of the names in surfaces-kit.ts) walks only some of them.
import { afterAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { STATES } from './states-kit.ts'
import { chat, fillSurfaces, SURFACES, walkSurfaces, type Filled } from './surfaces-kit.ts'
import { levels } from './level-kit.ts'
import { largeIcons, oneThing, rows, sizes } from './rules-kit.ts'
import { sameParts } from './same-part-kit.ts'
import { stops } from './stop-kit.ts'

const classic = behaviour && engine === 'chromium'
// Every surface there is, on each screen (surfaces-kit.ts), as Discord draws it (parity size-table.md, size-phone-discord.md).
const settingsPage = (p: Page, phone: boolean) => p.locator('.settings-content').last().evaluate((page, phone) => {
  const out: string[] = [], drawn = (e: Element) => e.getBoundingClientRect().height > 0
  // A rule parts two sections: under the last one, with nothing drawn below it, there is none.
  const all = [...page.querySelectorAll('.settings-group')].filter(drawn), low = Math.max(...all.map((e) => e.getBoundingClientRect().bottom)), last = all.find((e) => e.getBoundingClientRect().bottom === low)
  let next = last?.nextElementSibling
  while (next && !drawn(next)) next = next.nextElementSibling
  if (last && !next && parseFloat(getComputedStyle(last).borderBottomWidth) > 0) out.push('a rule under the last section')
  if (!phone) return out
  // A phone's rows stand in cards on every page, on the ground the list's own card has.
  const probe = document.createElement('div')
  probe.className = 'settings-phone-group'
  page.append(probe)
  const card = getComputedStyle(probe).backgroundColor
  probe.remove()
  const on = (e: Element | null): boolean => Boolean(e && e !== page) && (getComputedStyle(e!).backgroundColor === card || on(e!.parentElement))
  return [...out, ...[...page.querySelectorAll('.settings-item, .settings-radio, .settings-list > *, .settings-channel:not(.category)')].filter((e) => drawn(e) && !on(e)).map((e) => `no card under "${e.textContent!.trim().slice(0, 30)}"`)]
}, phone)
let all: Promise<{ f: Fold; s: Filled }> | undefined
afterAll(async () => { await (await all)?.f.stop() })
// A computer is named with a capital wherever its name stands (src/shown-name.ts). A category that has its name is as he typed it.
const CATEGORY = '.category-name, .cm-where, .switcher-sub, .settings-channel-group, .settings-facts, .settings-note, .modal-sub'
const smallNames = (p: Page) => p.evaluate((category) => {
  const out: string[] = [], texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = texts.nextNode() as Text | null; n; n = texts.nextNode() as Text | null) {
    const el = n.parentElement!
    if (/(?<!Travel )\b(workstation|studio|laptop)\b/.test(n.data) && el.checkVisibility({ visibilityProperty: true }) && !el.closest(`code, pre, ${category}`)) out.push(`a computer named in small letters: ${el.textContent}`)
  }
  return out
}, CATEGORY)

for (const screen of inTurn(['computer', 'iPad', 'phone'] as const, 2)) {
  test.skipIf(!classic).concurrent(`every button is as tall as Discord's, and on a line of its row, on every surface: ${screen}`, async () => {
    process.env['VOCORUM_DOCK'] = '1'
    const { f, s } = await (all ??= startFold().then(async (f) => ({ f, s: await fillSurfaces(f) })))
    const found: Record<string, string[]> = {}
    const missed = await walkSurfaces(f, s, screen, async (p, where) => {
      const wrong = [...await sizes(p, screen), ...await largeIcons(p, screen === 'computer' ? 20 / 14 : 26 / 16), ...(/^Settings, /.test(where) ? await settingsPage(p, screen === 'phone') : []), ...(screen === 'phone' ? await oneThing(p, where) : []), ...await rows(p), ...await smallNames(p), ...await sameParts(p, screen), ...await stops(p), ...await levels(p)]
      if (wrong.length) found[where] = [...new Set(wrong)]
    })
    expect(found).toEqual({})
    expect(missed, 'not reached, so not read').toEqual([])
  }, 900_000)
}

// Reminders, what needs an answer, mentions and bookmarks stand under each other in the Inbox, messages, reminders and routines in
// Agents, Scheduled: their rows and cards have the same two edges, their words begin on one line and their crosses stand on one.
test.skipIf(!classic).concurrent('one left and one right edge for all that stands in the Inbox, and in Scheduled', async () => {
  const { f, s } = await (all ??= startFold().then(async (f) => ({ f, s: await fillSurfaces(f) })))
  const read: Record<string, unknown> = {}
  await walkSurfaces(f, s, 'computer', async (p, where) => {
    if (!/^Inbox, For you$|^Agents, Scheduled$/.test(where)) return
    read[where] = await p.locator('.self-flyout, .side-panel.popout').last().evaluate((panel) => {
      const all = (of: string) => [...panel.querySelectorAll<HTMLElement>(of)].filter((e) => e.checkVisibility()).map((e) => e.getBoundingClientRect())
      const at = (of: string, side: 'left' | 'right') => [...new Set(all(of).map((r) => Math.round(r[side])))].length
      const rows = '.reminder-row, .inbox-alert, .inbox-card'
      return { rows: all(rows).length > 3, left: at(rows, 'left'), right: at(rows, 'right'), words: at('.reminder-main', 'left'), crosses: at('.reminder-cancel:last-of-type svg, .alert-dismiss svg', 'right') }
    })
  }, /^(inbox|agents)$/)
  expect(read).toEqual(Object.fromEntries(['Inbox, For you', 'Agents, Scheduled'].map((where) => [where, { rows: true, left: 1, right: 1, words: 1, crosses: 1 }])))
}, 300_000)

// What a page or a sheet of a phone holds stands 16 in, where its tabs do, and its rows run on to the foot of the glass: the
// rules for menus, more exact than these pages' own, held Create Thread at 8 and the Workspace's list at 24, cut above the foot.
test.skipIf(!classic).concurrent('a phone: one inset on a page and in a list, and no card on the line over it', async () => {
  const { f, s } = await (all ??= startFold().then(async (f) => ({ f, s: await fillSurfaces(f) })))
  const read: Record<string, unknown> = {}
  await walkSurfaces(f, s, 'phone', async (p, where) => {
    const sides = (of: string) => p.locator(of).filter({ visible: true }).first().evaluate((el) => { const r = el.getBoundingClientRect(); return [r.left, innerWidth - r.right].map(Math.round) })
    if (where === 'Page of a channel, Threads') read[where] = [await sides('.create-thread'), (await sides('.panel-search .search'))[0]]
    if (where === 'Workspace, its list') read[where] = [await sides('.wsl-tools .search'), await sides('.wsl-item[aria-checked=true]'), await p.locator('.wsl-item[aria-checked=true]').evaluate((el) => getComputedStyle(el).borderRadius), await p.locator('.wsl-scroll').evaluate((el) => Math.round(innerHeight - el.getBoundingClientRect().bottom))]
    if (/^Inbox(, Reminders|, an agent that asks)?$/.test(where)) read[where] = await p.locator('.reminder-row.due, .request-card').first().evaluate((el) => { const r = el.getBoundingClientRect(), body = el.closest('.panel-body')!.getBoundingClientRect(); return [r.left, innerWidth - r.right, r.top - body.top].map(Math.round) })
    if (where === 'In a call, its chat') read[where] = await p.locator('.voice-chat .channel-start h2').innerText()
  }, /^(inbox|page of a thread|workspace|voice|an agent that asks for something)$/, undefined, [...SURFACES, ...STATES])
  expect(read).toEqual({
    'Page of a channel, Threads': [[16, 16], 16],
    'Workspace, its list': [[16, 16], [16, 16], '8px', 0],
    Inbox: [16, 16, 16], 'Inbox, Reminders': [16, 16, 16], 'Inbox, an agent that asks': [16, 16, 16],
    'In a call, its chat': 'Welcome to lounge!',
  })
}, 300_000)

// On a computer pictures, links, files and what is suggested began 8 further in than the tabs over them and than a message found.
for (const screen of ['computer', 'phone'] as const) test.skipIf(!classic).concurrent(`Search: whatever it lists begins on the line of its tabs: ${screen}`, async () => {
  const { f, s } = await (all ??= startFold().then(async (f) => ({ f, s: await fillSurfaces(f) })))
  const beside: Record<string, number> = {}
  const missed = await walkSurfaces(f, s, screen, async (p, where) => {
    if (where !== 'Search, its filters') beside[where] = await p.locator('.search-body').evaluate((body) => {
      const left = (all: Iterable<Element>) => Math.min(...[...all].filter((e) => e.checkVisibility()).map((e) => e.getBoundingClientRect().left + parseFloat(getComputedStyle(e).paddingLeft)))
      return Math.round(left(body.querySelectorAll('.search-head, .member-card, .search-place > *, .search-media-tile, .find-row > *, .result > *')) - left(document.querySelectorAll('.search-tab')))
    })
  }, null, undefined, [...SURFACES.filter((one) => one.name === 'search'), { name: 'pictures, links and files', walk: async (at) => {
    const { p, press, look } = at
    await chat(at, s.cards.id)
    if (screen === 'computer') await p.keyboard.press('Control+f'); else await press(p.locator('.chat-header [aria-label="Search messages"]:visible').first())
    for (const [name, of] of [['Media', '.search-media-tile'], ['Links', '.find-row'], ['Files', '.find-row']] as const) { await press(p.getByRole('tab', { name })); await p.locator(`.search-body ${of}:not(.outlines *)`).first().waitFor(); await look(name) }
  } }])
  expect(missed, 'not reached, so not read').toEqual([])
  expect(beside).toEqual({ Search: 0, 'Search, what it found': 0, Media: 0, Links: 0, Files: 0 })
}, 300_000)

// The head of the runs is his while he picks: it stays under the tabs as they scroll, and it went down by its own margin as
// Select was pressed.
for (const screen of ['computer', 'phone'] as const) test.skipIf(!classic).concurrent(`the head of the running threads keeps its place while some are picked: ${screen}`, async () => {
  const { f, s } = await (all ??= startFold().then(async (f) => ({ f, s: await fillSurfaces(f) })))
  const tops: number[] = []
  let stuck: unknown
  await walkSurfaces(f, s, screen, async (p, where) => {
    if (where !== 'Agents, Running' && where !== 'Agents, runs picked') return
    tops.push(await p.locator('.run-head h3').evaluate((el) => Math.round(el.getBoundingClientRect().top)))
    if (where === 'Agents, runs picked') stuck = await p.locator('.run-head').evaluate((head) => {
      const body = head.closest<HTMLElement>('.panel-body')!
      body.style.cssText = 'flex: none; height: 120px'
      body.scrollTop = 40
      const by = [body.scrollTop, Math.round(head.getBoundingClientRect().top - body.getBoundingClientRect().top)]
      body.style.cssText = ''
      return by
    })
  }, /^agents$/)
  expect(tops).toEqual([tops[0], tops[0]])
  expect(stuck).toEqual([40, 0])
}, 300_000)

// A computer's list of members is a column under the chat's own head, with none of its own and a line at its edge. An iPad's is a
// sheet: it had lost its title, its width and its round corners to that, and the chat behind it the buttons of its head.
test.skipIf(!classic).concurrent('an iPad shows the members in a sheet with its title', async () => {
  const { f, s } = await (all ??= startFold().then(async (f) => ({ f, s: await fillSurfaces(f) })))
  let read: unknown
  await walkSurfaces(f, s, 'iPad', async (p, where) => {
    if (where === 'Command, members') read = await p.evaluate(() => {
      const sheet = document.querySelector<HTMLElement>('.side-panel.members-panel')!, title = sheet.querySelector<HTMLElement>('.panel-title')!, head = document.querySelector('.app > .chat > .chat-header')!, r = sheet.getBoundingClientRect()
      const round = [r.left + 2, r.right - 2].every((x) => [r.top + 2, r.bottom - 2].every((y) => !sheet.contains(document.elementFromPoint(x, y)))) && getComputedStyle(sheet, '::before').content === 'none'
      return { title: title.checkVisibility() && title.innerText, wide: sheet.offsetWidth, round, head: head.getBoundingClientRect().right <= innerWidth }
    })
  }, /^commands$/)
  expect(read).toEqual({ title: 'Members', wide: 704, round: true, head: true })
}, 300_000)

// One that waits for an answer has more room over its words, and a line about the chat stood lower in its row than its box.
for (const screen of ['computer', 'iPad', 'phone'] as const) test.skipIf(!classic).concurrent(`every box of Select Messages is on the first line of its message: ${screen}`, async () => {
  const { f, s } = await (all ??= startFold().then(async (f) => ({ f, s: await fillSurfaces(f) })))
  let off: Record<string, number> = {}
  await walkSurfaces(f, s, screen, async (p, where) => {
    if (where === 'Select messages') off = await p.locator('.pick-row').evaluateAll((rows) => Object.fromEntries(rows.map((row) => {
      const mark = row.querySelector('.pick-mark')!.getBoundingClientRect(), words = row.querySelector('.author, .message.compact .markdown, .message.system strong')!, line = document.createRange()
      line.selectNodeContents(words)
      const first = line.getClientRects()[0]!
      return [row.className.replace(/ (pick-row|picked|unavailable)\b/g, ''), Math.round(Math.abs(mark.y + mark.height / 2 - first.y - first.height / 2))]
    })))
  }, /^message$/)
  expect(off).toEqual({ message: expect.any(Number), 'message you': expect.any(Number), 'message needs mentioned': expect.any(Number), 'message compact': expect.any(Number), 'message system': expect.any(Number) })
  expect(Math.max(...Object.values(off))).toBeLessThanOrEqual(1)
}, 300_000)
