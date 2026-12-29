// A message's menu on a computer (right-click or More) is Discord's desktop menu: its words, its order
// and its items, with Vocorum's own (Reactions, Select Messages) after Discord's, and Copy Message ID
// last, in Developer Mode only. FOLD_SHOTS=after takes stills of it in both themes.

import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, shots, startFold, stills, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const menu = async (p: Page, text: string) => {
  const sent = (await p.evaluate(([c, content]) => fetch(`/client/channels/${c}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }) }).then((r) => r.json()), [f.demo.thread.id, text] as const)) as { id: string }
  const row = p.locator(`#m-${sent.id}`)
  await row.waitFor()
  await row.locator('.markdown').first().click({ button: 'right' })
  const sheet = p.locator('.sheet').last()
  await sheet.waitFor()
  return sheet
}
const groups = (sheet: ReturnType<Page['locator']>) => sheet.locator('.sheet-group').evaluateAll((gs) => gs.map((g) => [...g.querySelectorAll('.sheet-item')].map((i) => (i as HTMLElement).innerText.trim())).filter((g) => g.length))

test.skipIf(!ready || Boolean(stills))('a computer: the message menu has Discord\'s desktop words and order; Copy Message ID only in Developer Mode', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    let sheet = await menu(p, 'zz-desktop-menu')
    // In a thread (no Create Thread), the owner's own message.
    expect(await groups(sheet)).toEqual([
      ['Add Reaction'],
      ['Edit Message', 'Reply', 'Forward'],
      ['Copy Text', 'Pin Message', 'Bookmark Message', 'Create Reminder', 'Mark Unread', 'Copy Message Link', 'Select Messages'],
      ['Delete Message'],
    ])
    expect(await sheet.locator('.sheet-item', { hasText: 'Delete Message' }).evaluate((el) => el.classList.contains('red'))).toBe(true)
    await p.keyboard.press('Escape')
    await p.evaluate(() => localStorage.setItem('developer-mode', '1'))
    sheet = await menu(p, 'zz-desktop-menu-dev')
    expect((await groups(sheet)).at(-1)).toEqual(['Copy Message ID'])
    await p.keyboard.press('Escape')
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!ready || Boolean(stills))('a window as narrow as a phone: Delete stays red under a mouse on the sheet, and Yes in the app’s colour in its question', async () => {
  const p = await f.page({ width: 420, height: 844 }, { theme: 'light' })
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const sheet = await menu(p, 'zz-narrow-menu')
    const colour = () => sheet.locator('.sheet-item.red').first().evaluate((el) => getComputedStyle(el).color)
    await p.mouse.move(1, 1)
    const red = await colour()
    expect(await p.locator('.sheet-layer.phone').count()).toBe(1)
    await sheet.locator('.sheet-item.red').hover()
    await expect.poll(colour).toBe(red)
    await sheet.locator('.sheet-item.red').click()
    const answer = p.getByRole('alertdialog', { name: 'Delete Message' }).getByRole('button', { name: 'Yes' })
    await answer.hover()
    // A little darker under the mouse, and not the grey of a row.
    await p.waitForTimeout(300)
    const [r = 0, g = 0, b = 0] = (await answer.evaluate((el) => getComputedStyle(el).backgroundColor)).match(/[\d.]+/g)!.map(Number)
    expect(Math.max(r, g, b)).toBeGreaterThan(1.5 * Math.min(r, g, b))
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!stills)('stills: the message menu on a computer, both themes', async () => {
  for (const theme of ['vocorum', 'dark'] as const) {
    const p = await f.page('desktop', { theme })
    try {
      await f.go(p, `#/c/${f.demo.thread.id}`)
      const sheet = await menu(p, 'Have a look at the numbers from this morning before the call.')
      await p.waitForTimeout(300)
      await sheet.screenshot({ path: path.join(shots, `desktop-message-menu-${theme}.png`), animations: 'disabled' })
    } finally {
      await p.context().close()
    }
  }
}, 60_000)
