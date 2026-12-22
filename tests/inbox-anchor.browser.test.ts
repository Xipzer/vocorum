// A jump from a Mentions card leaves an anchor for coming back: the row in place and focused. It belongs
// to the opening right after the jump, on Mentions cards, and only until the person does something else.
import { expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

async function jumped(f: Fold, p: Page) {
  // One per thread: mentions in a row of the same chat fold into one card.
  for (let n = 1; n <= 6; n++) await (await f.demo.website.threads.create({ name: `Parcel ${n}` })).send(`<@${f.owner}> Parcel ${n} ready`)
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.keyboard.press('Control+i')
  await p.getByRole('tab', { name: /^Mentions/ }).click()
  const row = p.locator('.inbox-panel [data-mention]', { hasText: 'Parcel 3 ready' })
  await row.hover()
  await row.getByRole('button', { name: 'Jump', exact: true }).click()
  await p.locator('.inbox-panel').waitFor({ state: 'detached' })
  return row
}
const active = (p: Page) => p.evaluate(() => {
  const a = document.activeElement as HTMLElement | null
  return a?.closest('[data-mention]') ? 'row' : a?.getAttribute('role') === 'tab' ? `tab ${a.textContent}` : a?.tagName ?? ''
})

test.skipIf(!ready)('an opening that lands elsewhere ends the anchor: a later Mentions click keeps focus on the tab', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop', { mentionsDensity: 'all' })
    await jumped(f, p)
    await p.evaluate(() => { location.hash = '#/requests/0123456789ab' })
    const mentions = p.getByRole('tab', { name: /^Mentions/ })
    await expect.poll(() => p.locator('.inbox-tabs [aria-selected=true]').innerText()).toMatch(/^For you/)
    await mentions.click()
    await p.locator('.inbox-panel [data-mention]').first().waitFor()
    await p.waitForTimeout(200)
    expect(await active(p)).toMatch(/^tab Mentions/)
  } finally { await f.stop() }
}, 40_000)

test.skipIf(!ready)('a list that arrives after he moved on does not take his focus', async () => {
  const f = await startFold()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    const p = await f.page('desktop', { mentionsDensity: 'all' })
    await jumped(f, p)
    let holding = false
    await p.route('**/client/inbox*', async r => {
      const response = await r.fetch()
      holding = true
      await held
      await r.fulfill({ response })
    }, { times: 1 })
    // A new mention: what was kept of the list lacks it, so this opening waits for the hub.
    await (await f.demo.website.threads.create({ name: 'Parcel 7' })).send(`<@${f.owner}> Parcel 7 ready`)
    await p.waitForTimeout(500)
    await p.keyboard.press('Control+i')
    await expect.poll(() => holding).toBe(true)
    // He moves on with the keyboard while the list is still on its way.
    await p.keyboard.press('Tab')
    const his = await p.evaluate(() => document.activeElement?.outerHTML.slice(0, 120))
    release()
    await p.locator('.inbox-panel [data-mention]').first().waitFor()
    await p.waitForTimeout(200)
    expect(await active(p)).not.toBe('row')
    expect(await p.evaluate(() => document.activeElement?.outerHTML.slice(0, 120))).toBe(his)
  } finally { release(); await f.stop() }
}, 40_000)

test.skipIf(!ready)('coming straight back still finds the row in place and focused', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop', { mentionsDensity: 'all' })
    const row = await jumped(f, p)
    await p.keyboard.press('Control+i')
    await row.waitFor()
    await expect.poll(() => active(p)).toBe('row')
  } finally { await f.stop() }
}, 40_000)
