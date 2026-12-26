// Back from a message opened out of a chat's own page finds its Links, Media, Files or Pins where he left them.
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

for (const tab of ['Links', 'Links, second page', 'Pins'] as const) test.skipIf(!behaviour)(`phone: Back from a message finds ${tab} where he left it`, async () => {
  const more = tab === 'Links, second page', pins = tab === 'Pins', rows = pins ? '.pin' : '.find-row'
  const thread = await f.demo.kimaki.threads.create({ name: `Long list ${tab}` }) as ThreadChannel
  for (let i = 0; i < 40; i++) { const m = await thread.send(`Page ${i}: https://example.com/${tab.length}/${i}`); if (pins) await m.pin() }
  await f.hub.search.flush()
  const p = await f.page('phone', {}, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.app > .chat .chat-header .chat-title').tap()
    const page = p.locator('.channel-panel')
    await page.getByRole('tab', { name: pins ? 'Pins' : 'Links' }).tap()
    await page.locator(rows).first().waitFor()
    if (more) { await page.locator(rows).last().evaluate((el) => el.scrollIntoView()); await expect.poll(() => page.locator(rows).count()).toBe(40) }
    const row = page.locator(rows).nth(more ? 34 : 18)
    await row.scrollIntoViewIfNeeded()
    await p.waitForTimeout(300)
    const before = { words: await row.innerText(), top: Math.round((await row.boundingBox())!.y) }
    // The row's own words open the message; its address would leave the app.
    await row.evaluate((el) => (el.matches('button') ? el as HTMLElement : el.querySelector<HTMLElement>('[aria-label="Jump to message"]')!).click())
    await page.waitFor({ state: 'detached' })
    await p.waitForTimeout(600)
    await p.goBack()
    await p.waitForTimeout(1200)
    const after = await page.locator(rows).evaluateAll((all, words) => { const el = all.find((e) => (e as HTMLElement).innerText === words); return el ? Math.round(el.getBoundingClientRect().top) : `${all.length} rows, not there` }, before.words).catch((e) => String(e))
    expect(after).toBe(before.top)
  } finally { await p.context().close() }
}, 90_000)
