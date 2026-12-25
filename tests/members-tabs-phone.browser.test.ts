// Discord's members page on iPhone and iPad: the distances between the kind, tab
// label, rule, group heading and first card are the same. Measure the text at its middle.
// A thread's members stand under its agent, whose cards take the heading's place: there the heading is as far under them
// as the next group is under a card.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { TextChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, MODES, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const joins = async (threadId: string) => {
  // This is a bot-created thread. The viewer must actually participate before
  // the member list can be measured. A server membership alone is insufficient.
  const owner = await pairedDevice(f.hub)
  const members = `/client/channels/${threadId}/thread-members`
  expect((await owner.json(members)).user_ids).not.toContain(f.owner)
  expect((await owner.fetch(`${members}/@me`, { method: 'PUT' })).status).toBe(204)
  expect((await owner.json(members)).user_ids).toContain(f.owner)
}
const read = async (p: Page, id: string) => {
  await joins(id)
  await f.go(p, `#/c/${id}`)
  await p.locator('.chat-header .chat-title').tap()
  await p.locator('.channel-panel .member-card').first().waitFor()
  return p.evaluate(() => {
    const box = (s: string) => document.querySelector(s)!.getBoundingClientRect()
    const mid = (r: DOMRect) => (r.top + r.bottom) / 2
    // The rule: the tabs' 1px bottom border.
    const line = box('.channel-page-tabs').bottom - 1
    const agent = [...document.querySelectorAll('.channel-panel .agent-card')].at(-1)?.getBoundingClientRect().bottom
    const on = document.querySelector<HTMLElement>('.channel-page-tabs .tab.on')!
    const label = document.createRange()
    label.selectNodeContents([...on.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!)
    const style = getComputedStyle(on)
    return {
      font: `${style.fontWeight} ${style.fontSize}`,
      ink: style.color === getComputedStyle(document.querySelector('.channel-page-tabs .panel-tab-beam')!).backgroundColor,
      title: Math.round(mid(label.getBoundingClientRect()) - mid(box('.channel-page-kind'))),
      rule: Math.round(line - mid(label.getBoundingClientRect())),
      online: Math.round(mid(box('.channel-panel .panel-section')) - (agent ?? line)),
      agent: agent !== undefined,
      card: Math.round(box('.channel-panel .member-card').top - mid(box('.channel-panel .panel-section'))),
      head: getComputedStyle(document.querySelector('.channel-panel .panel-section')!).fontSize,
    }
  })
}

const pages = [
  ...MODES.map(([mode, app]) => ({ name: `phone as ${mode}`, size: { width: 440, height: 956 }, app })),
  { name: 'iPad portrait', size: { width: 1032, height: 1376 }, app: { ios: true } },
  { name: 'iPad landscape', size: { width: 1376, height: 1032 }, app: { ios: true } },
]
for (const { name, size, app } of pages)
  test.skipIf(!behaviour)(`${name}: the page's tabs and Online heading match Discord`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `Tabs ${name}` })
    const quiet = (await f.demo.website.guild.channels.create({ name: `quiet ${name}`, type: 0 })) as TextChannel
    const plain = await quiet.threads.create({ name: `No agent ${name}` })
    const measures = { font: '600 14px', ink: true, title: 30, rule: 23, card: 17, head: '16px' }
    const p = await f.page(size, {}, { touch: true, ...app })
    try {
      expect(await read(p, thread.id)).toEqual({ ...measures, agent: true, online: 29 })
    } finally { await p.context().close() }
    const q = await f.page(size, {}, { touch: true, ...app })
    try {
      expect(await read(q, plain.id)).toEqual({ ...measures, agent: false, online: 34 })
    } finally { await q.context().close() }
  }, 60_000)
