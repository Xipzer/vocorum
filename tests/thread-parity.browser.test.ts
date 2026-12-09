// A thread side by side with Discord's at the same size: the composer, the header's search and
// the channel list's categories read as Discord's. Needs `pnpm build:web` and a Playwright
// Chromium (fold-kit.ts).

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (ready) f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!behaviour)('the composer in a thread says Message "<the whole thread name>", on one line cut with an ellipsis where the box ends', async () => {
  const long = await f.demo.kimaki.threads.create({ name: 'Plan how to give the owner a private interface to the agents that does not need the terminal' })
  await long.send('Planned.')
  for (const width of [3840, 1100]) {
    const p = await f.page({ width, height: 900 })
    const box = p.locator('.composer textarea')
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByPlaceholder('Message #website').waitFor()
    const one = (await box.boundingBox())!.height
    await f.go(p, `#/c/${long.id}`)
    await p.getByPlaceholder('Message "Plan how').waitFor()
    expect(await box.getAttribute('placeholder')).toBe('Message "Plan how to give the owner a private interface to the agents that does not need the terminal"')
    // One line at either width: the box keeps the height it has for a short name.
    expect((await box.boundingBox())!.height).toBe(one)
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)("the header's search names the server it searches, with the shortcut in its tooltip, cut with an ellipsis", async () => {
  const p = await f.page({ width: 3840, height: 1200 })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  const field = p.locator('.chat-header .search-field')
  await field.waitFor()
  const server = await p.locator('.side-title-pill').innerText()
  expect(await field.innerText()).toBe(`Search ${server}`)
  expect(await field.locator('kbd').count()).toBe(0)
  expect(await field.getAttribute('title')).toMatch(/^Search \((Ctrl F|⌘F)\)$/)
  expect(await field.locator('span').evaluate((el) => [getComputedStyle(el).textOverflow, getComputedStyle(el).whiteSpace].join(' '))).toBe('ellipsis nowrap')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)("a category's fold chevron follows its label, as Discord's on a computer and a phone (\"Text Channels ⌄\")", async () => {
  for (const size of ['desktop', 'phone'] as const) {
    const p = await f.page(size)
    await f.go(p, `#/c/${f.demo.thread.id}`)
    if (size === 'phone') {
      await p.locator('.chat-header button[aria-label="Channels"]:visible').first().tap()
      await p.locator('.sidebar.open').waitFor()
    }
    const header = p.locator('.sidebar .category-name', { hasText: 'workstation' })
    await header.waitFor()
    const [text, chevron] = await header.evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const words = [...el.childNodes].find((n) => n.nodeType === 3 && n.textContent!.trim())!
      range.selectNode(words)
      return [range.getBoundingClientRect().left, el.querySelector('svg')!.getBoundingClientRect().left]
    })
    expect(chevron).toBeGreaterThan(text!)
    if (process.env['CHEV_SHOTS']) for (const theme of ['vocorum', 'dark']) {
      await p.evaluate((t) => { if (t === 'dark') document.documentElement.dataset['theme'] = 'dark'; else delete document.documentElement.dataset['theme'] }, theme)
      await p.waitForTimeout(200)
      await header.screenshot({ path: `${process.env['CHEV_SHOTS']}/category-${size}-${theme}.png` })
    }
    await p.evaluate(() => { delete document.documentElement.dataset['theme'] })
    // It still folds the category.
    await header.click()
    await expect.poll(() => header.getAttribute('aria-expanded')).toBe('false')
    await header.click()
    await p.context().close()
  }
}, 60_000)
