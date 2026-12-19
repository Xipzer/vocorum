// A phone's screen titles at Discord's iPhone sizes (size-phone-discord.md, measured from his
// crawl 2130/010, 020, 002 and 024): a screen's own title ("Messages", "Notifications") 20 bold;
// a chat's header title and the Settings title 18 bold.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.demo.kimaki.send(`<@${f.owner}> can you look at the footer?`)
  await f.hub.events.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

// The size, and bold (600 or more: the table measured size, not weight).
const type = (l: Locator) => l.evaluate((el) => { const s = getComputedStyle(el); return `${s.fontSize}${Number(s.fontWeight) >= 600 ? ' bold' : ''}` })

for (const width of [390, 430])
  test.skipIf(!behaviour)(`a phone at ${width}: screen titles are Discord's sizes`, async () => {
    const p = await f.page({ width, height: width === 430 ? 932 : 844 }, { theme: 'dark' }, { ios: true, touch: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      expect(await type(p.locator('.chat-header .chat-title').first())).toBe('18px bold')
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.user-panel .inbox-button').tap()
      const inbox = p.locator('.inbox-panel .panel-head .panel-title')
      await expect.poll(() => inbox.innerText()).toBe('Notifications')
      expect(await type(inbox)).toBe('20px bold')
      await p.goBack()
      await inbox.waitFor({ state: 'detached' })
      await p.getByRole('button', { name: 'Direct messages' }).tap()
      const messages = p.locator('.side-title-pill', { hasText: 'Messages' })
      await messages.waitFor()
      expect(await type(messages)).toBe('20px bold')
    } finally { await p.context().close() }
  }, 90_000)
