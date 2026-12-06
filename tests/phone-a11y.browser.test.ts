// What VoiceOver (and the iPhone crawler) can reach on a phone: only the pane in front, each
// message as an article with its long-press menu as a named action, the chat's title as a
// heading, the panes as landmarks, the categories as headings.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!behaviour)('phone: the covered pane is hidden from VoiceOver, messages are articles with More actions, and the panes have headings and landmarks', async () => {
  const p = await f.page('phone')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const hidden = () => p.evaluate(() => ({ list: document.querySelector('.app > .sidebar')!.getAttribute('aria-hidden') === 'true', chat: document.querySelector('.app > section')!.getAttribute('aria-hidden') === 'true' }))
  // The chat in front: the list behind it is hidden from VoiceOver.
  await expect.poll(hidden).toEqual({ list: true, chat: false })
  expect(await p.getByRole('main').count()).toBe(1)
  expect(await p.getByRole('navigation', { name: 'Channels' }).count()).toBe(0)
  expect(await p.getByRole('heading', { level: 1 }).first().innerText()).toContain('kimaki')
  // A message: an article, with the long press's menu as a button VoiceOver can find.
  const message = p.getByRole('article').last()
  const more = message.getByRole('button', { name: 'More actions', includeHidden: true })
  expect(await more.count()).toBe(1)
  expect(await more.getAttribute('tabindex')).toBe('-1')
  await more.evaluate((el) => (el as HTMLButtonElement).click())
  await p.locator('.sheet-layer').waitFor()
  await p.keyboard.press('Escape')
  await p.locator('.sheet-layer').waitFor({ state: 'detached' })
  // The list in front: now the chat is the one hidden.
  await p.locator('.chat-header .menu').first().tap()
  await p.locator('.sidebar.open').waitFor()
  await expect.poll(hidden).toEqual({ list: false, chat: true })
  expect(await p.getByRole('navigation', { name: 'Channels' }).count()).toBe(1)
  expect(await p.locator('.sidebar').getByRole('heading', { level: 3 }).count()).toBeGreaterThan(0)
  // A category's heading takes no room: its button sits where it did.
  expect(await p.locator('.category-head').first().evaluate((el) => getComputedStyle(el).display)).toBe('contents')
  // Wide, nothing is hidden.
  await p.setViewportSize({ width: 1200, height: 800 })
  await expect.poll(hidden).toEqual({ list: false, chat: false })
  await p.context().close()
}, 60_000)
