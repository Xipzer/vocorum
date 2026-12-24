// The header's More menu (MENU-018) words each item as Discord's where Discord has it (its desktop thread
// menu: Edit Thread, Add to Favorites, Close Thread, Leave Thread, Copy Link; its Mute Thread and
// Notification Settings; Close Thread reopens as Open Thread), and keeps ours for our own items.
// Synthetic threads on a test hub; a computer, and the iPhone app's page More, in both engines.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const DISCORD = ['Edit Thread', 'Add to Favorites', 'Close Thread', 'Leave Thread', 'Copy Link']
const OLD = /^(Edit thread|Copy link|Archive|Unarchive|Leave thread|Join thread|Mute thread|Notification settings|Pinned messages)$/

test.skipIf(!ready)("a computer: a thread's More menu uses Discord's words for Discord's items", async () => {
  const p = await f.page('desktop')
  try {
    // The closing comes back as a live event: WebKit gets those through the paired socket.
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.locator('.chat-header [aria-label="More"]').first().click()
    const items = p.locator('.sheet-layer .sheet .sheet-item')
    await items.first().waitFor()
    const words = (await items.allInnerTexts()).map((t) => t.split('\n')[0]!.trim())
    for (const name of DISCORD) expect(words).toContain(name)
    expect(words.some((w) => w.startsWith('Mute Thread'))).toBe(true)
    expect(words.some((w) => w.startsWith('Notification Settings'))).toBe(true)
    expect(words.filter((w) => OLD.test(w))).toEqual([])
    // A closed thread offers Discord's Open Thread.
    await p.getByRole('menuitem', { name: 'Close Thread', exact: true }).click()
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })
    await expect.poll(async () => {
      await p.locator('.chat-header [aria-label="More"]').first().click()
      const open = await p.getByRole('menuitem', { name: 'Open Thread', exact: true }).count()
      await p.keyboard.press('Escape')
      return open
    }).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)("a phone: the More on a thread's page uses Discord's words, and says nothing the page shows", async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.locator('.chat-header .chat-title').filter({ visible: true }).first().tap()
    await p.getByRole('button', { name: 'More options' }).filter({ visible: true }).first().tap()
    const items = p.locator('.sheet-layer .sheet-item')
    await items.first().waitFor()
    const words = (await items.allInnerTexts()).map((t) => t.split('\n')[0]!.trim())
    for (const name of ['Edit Thread', 'Copy Link']) expect(words).toContain(name)
    for (const name of ['Pinned Messages', 'Members', 'Search', 'Notifications']) expect(words).not.toContain(name)
    expect(words.filter((w) => OLD.test(w))).toEqual([])
  } finally { await p.context().close() }
}, 60_000)
