// A found message far back opens in its chat: the button to the newest comes once and stays. It came for a frame or two as the
// stretch was laid above him, went as the browser put him back in his place, and came again.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { f = await startFold({ motion: true }) }, 60_000)
afterAll(async () => { await f?.stop() })

test.each(['phone', 'desktop'])('%s: the way to the newest comes once as a found message opens', async (mode) => {
  const touch = mode === 'phone'
  const p = await f.page(touch ? { width: 390, height: 844 } : { width: 1200, height: 800 }, {}, touch ? { touch: true, ios: true } : {})
  const chat = await f.demo.kimaki.threads.create({ name: `Long ${mode}` })
  const ids: string[] = []
  for (let i = 0; i < 260; i++) ids.push((await chat.send(i === 20 ? `the zebrafish${mode} is here` : `Line ${i}\nand more`)).id)
  await f.go(p, `#/c/${chat.id}`)
  await p.locator(`#m-${ids.at(-1)}`).waitFor()
  await p.evaluate(() => {
    const seen: string[] = []
    let was: Element | null = null
    Object.assign(window, { seen })
    new MutationObserver(() => {
      const now = document.querySelector('.present-button')
      if (now !== was) seen.push(now ? 'there' : 'gone')
      was = now
    }).observe(document.body, { childList: true, subtree: true })
  })
  const press = (at: string) => touch ? p.locator(at).tap() : p.locator(at).click()
  await press(touch ? '.chat-header [aria-label="Search messages"]:visible' : '.chat-header .search-field')
  const field = p.getByRole('textbox', { name: 'Search messages' })
  await field.fill(`zebrafish${mode}`)
  await field.press('Enter')
  await p.locator(`[data-result="${ids[20]}"]`).waitFor()
  await press(`[data-result="${ids[20]}"]`)
  await p.locator(`#m-${ids[20]}`).waitFor()
  await p.locator('.present-button').waitFor({ state: 'attached' })
  await p.waitForTimeout(1000)
  expect(await p.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual(['there'])
  await p.context().close()
}, 90_000)
