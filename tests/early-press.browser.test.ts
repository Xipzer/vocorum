// A chat that has just opened takes each new height at once for a second: its pictures still find their sizes. What he presses in
// that second is answered before his eyes, and moves the chat in one glide as at any later time (tests/leaps-kit.ts).
// FOLD_ENGINE=webkit: the iPhone's engine.
import type { Message, ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })

const SIZES = { phone: { width: 390, height: 844 }, iPad: { width: 1032, height: 1376 }, computer: { width: 1440, height: 900 } }
type Size = keyof typeof SIZES
const line = (i: number) => `Bed ${i} of the garden log.\n\nThe soil is dry at mark ${i} and the leaves are turning.`
const ask = (thread: ThreadChannel) => thread.send({ content: '⚠️ **Permission Required**\n**Type:** `bash`\n**Pattern:** `water all beds`', components: [{ type: 1, components: [{ type: 2, style: 3, label: 'Accept', custom_id: 'permission_once:x' }, { type: 2, style: 2, label: 'Deny', custom_id: 'permission_reject:x' }] }] } as never)

// The app's clock stands from the moment the chat comes in, and goes on with his press: on a slow computer too that is in its first second.
const HELD = `(() => {
  const now = performance.now.bind(performance)
  let at = null, off = 0
  performance.now = () => (at ?? now()) - off
  new MutationObserver((_, me) => { if (document.querySelector('.chat-history')) { me.disconnect(); at = now() } }).observe(document, { subtree: true, childList: true })
  addEventListener('click', () => { if (at !== null) { off += now() - at; at = null } }, true)
})()`

async function opened(size: Size, name: string, rows: (thread: ThreadChannel) => Promise<Message>, held = true) {
  const thread = await f.demo.kimaki.threads.create({ name: `${name} ${size}` }) as ThreadChannel
  for (let i = 0; i < 20; i++) await thread.send(line(i))
  const { id } = await rows(thread)
  const p = await f.page(SIZES[size], {}, { touch: size !== 'computer', ios: size !== 'computer' })
  if (held) await p.addInitScript(HELD)
  await p.route('**/client/interactions', (r) => r.fulfill({ status: 500, json: { error: 'no such table' } }))
  await f.go(p, `#/c/${thread.id}`)
  await p.locator(`#m-${id}`).waitFor()
  await p.waitForTimeout(400)
  return { p, id, thread: thread.id }
}
const top = (p: Page, id: string) => p.evaluate((id) => document.getElementById(`m-${id}`)!.previousElementSibling!.getBoundingClientRect().top, id)

const liked = async (thread: ThreadChannel, m: Message) => (await f.hub.twin.simulateUserReaction({ channelId: thread.id, messageId: m.id, userId: f.owner, emoji: '🌱' }), m)
const PRESSES: Record<string, { rows: (thread: ThreadChannel) => Promise<Message>; press: string; over: (p: Page, id: string) => Promise<unknown> }> = {
  'an answer that is refused, at the end': { rows: ask, press: '.approval-actions .button', over: (p, id) => p.locator(`#m-${id} .interaction-failed`).waitFor() },
  'an answer that is refused, further up': { rows: async (thread) => { const m = await ask(thread); for (let i = 30; i < 32; i++) await thread.send(line(i)); return m }, press: '.approval-actions .button', over: (p, id) => p.locator(`#m-${id} .interaction-failed`).waitFor() },
  'his reaction, taken off': {
    rows: async (thread) => liked(thread, await thread.send(line(40))),
    press: '.reaction.me', over: (p, id) => p.locator(`#m-${id} .reaction.me`).waitFor({ state: 'detached' }),
  },
}
// From the menu of the right button, which stands over the chat and not in it.
const MENU: typeof PRESSES = {
  'a reaction from the menu': {
    rows: (thread) => thread.send(line(40)), press: '.markdown', over: async (p, id) => { await p.getByRole('menuitemcheckbox', { name: /^React/ }).first().click(); await p.locator(`#m-${id} .reaction.me`).waitFor() },
  },
}
for (const size of Object.keys(SIZES) as Size[]) test.skipIf(!behaviour)(`${size}: what he presses in a chat's first second moves it in one glide`, async () => {
  const seen: string[] = []
  for (const [what, { rows, press, over }] of Object.entries(size === 'computer' ? { ...PRESSES, ...MENU } : PRESSES)) {
    const { p, id } = await opened(size, what, rows)
    try {
      const before = await top(p, id)
      await watchLeaps(p, '.app > .chat .chat-history > div > *, .app > .chat > .chat-foot, .app > .chat > .chat-header', true)
      const button = p.locator(`#m-${id} ${press}`).first()
      await (size === 'computer' ? button.click({ button: what in MENU ? 'right' : 'left' }) : button.tap())
      await over(p, id)
      await p.waitForTimeout(700)
      const { found } = await leaps(p)
      expect(Math.abs(await top(p, id) - before), `${what}: the chat moves`).toBeGreaterThan(10)
      for (const l of found) seen.push(`${what}: ${l.x} ${l.y} px at ${l.at} ms, ${l.what}`)
    } finally { await p.context().close() }
  }
  expect(seen).toEqual([])
}, 90_000)

// The app starts with what the device kept of the chat, and its newest page is on the way: seconds on a slow line. What he
// presses meanwhile is no part of that page.
for (const size of Object.keys(SIZES) as Size[]) test.skipIf(!behaviour)(`${size}: what he presses while the chat is still being read moves it in one glide`, async () => {
  const { p, id, thread } = await opened(size, 'still read', PRESSES['his reaction, taken off']!.rows, false), page = Promise.withResolvers<void>()
  try {
    await f.hub.store.setRead(f.owner, [[thread, id]])
    await p.waitForTimeout(1500)
    await p.route(`**/client/channels/${thread}/messages?*`, async (r) => { await page.promise; await r.fallback() })
    await p.reload()
    const button = p.locator(`#m-${id} .reaction.me`)
    await button.waitFor()
    await p.waitForTimeout(1200)
    const before = await top(p, id)
    await watchLeaps(p, '.app > .chat .chat-history > div > *', true)
    await (size === 'computer' ? button.click() : button.tap())
    await button.waitFor({ state: 'detached' })
    await p.waitForTimeout(700)
    expect((await leaps(p)).found).toEqual([])
    expect(await top(p, id) - before).toBeGreaterThan(10)
  } finally { page.resolve(); await p.context().close() }
}, 90_000)
