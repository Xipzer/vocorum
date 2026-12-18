// A channel's page on a phone, its tabs and its member list's head as Discord's iPhone members sheet
// (his film of 12 Dec, 389.5): semibold 14pt tab labels 30pt under the "Thread in" line and 23pt
// over the rule, the chosen one and its line in the same colour, then "Online — N" in 16pt, 34pt
// under the rule and 17pt over the first card (all measured middle to middle). An iPad keeps its own.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, MODES, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const read = async (p: Page, threadId: string) => {
  // This is a bot-created thread. The viewer must actually participate before
  // the member list can be measured. A server membership alone is insufficient.
  const owner = await pairedDevice(f.hub)
  const members = `/client/channels/${threadId}/thread-members`
  expect((await owner.json(members)).user_ids).not.toContain(f.owner)
  expect((await owner.fetch(`${members}/@me`, { method: 'PUT' })).status).toBe(204)
  expect((await owner.json(members)).user_ids).toContain(f.owner)
  await f.go(p, `#/c/${threadId}`)
  await p.locator('.chat-header .chat-title').tap()
  await p.locator('.channel-panel .member-card').first().waitFor()
  return p.evaluate(() => {
    const box = (s: string) => document.querySelector(s)!.getBoundingClientRect()
    const mid = (r: DOMRect) => (r.top + r.bottom) / 2
    // The rule: the tabs' 1px bottom border.
    const line = box('.channel-page-tabs').bottom - 1
    const on = document.querySelector<HTMLElement>('.channel-page-tabs .tab.on')!
    const label = document.createRange()
    label.selectNodeContents([...on.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!)
    const style = getComputedStyle(on)
    return {
      font: `${style.fontWeight} ${style.fontSize}`,
      ink: style.color === getComputedStyle(document.querySelector('.channel-page-tabs .panel-tab-beam')!).backgroundColor,
      title: Math.round(mid(label.getBoundingClientRect()) - mid(box('.channel-page-kind'))),
      rule: Math.round(line - mid(label.getBoundingClientRect())),
      online: Math.round(mid(box('.channel-panel .panel-section')) - line),
      card: Math.round(box('.channel-panel .member-card').top - mid(box('.channel-panel .panel-section'))),
      head: getComputedStyle(document.querySelector('.channel-panel .panel-section')!).fontSize,
    }
  })
}

for (const [mode, app] of MODES)
  test.skipIf(!behaviour)(`phone: the page's tabs and Online head are Discord's measures (as ${mode})`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `Tabs ${mode}` })
    const p = await f.page({ width: 440, height: 956 }, {}, { touch: true, ...app })
    try {
      expect(await read(p, thread.id)).toEqual({ font: '600 14px', ink: true, title: 30, rule: 23, online: 34, card: 17, head: '16px' })
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('iPad: the page keeps its tabs', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Tabs iPad' })
  const p = await f.page({ width: 1376, height: 1032 }, {}, { touch: true, ios: true })
  try {
    const at = await read(p, thread.id)
    expect([at.font, at.head]).toEqual(['500 13px', '14px'])
  } finally { await p.context().close() }
}, 60_000)
