// A phone's menu sheets head and group as Discord's iPhone sheets (his film of 12 Dec, 416.3 and
// 536.0): a title in words alone is bold, 18pt and centred, its line under it centred too; rows of
// one kind share one card, so no card holds a lone row beside others of its kind.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, MODES, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const sheet = (p: Page) => p.evaluate(() => {
  const all = [...document.querySelectorAll('.sheet-layer.phone .sheet')]
  const sh = all.at(-1)!
  const title = sh.querySelector<HTMLElement>('.sheet-title')!
  const r = document.createRange()
  r.selectNodeContents(title)
  const ink = r.getBoundingClientRect(), box = sh.getBoundingClientRect()
  const style = getComputedStyle(title)
  return {
    title: title.textContent,
    font: `${style.fontWeight} ${style.fontSize}`,
    centred: Math.abs((ink.left - box.left) - (box.right - ink.right)) <= 1,
    sub: sh.querySelector('.sheet-sub') ? getComputedStyle(sh.querySelector('.sheet-head')!).textAlign : null,
    groups: [...sh.querySelectorAll('.sheet-group')].map((g) => [...g.querySelectorAll('.sheet-item')].map((i) => i.querySelector('.sheet-label, span')?.textContent ?? i.textContent)),
  }
})

for (const [mode, app] of MODES)
  test.skipIf(!behaviour)(`phone: the bell's sheets have Discord's centred titles and grouped rows (as ${mode})`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `Bell ${mode}` })
    await f.hub.twin.simulateThreadMember({ channelId: thread.id, userId: f.owner, joined: true })
    const p = await f.page({ width: 440, height: 956 }, {}, { touch: true, ...app })
    try {
      await f.go(p, `#/c/${thread.id}`)
      await p.locator('.chat-header .chat-title').tap()
      await p.locator('.channel-panel .member').first().waitFor()
      await p.locator('.channel-page-acts').getByRole('button', { name: 'Notifications' }).tap()
      await p.getByRole('menuitem', { name: 'For 1 hour', exact: true }).waitFor()
      const mute = await sheet(p)
      expect([mute.title, mute.font, mute.centred, mute.sub]).toEqual(['Mute this thread', '700 18px', true, 'center'])
      await p.getByRole('menuitem', { name: /^Notification Settings/ }).tap()
      await p.getByRole('menuitemradio', { name: 'Nothing' }).waitFor()
      await p.waitForTimeout(300)
      const settings = await sheet(p)
      expect([settings.title, settings.font, settings.centred]).toEqual(['Notification Settings', '700 18px', true])
      // The levels first, as Discord's; then this chat's and this device's rows in one card.
      expect(settings.groups[0]!.length).toBe(4)
      expect(settings.groups.every((g) => g.length > 1)).toBe(true)
    } finally { await p.context().close() }
  }, 60_000)
