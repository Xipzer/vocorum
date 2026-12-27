// A message is shown in many places outside its chat. Each gives the words of it: Copy Text where the row has a menu, and a hold or a
// right click with it alone where it had none. Of a callout, which has no `content`, as of a message of words.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { copiedNow, emptied, fillWords, menuOn, openWords, type Filled, type Screen } from './copy-kit.ts'
import { inTurn } from './helpers.ts'

let f: Fold, s: Filled
beforeAll(async () => { if (behaviour) { f = await startFold(); s = await fillWords(f) } }, 180_000)
afterAll(async () => { if (f) await f.stop() })

const LAMP = '@owner the **third lamp** waits for @Sam.', TIDE = '@owner **Harbour report:** the tide is *low* for @Sam.'
type At = { p: Page; touch: boolean; screen: Screen; press: (l: Locator) => Promise<void>; inbox: () => Promise<void> }
type List = { name: string; go: (at: At) => Promise<void>; rows: string; has: Array<[on: string, words: string]>; menu: Record<'touch' | 'mouse', string[]> }
const side = async ({ p, touch, press }: At, tab: string, button: string) => {
  if (!touch) return press(p.locator('.chat-header').getByRole('button', { name: button, exact: true }))
  await press(p.locator('.chat-header .chat-title'))
  await press(p.locator('.channel-panel').getByRole('tab', { name: tab }))
}
const later = async ({ p, touch, press, inbox }: At, name: string) => {
  await inbox()
  await press(touch ? p.locator('.inbox-panel').getByRole('button', { name, exact: true }) : p.locator('.inbox-panel').getByRole('tab', { name }))
}
const search = async ({ p, touch, press }: At, words: string) => {
  if (touch) await press(p.locator('.chat-header [aria-label="Search messages"]:visible').first())
  else await p.keyboard.press('Control+f')
  await p.getByRole('textbox', { name: 'Search messages' }).first().fill(words)
}
const BOTH: List['has'] = [['third lamp', LAMP], ['Harbour report', TIDE]]
const LISTS: List[] = [
  { name: 'pins', go: (at) => side(at, 'Pins', 'Pinned Messages'), rows: '.pin', has: BOTH, menu: { touch: ['Copy Text', 'Unpin'], mouse: ['Copy Text'] } },
  { name: 'threads', go: (at) => side(at, 'Threads', 'Threads'), rows: '.panel-thread', has: [['first prompt', 'The **first prompt** of it, for @Sam.']], menu: { touch: ['Copy Text'], mouse: ['Copy Text'] } },
  { name: 'search', go: (at) => search(at, 'lamp'), rows: '.search-panel .result', has: [['third lamp', LAMP]], menu: { touch: ['Copy Text'], mouse: ['Copy Text'] } },
  { name: 'search, a callout', go: (at) => search(at, 'tide'), rows: '.search-panel .result', has: [['Harbour report', TIDE]], menu: { touch: ['Copy Text'], mouse: ['Copy Text'] } },
  { name: 'Inbox', go: (at) => at.inbox(), rows: '.inbox-panel [data-mention]', has: BOTH, menu: { touch: ['Remove Notification', 'Copy Text', 'Mark Unread'], mouse: ['Copy Text', 'Mark Unread', 'Jump', 'Dismiss'] } },
  { name: 'bookmarks', go: (at) => later(at, 'Bookmarks'), rows: '.reminder-row', has: BOTH, menu: { touch: ['Copy Text', 'Remind Me', 'Remove Bookmark'], mouse: ['Copy Text'] } },
  { name: 'reminders', go: (at) => later(at, 'Reminders'), rows: '.reminder-row', has: BOTH, menu: { touch: ['Copy Text', 'Cancel Reminder'], mouse: ['Copy Text'] } },
  { name: 'scheduled', rows: '.reminder-row', has: [['rope', 'Ask @Sam for the **rope**.']], menu: { touch: ['Copy Text', 'Edit Message', 'Cancel Message'], mouse: ['Copy Text'] },
    go: async ({ p, screen, press }) => {
      if (screen === 'phone') { await press(p.getByRole('button', { name: 'Channels' }).first()); await p.locator('.sidebar.open').waitFor() }
      await press(p.locator('.user-panel .agents-button').first())
      await press(p.getByRole('tab', { name: /^Scheduled/ }))
    } },
]

for (const screen of ['phone', 'iPad', 'computer'] satisfies Screen[]) for (const list of inTurn(LISTS, 3)) test.skipIf(!behaviour)(`${screen}, ${list.name}: a row's menu gives the whole message`, async () => {
  const touch = screen !== 'computer', p = await openWords(f, s, screen, s.quay.id)
  const press = async (l: Locator) => { await l.waitFor(); await (touch ? l.tap() : l.click()) }
  const inbox = async () => {
    if (screen === 'phone') { await press(p.getByRole('button', { name: 'Channels' }).first()); await p.locator('.sidebar.open').waitFor() }
    await press(p.locator('.user-panel .inbox-button').first())
    await p.locator('.inbox-panel').waitFor()
  }
  try {
    await list.go({ p, touch, screen, press, inbox })
    for (const [on, words] of list.has) {
      const row = p.locator(list.rows).filter({ hasText: on }).first()
      await row.waitFor()
      await emptied(p)
      expect(await menuOn(p, row, on)).toEqual(list.menu[touch ? 'touch' : 'mouse'])
      await p.getByRole('menuitem', { name: 'Copy Text', exact: true }).click()
      expect(await copiedNow(p)).toBe(words)
      await expect.poll(() => p.getByRole('menuitem').count()).toBe(0)
      // The press was the menu's: the row did not open what it stands for.
      expect(await row.count()).toBe(1)
    }
  } finally { await p.context().close() }
}, 60_000)
