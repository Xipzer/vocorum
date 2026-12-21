// The direct messages page on a phone is titled "Messages", as Discord's; a desktop's list keeps
// "Direct messages". FOLD_SHOTS takes the phone page in both themes.

import { shownText } from './helpers.ts'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function dms(size: 'phone' | 'desktop', theme: 'vocorum' | 'dark' = 'vocorum') {
  const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.rail-item[aria-label="Direct messages"]').click()
  await p.locator('.dm-list').waitFor()
  return p
}
const title = (p: Page) => shownText(p.locator('.side-title, .dm-head'))

test.skipIf(!behaviour)('a phone titles the page Messages; a desktop keeps Direct messages', async () => {
  const phone = await dms('phone')
  expect(await title(phone)).toBe('Messages')
  await phone.context().close()
  const desk = await dms('desktop')
  expect(await title(desk)).toBe('Direct messages')
  await desk.context().close()
}, 90_000)

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: the phone's Messages page, ${theme} theme`, async () => {
    const p = await dms('phone', theme)
    await still(p, `dm-title-${theme}`)
    await p.context().close()
  }, 90_000)
