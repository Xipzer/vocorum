// Whatever can be read can be copied: Copy Text stands in the menu of every message and line of a chat that has words, on a phone,
// an iPad and a computer, and gives what stood there. What it gives of each kind, form by form: copy-words.test.ts.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { clipboard, copiedNow, emptied, fillWords, menuOn, openWords, type Filled, type Screen } from './copy-kit.ts'
import { inTurn } from './helpers.ts'
import { holdRow } from './hold-kit.ts'

let f: Fold, s: Filled
beforeAll(async () => { if (behaviour) { f = await startFold(); s = await fillWords(f) } }, 180_000)
afterAll(async () => { if (f) await f.stop() })

// null: it has no words, so no Copy Text either.
const WORDS: Array<[kind: string, words: string | null]> = [
  ['plain', 'The harbour is open on Friday.'],
  ['callout', '**Before it goes out:** the third lamp is dark.\n- **Rope:** too short.'],
  ['table', '|  | Seats | Price |\n| --- | --- | --- |\n| Ida | 12 | 4 |\n| Rose | 8 | 6 |'],
  ['several parts', 'First the lamps.\n\nThen the rope.\n\nLast the paint.\n\nThat is all.'],
  ['question', '**Question:** Which boat goes out?'],
  ['card of a page', 'Harbour CI\nDeploy 43 finished\nShipped to the **harbour**.\nBranch\nmain\nTests\n212 passed\ntook a minute'],
  ['link and its card', 'A useful page https://example.org/reading'],
  ['forwarded', 'The timetable is with @Sam.'],
  ['relayed', 'Two of the pictures are too wide, so I cut them.'],
  ['steps', '┣ bash Deploy the shop\n┣ write lamps.md (12 lines)'],
  ['voice note', 'Meet me beside the blue gate.'],
  ['text file', 'export const lamps = 3\nexport const rope = 40'],
  ['file', 'release-build.zip'],
  ['picture alone', null],
  ['poll', 'Which day suits you?\n- Monday\n- Friday'],
  ['sticker', null],
  ['covered box', '||The small boat **won**.||'],
  ['permission', 'Run this command? `vocorum devices revoke laptop`'],
  ['private reply', '**Studio**\n- Workspace · active'],
  ['pinned line', 'owner pinned a message to this thread.'],
  ['renamed line', 'owner renamed the session to Every kind of words'],
  ['a call', 'Sam started a call that lasted 5 minutes.'],
]
/** The part of a kind's row that is pressed. The steps are opened first. */
async function rowOf(p: Page, kind: string) {
  if (kind !== 'steps') return p.locator(`#m-${s.ids[kind]}`).locator('.message-body, .system-rename, .clip').first()
  const steps = p.locator('.message', { has: p.locator('button.steps') }).filter({ hasText: /steps/ }).last()
  if (!(await steps.locator('.steps-list').count())) await steps.locator('button.steps').click()
  return steps.locator('.steps-list')
}
const item = (p: Page) => p.getByRole('menuitem', { name: 'Copy Text', exact: true })

for (const screen of ['phone', 'iPad', 'computer'] satisfies Screen[]) test.skipIf(!behaviour)(`${screen}: every kind of message with words has Copy Text, and it gives them`, async () => {
  const p = await openWords(f, s, screen), kinds = [...WORDS.slice(0, 3), ...inTurn(WORDS.slice(3), screen === 'phone' ? 12 : 6)]
  try {
    const got: Record<string, string | null> = {}, menus: Record<string, string[]> = {}
    for (const [kind] of kinds) {
      await emptied(p)
      menus[kind] = await menuOn(p, await rowOf(p, kind))
      got[kind] = null
      if (await item(p).count()) {
        await item(p).click()
        got[kind] = await copiedNow(p)
      } else if (menus[kind].length) await p.keyboard.press('Escape')
      await expect.poll(() => p.getByRole('menuitem').count()).toBe(0)
    }
    expect(got).toEqual(Object.fromEntries(kinds))
    // One menu for them all: what a message is made of takes nothing out of it.
    expect(menus['callout']).toEqual(menus['plain'])
    expect(menus['table']).toEqual(menus['plain'])
    expect(await p.getByRole('alert').filter({ hasText: 'Could not copy' }).count()).toBe(0)
  } finally { await p.context().close() }
}, 170_000)

test.skipIf(!behaviour)('phone: a finger held on a callout, on open steps and on a line about the chat copies them', async () => {
  const p = await openWords(f, s, 'phone')
  try {
    for (const kind of ['callout', 'steps', 'renamed line']) {
      const row = await rowOf(p, kind)
      await row.scrollIntoViewIfNeeded()
      await emptied(p)
      await holdRow(row)
      await item(p).click()
      expect(await copiedNow(p)).toBe(WORDS.find(([of]) => of === kind)![1])
      await expect.poll(() => p.getByRole('menuitem').count()).toBe(0)
    }
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('computer: C on a message copies the same, Q quotes it, and where there are no words neither does a thing', async () => {
  const p = await openWords(f, s, 'computer'), box = p.locator('.composer textarea').first()
  const press = async (kind: string, key: string) => { await p.locator(`#m-${s.ids[kind]}`).evaluate((el) => { getSelection()!.removeAllRanges(); (el as HTMLElement).focus() }); await p.keyboard.press(key) }
  try {
    await emptied(p)
    await press('callout', 'Control+c')
    expect(await copiedNow(p)).toBe('**Before it goes out:** the third lamp is dark.\n- **Rope:** too short.')
    await emptied(p)
    await press('sticker', 'Control+c')
    await press('picture alone', 'Control+c')
    expect((await clipboard(p)).text).toBe('nothing copied')
    await press('picture alone', 'q')
    expect(await box.inputValue()).toBe('')
    await press('callout', 'q')
    await expect.poll(() => box.inputValue()).toBe('> **Before it goes out:** the third lamp is dark.\n> - **Rope:** too short.\n')
    await box.fill('')
  } finally { await p.context().close() }
}, 90_000)
