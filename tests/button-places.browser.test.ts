// Buttons sit where Discord puts them on a desktop: on the line of the text they act on, at its
// right edge, or in a row of buttons. On a phone they stay there too, one or two, in the middle of their text however
// many lines that has, and the text wraps; those of a question, and a failed run's Resume at every width take their own row under
// the text. They are drawn 32px tall on both, on a phone with a 44pt touch area round them.
// FOLD_SHOTS=before|after takes cropped stills for the pairs instead (fold-kit.ts).

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Locator, Page } from 'playwright-core'
import { behaviour, ready, shots, stage, startFold, stills, type Fold } from './fold-kit.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold
let failed: ThreadChannel

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // Signing out the only device also shows the way back, a command with the buttons under it (new-code.browser.test.ts).
  await pairedDevice(f.hub, 'tablet')
  failed = await f.demo.kimaki.threads.create({ name: 'Release notes' })
  await failed.send('Checking the hub commits for the release notes.')
  await failed.send({ content: '-# ✗ ECONNREFUSED: Unable to connect. Is the computer able to access the url?', components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Resume', custom_id: 'run-resume:a7:network' }] }] } as never)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

type Size = 'desktop' | 'phone'

async function settings(p: Page, size: Size, section: string, server = false) {
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (size === 'phone') {
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-row', { hasText: new RegExp(`^${section}$`) }).first().tap()
  } else if (server) {
    await p.locator('.side-title').first().click()
    await p.getByRole('menuitem', { name: /Server Settings/ }).click()
    await p.locator('.settings-nav-item', { hasText: new RegExp(`^${section}$`) }).first().click()
  } else {
    await p.getByRole('button', { name: 'Settings', exact: true }).click()
    await p.getByRole('button', { name: 'User settings' }).click()
    await p.locator('.settings-nav-item', { hasText: new RegExp(`^${section}$`) }).first().click()
  }
}

// Each scene: where to go, the buttons, the text they belong with (null: a row of buttons), and what the still shows.
const device = (p: Page) => p.locator('.settings-list-row', { has: p.locator('.settings-actions') }).first()
const scenes: Array<{ name: string; open: (p: Page, size: Size) => Promise<void>; buttons: (p: Page) => Locator; text: ((p: Page) => Locator) | null; crop: (p: Page) => Locator; /** Only where the row exists. */ only?: Size }> = [
  {
    name: 'resume',
    open: (p) => f.go(p, `#/c/${failed.id}`),
    buttons: (p) => p.locator('.resume-buttons .button'),
    text: (p) => p.locator('.resume-why'),
    crop: (p) => p.locator('.resume-row'),
  },
  {
    name: 'message-buttons',
    open: (p) => f.go(p, `#/c/${f.demo.thread.id}`),
    buttons: (p) => p.locator('.message .action-row .button'),
    text: null,
    crop: (p) => p.locator('.action-row', { has: p.locator('.button') }),
  },
  {
    name: 'pair-device',
    open: async (p, size) => {
      await settings(p, size, 'Devices')
      if (size === 'phone') await p.getByRole('button', { name: 'Add a device' }).tap()
    },
    buttons: (p) => p.locator('.settings-layer').getByRole('button', { name: 'Make a code' }),
    text: null,
    crop: (p) => p.locator('.settings-layer .settings-group', { has: p.getByRole('button', { name: 'Make a code' }) }),
  },
  {
    name: 'check-now',
    open: async (p, size) => {
      await p.route('**/client/setup/health*', (r) => r.fulfill({ json: { checked_at: Date.now(), servers_checked_at: null, rows: [{ id: 'service', group: 'hub', state: 'todo', title: 'After a restart', line: 'The hub does not come back by itself.' }] } }))
      await settings(p, size, 'Setup and health')
    },
    buttons: (p) => p.getByRole('button', { name: 'Check now' }),
    text: (p) => p.locator('.settings-item, .settings-group-head', { has: p.getByRole('button', { name: 'Check now' }) }).locator('.settings-label, .settings-item-note, .settings-note'),
    crop: (p) => p.locator('.settings-item, .settings-group-head', { has: p.getByRole('button', { name: 'Check now' }) }),
  },
  {
    name: 'roles',
    // On a phone it is a row of its own, and so is the next one.
    only: 'desktop',
    open: (p, size) => settings(p, size, 'Roles', true),
    buttons: (p) => p.getByRole('button', { name: 'Create role' }),
    text: (p) => p.locator('.settings-group', { has: p.getByRole('button', { name: 'Create role' }) }).locator('.settings-heading, .settings-note'),
    crop: (p) => p.locator('.settings-group', { has: p.getByRole('button', { name: 'Create role' }) }),
  },
  {
    name: 'invite',
    only: 'desktop',
    open: (p, size) => settings(p, size, 'Members', true),
    buttons: (p) => p.locator('.settings-content').getByRole('button', { name: 'Invite a person' }),
    text: (p) => p.locator('.settings-group', { has: p.getByRole('button', { name: 'Invite a person' }) }).locator('.settings-heading, .settings-note'),
    crop: (p) => p.locator('.settings-group', { has: p.getByRole('button', { name: 'Invite a person' }) }),
  },
  {
    name: 'device-row',
    // On a phone what can be done with a device is on its page (settings-behind.browser.test.ts).
    only: 'desktop',
    open: (p, size) => settings(p, size, 'Devices'),
    buttons: (p) => device(p).locator('.settings-actions .button'),
    text: (p) => device(p).locator('.settings-item-note'),
    crop: (p) => device(p),
  },
  {
    name: 'sign-out-confirm',
    open: async (p, size) => {
      await settings(p, size, 'Devices')
      if (size === 'phone') await p.locator('.settings-push.page .settings-item.opens:has(.settings-device)').first().tap()
      const out = (size === 'phone' ? p.locator('.settings-behind') : device(p)).getByRole('button', { name: 'Log Out' })
      await out.waitFor()
      await (size === 'phone' ? out.tap() : out.click())
    },
    buttons: (p) => p.locator('.settings-confirm .button'),
    text: (p) => p.locator('.settings-confirm > span'),
    crop: (p) => p.locator('.settings-confirm'),
  },
  {
    name: 'column-widths',
    // A phone has no columns, so no row to reset them.
    only: 'desktop',
    open: (p, size) => settings(p, size, 'Appearance'),
    buttons: (p) => p.locator('.settings-item', { hasText: 'Column widths' }).locator('.settings-item-control .button'),
    text: (p) => p.locator('.settings-item', { hasText: 'Column widths' }).locator('.settings-item-note'),
    crop: (p) => p.locator('.settings-item', { hasText: 'Column widths' }),
  },
]

const boxes = (l: Locator) => l.evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height } }))

test.skipIf(!behaviour)('buttons share a line with their text on a desktop and on a phone, at Discord\'s sizes', async () => {
  const long: string[] = []
  for (const size of ['desktop', 'phone'] as const) {
    for (const s of scenes) {
      if (s.only && s.only !== size) continue
      const p = await f.page(size)
      await s.open(p, size)
      const buttons = s.buttons(p)
      await buttons.first().waitFor()
      await buttons.first().scrollIntoViewIfNeeded()
      // At rest: a settings page slides in on a phone, and a button measured or touched mid-slide is
      // somewhere else a frame later. Nothing finite still animating, the button still for two frames.
      await buttons.first().evaluate(async (el) => {
        const frame = () => new Promise((r) => requestAnimationFrame(r))
        for (let still = 0, last = ''; still < 2; ) {
          await frame()
          const moving = document.getAnimations().some((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime as number))
          const at = JSON.stringify(el.getBoundingClientRect())
          still = !moving && at === last ? still + 1 : 0
          last = at
        }
      })
      const drawn = await boxes(buttons)
      if (s.name === 'message-buttons' && size === 'phone') {
        // A message's buttons are those of Discord's iPhone app, each as
        // wide as its label and 32pt tall, side by side, on a phone too.
        const row = await p.locator('.message .action-row', { has: p.locator('.button') }).first().boundingBox()
        for (const b of drawn) {
          expect(Math.round(b.bottom - b.top), `${s.name} phone: 32 tall`).toBe(32)
          expect(Math.round(b.right - b.left), `${s.name} phone: as wide as its label`).toBeLessThan(Math.round(row!.width))
        }
        await p.context().close()
        continue
      }
      for (const b of drawn) expect(b.height, `${s.name} ${size}`).toBe(32)
      if (s.text) {
        const text = await boxes(s.text(p))
        if (s.name === 'resume' || (size === 'phone' && s.name === 'sign-out-confirm')) {
          // Under the text: every button starts below the text's last line, the row's buttons side by
          // side (a failed run's stacked at full width on a phone), lined up with the text's start.
          for (const b of drawn) expect(b.top, `${s.name} ${size}: under its text`).toBeGreaterThanOrEqual(Math.max(...text.map((t) => t.bottom)))
          if (s.name !== 'resume') {
            for (const b of drawn) expect(Math.round(b.top), `${s.name} ${size}: one row`).toBe(Math.round(drawn[0]!.top))
            expect(Math.abs(drawn[0]!.left - Math.min(...text.map((t) => t.left))), `${s.name} ${size}: at the text's start`).toBeLessThanOrEqual(1)
          }
        } else {
          // On the text's line: some line of the text overlaps the button, and the button ends the line.
          expect(text.some((t) => t.top < drawn[0]!.bottom && t.bottom > drawn[0]!.top), `${s.name} ${size}: on its text's line`).toBe(true)
          expect(drawn[0]!.left, `${s.name} ${size}: right of its text`).toBeGreaterThan(Math.max(...text.map((t) => t.right)))
          // However long the text, in the middle of it.
          const lines = await buttons.first().evaluate((el) => {
            const text = el.closest('.settings-item, .settings-list-row, .settings-group-head')?.querySelector('.settings-item-text, .settings-group-head-text')
            const words = document.createRange(), found: Array<{ top: number; bottom: number }> = []
            for (const all = document.createTreeWalker(text ?? document.createElement('i'), NodeFilter.SHOW_TEXT); all.nextNode(); ) {
              words.selectNodeContents(all.currentNode)
              for (const r of words.getClientRects()) if (r.width > 1 && !(found.length && r.top < found.at(-1)!.bottom - 4)) found.push({ top: r.top, bottom: r.bottom })
            }
            return found
          })
          if (lines.length > 1) {
            long.push(`${s.name} ${size}`)
            expect(Math.abs((drawn[0]!.top + drawn[0]!.bottom) / 2 - (lines[0]!.top + lines.at(-1)!.bottom) / 2), `${s.name} ${size}: in the middle of its text`).toBeLessThanOrEqual(2)
          }
        }
      } else {
        // A row: every button on the first one's line.
        for (const b of drawn) expect(Math.round(b.top), `${s.name} ${size}: one row`).toBe(Math.round(drawn[0]!.top))
      }
      if (size === 'phone') {
        // 44pt to touch: 6pt over and under the drawn button still lands on it.
        const b = drawn[0]!
        const hit = await buttons.first().evaluate((el, [x, y1, y2]) => [y1, y2].every((y) => el.contains(document.elementFromPoint(x!, y!))), [(b.left + b.right) / 2, b.top - 5.5, b.bottom + 5.5])
        expect(hit, `${s.name}: 44pt touch area`).toBe(true)
      }
      await p.context().close()
    }
  }
  expect(long).toContain('check-now phone')
}, 300_000)

// A wallpaper has two wherever the page has room for them (PageRoom); on a narrower one a row has one thing at its right.
test.skipIf(!behaviour)('two buttons stay side by side at the right of their row, on the narrowest page that has them too', async () => {
  const p = await f.page('phone')
  await settings(p, 'phone', 'Appearance')
  await p.setViewportSize({ width: 740, height: 956 })
  await p.getByLabel('Wallpaper picture').setInputFiles(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
  const one = p.locator('.settings-item', { has: p.getByRole('button', { name: 'Change picture' }) })
  await one.waitFor()
  for (const width of [740, 640, 560]) {
    await p.setViewportSize({ width, height: 956 })
    const [row, text, ...buttons] = await boxes(one.locator('xpath=self::* | ./*[contains(@class, "settings-item-text")] | .//*[contains(@class, "settings-actions")]/button'))
    const mid = (all: Array<{ top: number; bottom: number }>) => (Math.min(...all.map((b) => b.top)) + Math.max(...all.map((b) => b.bottom))) / 2
    expect(text!.right - text!.left, `${width}: room for the text`).toBeGreaterThanOrEqual(115)
    for (const b of buttons) expect([b.left > text!.right, b.right < row!.right + 1], `${width}: at the right`).toEqual([true, true])
    expect(Math.abs(mid(buttons) - mid([text!])), `${width}: in the middle`).toBeLessThanOrEqual(2)
    expect(buttons.map((b) => Math.round(b.top)), `${width}: side by side`).toEqual(Array(2).fill(Math.round(buttons[0]!.top)))
  }
  await p.context().close()
}, 60_000)

for (const size of ['phone', 'ipad'] as const) test.skipIf(!behaviour)(`a person who is not here yet, ${size}: ${size === 'phone' ? 'the row says so, and Welcome stands on the page behind it' : 'Welcome stands at the right of the name, in its middle'}`, async () => {
  const p = await f.page(size === 'phone' ? 'phone' : { width: 1376, height: 1032 }, {}, { touch: true }), name = `sam${size}`
  await settings(p, size === 'phone' ? 'phone' : 'desktop', 'Members', true)
  const page = p.locator('.settings-layer'), behind = page.locator('.settings-behind > .behind')
  await page.locator('.act, .button').and(page.getByRole('button', { name: 'Invite a person' })).tap()
  await page.getByRole('textbox', { name: 'Username' }).fill(name)
  await page.getByRole('button', { name: 'Create invite' }).tap()
  await page.getByLabel('Pairing code').waitFor()
  await p.keyboard.press('Escape')
  if (size === 'phone') {
    await behind.waitFor({ state: 'detached' })
    const row = page.locator('.settings-item', { hasText: name })
    expect((await row.locator('.settings-item-text').innerText()).split('\n').map((t) => t.trim())).toEqual([name, 'Not yet on Vocorum'])
    expect(await row.locator('button').count()).toBe(0)
    await row.tap()
    await behind.getByRole('button', { name: 'Welcome' }).tap()
    await behind.getByLabel('Pairing code').waitFor()
  } else {
    const row = page.locator('.settings-member-main', { hasText: name })
    await row.getByRole('button', { name: 'Welcome' }).waitFor()
    const [text, button] = await boxes(row.locator('.settings-item-text, .button'))
    expect(button!.left).toBeGreaterThan(text!.right)
    expect(Math.abs((button!.top + button!.bottom - text!.top - text!.bottom) / 2)).toBeLessThanOrEqual(2)
  }
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a phone: a waiting row\'s "Open to answer" is one line of text to see and 44pt to touch', async () => {
  const p = await f.page('phone')
  await f.go(p, '#/channels')
  const link = (await openDashboardTab(p, 'Waiting', true)).locator('.ov-open').first()
  await link.waitFor()
  const b = (await boxes(link))[0]!
  // Measure the line of text, not the touch padding around it. The row draws
  // no Actions control beside it to intercept: a hold on the row opens them.
  const lines = await link.evaluate(el => {
    const range = document.createRange()
    range.selectNodeContents(el.firstChild!)
    return [...range.getClientRects()].filter(r => r.width > 0).map(r => r.height)
  })
  expect(lines).toHaveLength(1)
  expect(lines[0]).toBeGreaterThan(0)
  expect(lines[0]).toBeLessThanOrEqual(18)
  const actions = link.locator('xpath=ancestor::*[contains(@class,"ov-item")]').getByRole('button', { name: /^Actions for/ })
  expect(await actions.evaluate(el => { const r = el.getBoundingClientRect(); return r.width <= 1 && r.height <= 1 })).toBe(true)
  expect(await link.evaluate(el => Boolean(el.closest('.hold-row[data-hold]')))).toBe(true)
  // Check the centre column through the full target, including any extension.
  const reach = await link.evaluate((el, [x, top, bottom]) => {
    const middle = (top! + bottom!) / 2
    let from = middle, to = middle
    while (from > top! - 40 && el.contains(document.elementFromPoint(x!, from - 0.5))) from--
    while (to < bottom! + 40 && el.contains(document.elementFromPoint(x!, to + 0.5))) to++
    return to - from
  }, [(b.left + b.right) / 2, b.top, b.bottom])
  expect(reach).toBeGreaterThanOrEqual(44)
  // It takes nothing from the card under it.
  const next = p.locator('.ov-item').nth(1)
  if (await next.count()) expect((await boxes(next))[0]!.top).toBeGreaterThanOrEqual(b.bottom + 4)
  await p.context().close()
}, 60_000)

test.skipIf(!stills)('stills: each scene, cropped to its buttons', async () => {
  fs.mkdirSync(shots, { recursive: true })
  for (const size of ['desktop', 'phone'] as const) {
    for (const s of scenes) {
      if (s.only && s.only !== size) continue
      const p = await f.page(size)
      await s.open(p, size)
      const crop = s.crop(p).first()
      await crop.waitFor()
      await crop.scrollIntoViewIfNeeded()
      await p.mouse.move(0, 0).catch(() => {})
      await p.waitForTimeout(400)
      const b = (await crop.boundingBox())!
      const view = p.viewportSize()!
      const x = Math.max(0, b.x - 12), y = Math.max(0, b.y - (s.text ? 12 : 64))
      await p.screenshot({ path: path.join(shots, `${stage}-${s.name}-${size}.png`), clip: { x, y, width: Math.min(view.width - x, b.width + 24), height: Math.min(view.height - y, b.y + b.height + 12 - y) } })
      await p.context().close()
    }
  }
}, 360_000)
