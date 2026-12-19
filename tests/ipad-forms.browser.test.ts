// An iPad presents every panel in one of two forms, by one rule (Panels.tsx panelForm), as iOS does
// there: a popover hung from the button that opened it while that button is on the screen, else a form
// sheet, a card in the middle of the dimmed app. Neither draws an X on a touch screen (Xipz, 18 Dec):
// a tap outside, on the dim for a form sheet, puts it away and gives focus back to what opened it.
// Settings is the whole page with its ringed close and no "Esc" (a touch screen has no Esc key), the
// user's as a server's or channel's, as Discord's iPad app (Xipz, 19 Dec). Synthetic channels on a test
// hub; the iPad opened as the app on its side and upright, Discord Dark, both engines.
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const shots = process.env['FORM_SHOTS']
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.demo.website.send('Line of the deploy')
  await f.hub.events.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const tap = (p: Page, sel: string) => p.locator(sel).filter({ visible: true }).first().tap()
const rowMenu = async (p: Page, name: string, item: string) => {
  const row = p.locator('.sidebar .channel', { hasText: name }).filter({ visible: true }).first()
  const at = (await row.boundingBox())!
  await row.dispatchEvent('contextmenu', { clientX: at.x + 60, clientY: at.y + at.height / 2, button: 2 })
  await p.getByRole('menuitem', { name: item, exact: true }).filter({ visible: true }).first().tap()
}
type Surface = { name: string; form: 'popover' | 'form' | 'page'; host: string; open: (p: Page) => Promise<void>; from?: string; at?: () => string }
const SURFACES: Surface[] = [
  { name: "a channel's page", form: 'form', host: '.side-panel.channel-panel', open: p => tap(p, '.chat-header .chat-title') },
  { name: "a thread's page", form: 'form', host: '.side-panel.channel-panel', at: () => f.demo.thread.id, open: p => tap(p, '.chat-header .chat-title') },
  { name: 'Search', form: 'form', host: '.side-panel.search-panel', open: p => p.getByRole('button', { name: 'Search messages', exact: true }).filter({ visible: true }).first().tap() },
  { name: "Threads from a channel's menu", form: 'form', host: '.side-panel.threads-panel', open: p => rowMenu(p, 'kimaki', 'Threads') },
  { name: 'the Inbox', form: 'popover', host: '.side-panel.inbox-panel', from: '.user-panel > .inbox-button', open: p => tap(p, '.user-panel > .inbox-button') },
  { name: 'Agents', form: 'popover', host: '.side-panel.agents-panel', from: '.user-panel > .agents-button', open: p => tap(p, '.user-panel > .agents-button') },
  { name: 'Machines', form: 'popover', host: '.side-panel.machines-panel', from: '.user-panel > .machines-button', open: p => tap(p, '.user-panel > .machines-button') },
  { name: 'User Settings', form: 'page', host: '.settings-layer', open: async p => { await tap(p, '.user-panel-me'); await p.getByText('User Settings').filter({ visible: true }).first().tap() } },
  { name: 'Server Settings', form: 'page', host: '.settings-layer', open: async p => { await tap(p, '.sidebar .side-title'); await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).tap() } },
  { name: "a channel's settings", form: 'page', host: '.settings-layer', open: p => rowMenu(p, 'website', 'Edit Channel') },
]

// Where the panel is and what is around it.
const shape = (p: Page, host: string, from?: string) => p.evaluate(([host, from]) => {
  const el = [...document.querySelectorAll<HTMLElement>(host!)].find(e => e.getBoundingClientRect().width > 0)!
  const r = el.getBoundingClientRect()
  const button = from ? document.querySelector(from)!.getBoundingClientRect() : null
  // Dimmed: what lies at a corner of the window, outside the panel, is a shade.
  const corner = document.elementFromPoint(innerWidth - 4, innerHeight - 4)!
  const shade = corner.closest('.panel-shield, .settings-scrim')
  const dim = shade ? getComputedStyle(shade).backgroundColor : ''
  const x = [...el.querySelectorAll<HTMLElement>('.sheet-dismiss[data-mode=modal]')].filter(b => b.getBoundingClientRect().width > 0)
  return {
    centred: Math.abs(r.left + r.width / 2 - innerWidth / 2) <= 1 && Math.abs(r.top + r.height / 2 - innerHeight / 2) <= 1,
    whole: Math.round(r.width) >= innerWidth - 1 && Math.round(r.height) >= innerHeight - 1,
    dimmed: Boolean(dim) && dim !== 'rgba(0, 0, 0, 0)' && dim !== 'transparent',
    hung: button ? r.bottom <= button.top + 1 && r.left <= button.left && r.right >= button.right : null,
    x: x.length,
    ring: [...el.querySelectorAll<HTMLElement>('.settings-close')].filter(b => b.getBoundingClientRect().width > 0).length,
    esc: /\bEsc\b/.test(el.innerText),
    // The chat behind a form sheet keeps the window's width: nothing beside it squeezes it.
    chat: Math.round([...document.querySelectorAll<HTMLElement>('.chat')].find(c => c.getBoundingClientRect().width > 0)?.getBoundingClientRect().width ?? 0),
  }
}, [host, from] as const)

const TITLES = { form: 'a form sheet in the middle of the dimmed app, with no X', popover: 'a popover hung from its button, with no X', page: 'the whole page, with the ringed close and no Esc' }
const IPADS = [{ side: 'on its side', width: 1376, height: 1032 }, { side: 'upright', width: 820, height: 1180 }]
for (const ipad of IPADS) for (const s of SURFACES) test.skipIf(!ready)(`an iPad ${ipad.side}: ${s.name} is ${TITLES[s.form]}`, async () => {
  const p = await f.page({ width: ipad.width, height: ipad.height }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${s.at?.() ?? f.demo.website.id}`)
    await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
    await p.waitForTimeout(400)
    await s.open(p)
    await p.locator(s.host).filter({ visible: true }).first().waitFor()
    await p.waitForTimeout(700)
    if (shots) {
      fs.mkdirSync(shots, { recursive: true })
      await p.screenshot({ path: `${shots}/${engine}-${ipad.width}-${s.name.replace(/\W+/g, '-').toLowerCase()}.png` })
    }
    const got = await shape(p, s.host, s.from)
    console.log('measure', engine, s.name, JSON.stringify(got))
    if (s.form === 'form') {
      expect(got).toMatchObject({ centred: true, whole: false, dimmed: true, x: 0 })
      // Over the chat, not beside it: the chat keeps its room (upright, Search left it 60px).
      expect(got.chat).toBeGreaterThan(ipad.width / 2)
    }
    // A popover: on its button, nothing dimmed.
    else if (s.form === 'popover') expect(got).toMatchObject({ centred: false, whole: false, dimmed: false, hung: true, x: 0 })
    else expect(got).toMatchObject({ whole: true, ring: 1, esc: false })
    if (s.form === 'form' || s.form === 'popover') {
      // A tap outside it, at the window's corner, puts it away.
      await p.touchscreen.tap(ipad.width - 8, 120)
      await p.locator(s.host).filter({ visible: true }).first().waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
      await expect.poll(() => p.locator(s.host).filter({ visible: true }).count()).toBe(0)
      // Focus goes back to the button that opened it.
      if (s.from) expect(await p.evaluate((from) => document.activeElement === document.querySelector(from), s.from)).toBe(true)
    }
  } finally { await p.context().close() }
}, 60_000)
