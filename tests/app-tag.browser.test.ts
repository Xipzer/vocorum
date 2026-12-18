// The member list and the profile it opens use the same BOT label as the chat.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, MODES, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

for (const [mode, app] of MODES)
  test.skipIf(!behaviour)(`phone: a bot in the member list and its profile is tagged BOT (as ${mode})`, async () => {
    const p = await f.page({ width: 440, height: 956 }, {}, { touch: true, ...app })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.chat-header .chat-title').tap()
      const tag = p.locator('.channel-panel .member .bot-tag').first()
      await tag.waitFor()
      expect(await tag.innerText()).toBe('BOT')
      expect(await p.locator('.channel-panel .member .bot-tag', { hasText: 'APP' }).count()).toBe(0)
      await p.locator('.channel-panel .member', { has: p.locator('.bot-tag') }).first().tap()
      const card = p.locator('.sheet.profile-sheet .bot-tag')
      await card.waitFor()
      expect(await card.innerText()).toBe('BOT')
    } finally { await p.context().close() }
  }, 60_000)
