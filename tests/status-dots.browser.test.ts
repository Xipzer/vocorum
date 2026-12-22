// A status dot is never cut. Wherever a small avatar carries one (the member list, the channel
// page, a direct message's row, the user panel's light, a profile, Settings' members, the phone
// header's "N Online"), the dot and the ring around it lie inside every box that clips: found by walking
// each surface and measuring every dot on it, so a new surface built with the same dot is covered
// when it is added to the walk.

import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, MODES, ready, startFold, type AppMode, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // Real pictures, as his: an image stands on the line of text around it, which a letter's circle does not show.
  const owner = await pairedDevice(f.hub, 'pictures')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  expect((await owner.fetch('/client/me/avatar', { method: 'PUT', headers: { 'content-type': 'image/png' }, body: png })).status).toBe(200)
  expect((await owner.fetch('/client/machine-icons/workstation/avatar', { method: 'PUT', body: png })).status).toBe(200)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

// Every dot on screen, and of those the ones a clipping box cuts: the dot's own box grown by its
// ring, against each ancestor that hides what leaves it (on an axis it does not scroll).
const dots = (p: Page) =>
  p.evaluate(() => {
    const seen: string[] = []
    const cut: string[] = []
    const off: string[] = []
    for (const dot of document.querySelectorAll<HTMLElement>('.presence, .rail-presence, .system-light > i')) {
      const r = dot.getBoundingClientRect()
      // Only what is on screen: a list lying off screen (a phone's, behind the open chat) shows no dot to cut.
      if (!r.width || !dot.offsetParent || r.right <= 0 || r.left >= innerWidth || r.bottom <= 0 || r.top >= innerHeight) continue
      const ring = Number(/(\d+(?:\.\d+)?)px(?: inset)?$/.exec(getComputedStyle(dot).boxShadow)?.[1] ?? 0)
      const where = `${dot.className} in .${[...(dot.parentElement?.classList ?? [])].join('.')} of .${[...(dot.closest('aside, nav, header, section, dialog, .sheet, .user-panel')?.classList ?? [])].join('.')}`
      seen.push(where)
      // The picture's own cut lies about the dot's middle (his screenshot, 22 Dec: 4 px too high in a member's row).
      const holder = dot.closest<HTMLElement>('.member-avatar, .dm-avatar, .title-avatar, .profile-avatar')
      const face = holder?.querySelector<HTMLElement>(':scope > .avatar')
      if (holder && face) {
        const f = face.getBoundingClientRect()
        const of = (name: string) => parseFloat(getComputedStyle(holder).getPropertyValue(name)) || 0
        const x = f.right + of('--dot-inset') - of('--dot-x') - of('--dot') / 2 - (r.left + r.right) / 2
        const y = f.bottom + of('--dot-inset') - of('--dot-y') - of('--dot') / 2 - (r.top + r.bottom) / 2
        if (Math.abs(x) > 0.6 || Math.abs(y) > 0.6) off.push(`${where}: its cut lies ${x.toFixed(1)}, ${y.toFixed(1)} from it`)
      }
      for (let box = dot.parentElement; box && box !== document.documentElement; box = box.parentElement) {
        const s = getComputedStyle(box)
        const b = box.getBoundingClientRect()
        const clips = (overflow: string, scrolls: boolean) => overflow === 'hidden' || overflow === 'clip' || ((overflow === 'auto' || overflow === 'scroll') && !scrolls)
        const over: string[] = []
        if (clips(s.overflowX, box.scrollWidth > box.clientWidth)) {
          if (r.left - ring < b.left - 0.5) over.push(`left by ${(b.left - (r.left - ring)).toFixed(1)}`)
          if (r.right + ring > b.right + 0.5) over.push(`right by ${(r.right + ring - b.right).toFixed(1)}`)
        }
        if (clips(s.overflowY, box.scrollHeight > box.clientHeight)) {
          if (r.top - ring < b.top - 0.5) over.push(`top by ${(b.top - (r.top - ring)).toFixed(1)}`)
          if (r.bottom + ring > b.bottom + 0.5) over.push(`bottom by ${(r.bottom + ring - b.bottom).toFixed(1)}`)
        }
        if (over.length) cut.push(`${where}: cut by .${[...box.classList].join('.')} at the ${over.join(', ')}`)
      }
    }
    return { seen, cut, off }
  })

async function check(p: Page, surface: string, least = 1) {
  await p.waitForTimeout(500)
  const { seen, cut, off } = await dots(p)
  expect(seen.length, `${surface}: dots seen (${seen.join(' | ')})`).toBeGreaterThanOrEqual(least)
  expect(cut, surface).toEqual([])
  expect(off, surface).toEqual([])
}

test.skipIf(!behaviour)('a computer: no status dot is cut in the member column, a profile, a direct message row, the user panel or Settings', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header').getByRole('button', { name: 'Members', exact: true }).click()
  await p.locator('.members-panel .member').first().waitFor()
  await check(p, 'the member column', 2)
  // The measure itself: a box that hides what leaves it, around an avatar, is reported.
  await p.addStyleTag({ content: '.member-avatar { overflow: hidden } .member-avatar > .presence { right: -4px }' }).then((tag) => tag.evaluate((el) => (el as Element).setAttribute('data-probe', '')))
  expect((await dots(p)).cut.some((line) => line.includes('cut by .member-avatar'))).toBe(true)
  await p.evaluate(() => document.querySelector('style[data-probe]')!.remove())
  // The user panel's own light is among them.
  expect((await dots(p)).seen.some((line) => line.includes('system-light'))).toBe(true)
  await p.locator('.members-panel .member').first().click()
  await p.locator('.sheet-layer .presence').first().waitFor()
  await check(p, 'a profile card', 3)
  await p.keyboard.press('Escape')
  const dm = await p.evaluate(() => fetch('/client/dms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ machine: 'workstation' }) }).then((r) => r.json() as Promise<{ id: string }>))
  await f.go(p, `#/c/${dm.id}`)
  await p.locator('.dm-row .presence').first().waitFor()
  await check(p, 'the direct messages list')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  // Invite people, in the server's menu, opens Settings at its members.
  await p.locator('.side-title').click()
  await p.locator('.sheet-item', { hasText: 'Invite to Server' }).click()
  await p.getByRole('form', { name: 'Invite a person' }).waitFor()
  await p.locator('.settings-member .presence').first().waitFor()
  await check(p, "Settings' members")
  await p.context().close()
}, 90_000)

// Each test of a phone or an iPad runs twice: in a browser's window, and as the iPhone and iPad app, where the
// keyboard lies over the page and the message box carries a transform (what his devices run).
const inBoth = (title: string, body: (app: AppMode, mode: string) => Promise<void>, timeout = 90_000) => { for (const [mode, app] of MODES) test.skipIf(!behaviour)(`${title} (as ${mode})`, () => body(app, mode), timeout) }

for (const [name, size] of [['a phone', { width: 440, height: 956 }], ['an iPad', { width: 1376, height: 1032 }]] as const)
  inBoth(`${name}: no status dot is cut in the header, the member list, the channel page or a profile`, async (app) => {
    const p = await f.page(size, {}, { touch: true, ...app })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .chat-title').waitFor()
    await check(p, 'the chat and its header', 0)
    await p.locator('.chat-header .chat-title').tap()
    await p.locator('.channel-panel .member').first().waitFor()
    await check(p, "the channel page's members", 2)
    await p.locator('.channel-panel .member').first().tap()
    await p.locator('.sheet-layer .presence').first().waitFor()
    await check(p, 'a profile', 1)
    await p.context().close()
  }, 90_000)
