// The Dashboard was a page at #/overview. Every way that still leads there (a link, a bookmark or a restored window,
// Back onto an entry of before the update) shows his last chat, on a computer and on a phone.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

const OLD = '#/overview'
let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const hash = (p: Page) => p.evaluate(() => location.hash)
const follow = (p: Page, to: string) => p.evaluate((to) => { location.hash = to }, to)
// The chat is what he sees: on a phone it is in front of the list.
async function reads(p: Page, name: string) {
  await expect.poll(() => p.locator('.app > .chat .composer textarea').getAttribute('placeholder').catch(() => '')).toContain(name)
  await expect.poll(() => p.evaluate(() => {
    const at = document.elementFromPoint(innerWidth - 60, innerHeight / 2)
    return Boolean(at?.closest('.app > .chat')) && !document.querySelector('.sidebar.open')
  })).toBe(true)
}

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`${size}: a window opened there shows his last chat`, async () => {
    const p = await f.page(size)
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await reads(p, 'website')
      await p.goto('about:blank')
      await f.go(p, OLD)
      await reads(p, 'website')
      expect(await hash(p)).not.toBe(OLD)
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: a link there from another page opens his last chat, and from that chat it changes nothing`, async () => {
    const p = await f.page(size)
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await reads(p, 'kimaki')
      await follow(p, `#/c/${f.demo.website.id}`)
      await reads(p, 'website')
      await follow(p, NO_CHAT)
      await p.locator('.chat.terminal-page').waitFor()
      await follow(p, OLD)
      await reads(p, 'website')
      expect(await hash(p)).toBe(`#/c/${f.demo.website.id}`)
      await follow(p, OLD)
      await expect.poll(() => hash(p)).toBe(`#/c/${f.demo.website.id}`)
      await reads(p, 'website')
      // Back is where he was before it: the page the first link left.
      await p.evaluate(() => history.back())
      await p.locator('.chat.terminal-page').waitFor()
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: Back passes an entry of before the update`, async () => {
    const p = await f.page(size)
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await reads(p, 'kimaki')
      // As the page left it: an entry of its own with the app's number on it.
      await p.evaluate((old) => history.pushState({ ...history.state, vocorumRoute: history.state.vocorumRoute + 1 }, '', old), OLD)
      await p.evaluate((to) => { history.pushState({ ...history.state, vocorumRoute: history.state.vocorumRoute + 1 }, '', to) }, `#/c/${f.demo.website.id}`)
      await p.reload()
      await reads(p, 'website')
      await p.evaluate(() => history.back())
      await reads(p, 'kimaki')
      expect(await hash(p)).toBe(`#/c/${f.demo.kimaki.id}`)
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!behaviour)('a device with no chat yet starts as it does without an address', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, OLD)
    await p.locator('.app > .chat').waitFor()
    expect(await hash(p)).not.toBe(OLD)
  } finally { await p.context().close() }
}, 60_000)

// A phone's Terminal has the arrow to the channels, as every page there.
test.skipIf(!behaviour)('Close on the Terminal goes back to where he was, and to his last chat where there is no way back', async () => {
  const p = await f.page('desktop')
  const close = () => p.locator('.chat.terminal-page').getByRole('button', { name: 'Close', exact: true }).click()
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await reads(p, 'website')
    await follow(p, NO_CHAT)
    await close()
    await reads(p, 'website')
    await p.goto('about:blank')
    await f.go(p, NO_CHAT)
    await close()
    await reads(p, 'website')
  } finally { await p.context().close() }
}, 60_000)
