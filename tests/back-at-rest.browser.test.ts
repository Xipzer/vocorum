// What he opens, holds or drags and lets go of leaves nothing behind. The parts that are always there (the header,
// the list, the message box) are read before and after each: every inline style, every mark on them, and what is
// drawn of them (their size, place, tilt and light). A + that stayed a third larger after a voice note was dropped
// on the bin had been in his app for six days, and no test of the note could see it: each looked at what it moved
// and not at what stood there afterwards. A new gesture is one line here.
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { FLICK, finger, settle, stroke } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const icon = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
const KEYBOARD = 336
// His photos, his keyboard (up while a field has the focus, as iOS keeps it) and his microphone, stood in for.
const PHONE = `(() => {
  const base = window.__TAURI_INTERNALS__.invoke
  const all = Array.from({ length: 40 }, (_, i) => ({ id: 'P' + i, kind: 'image', width: 3024, height: 4032, created: Date.UTC(2026, 11, 12) - i * 600000, name: 'IMG_' + i + '.jpg' }))
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => cmd === 'photos_status' ? 'granted' : cmd === 'photos_recent' ? all.filter((p) => args.before === undefined || p.created < args.before).slice(0, args.limit) : base(cmd, args)
  const say = (h) => { const r = document.documentElement; r.dataset.kbAt = String(Date.now()); r.style.setProperty('--kb-duration', '60ms'); r.style.setProperty('--kb-height', h + 'px'); r.style.setProperty('--kb-inset', h + 'px'); r.toggleAttribute('data-kb-up', h > 0); window.dispatchEvent(new CustomEvent('vocorum:keyboard', { detail: { height: h } })) }
  let up = 0
  setInterval(() => { const t = document.activeElement, want = t instanceof HTMLTextAreaElement || t instanceof HTMLInputElement ? ${KEYBOARD} : 0; if (want !== up) say(up = want) }, 40)
  let tone
  navigator.mediaDevices.getUserMedia = async () => {
    if (!tone) { const a = new AudioContext(), o = a.createOscillator(), d = a.createMediaStreamDestination(); o.connect(d); o.start(); await a.resume(); tone = d.stream }
    return tone.clone()
  }
})()`

const rest = async (p: Page) => { await p.waitForTimeout(350); await settle(p) }
/** What stands there: each part by its place in the page, with what is written on it and how it is drawn. A keyboard of no
 *  height is the same as none, the suggestions' room (--above-box) is measured as they open, and data-tip is where a control's
 *  title waits once it was pressed (Tooltip.tsx): the label itself, .tip, may not be left.
 *  Not asked in WebKit: a tap here makes a mouse's pointerover there, and a finger on an iPhone or iPad makes none. */
const standing = (p: Page) => p.evaluate((tip) => {
  const out: Record<string, string> = {}
  const parts = 'html, body, #root, .app, .app > *, .chat-header, .chat-header *, .chat-foot, .chat-foot *, .sidebar > *, .user-panel *, .rail *, .chat-history' + tip
  const seen = new Map<string, number>()
  for (const el of document.querySelectorAll<HTMLElement | SVGElement>(parts)) {
    // What he cannot press or read by itself is the drawing inside an icon.
    if (el instanceof SVGElement && el.tagName !== 'svg') continue
    const name = `${el.parentElement?.className?.toString().split(' ')[0] ?? ''}>${el.tagName.toLowerCase()}.${el.className?.toString().split(' ')[0] ?? ''}`, n = (seen.get(name) ?? 0) + 1
    seen.set(name, n)
    const s = getComputedStyle(el), r = el.getBoundingClientRect()
    const marks = [...el.attributes].filter((a) => (a.name.startsWith('data-') && !/^data-(kb-at|hover|by-key|nav|input|tip)/.test(a.name)) || a.name === 'inert' || a.name === 'aria-hidden').map((a) => `${a.name}=${a.value}`).sort()
    out[`${name}:${n}`] = JSON.stringify({ style: el.style.cssText.replace(/--(kb-(duration: \d+ms|\w+: 0px)|above-box: \d+px); ?/g, '').trim(), marks, drawn: [s.scale, s.translate, s.rotate, s.transform, s.opacity, s.filter, s.visibility], box: [r.x, r.y, r.width, r.height].map(Math.round) })
  }
  return out
}, engine === 'chromium' ? ', .tip' : '')
const changed = (was: Record<string, string>, now: Record<string, string>) => {
  const out: string[] = []
  for (const k of new Set([...Object.keys(was), ...Object.keys(now)])) if (was[k] !== now[k]) out.push(`${k} ${was[k] ?? 'was not there'} -> ${now[k] ?? 'gone'}`)
  return out
}

const back = async (p: Page) => { await p.evaluate(() => history.back()); await rest(p) }
const list = async (p: Page) => { if (!(await p.locator('.sidebar.open').count())) await p.locator('.chat-header .menu').tap(); await p.locator('.sidebar.open').waitFor(); await rest(p) }
const chat = async (p: Page) => { if (await p.locator('.sidebar.open').count()) await p.locator(`.channel-list [data-nav="${f.demo.kimaki.id}"]`).first().tap(); await p.locator('.sidebar.open').waitFor({ state: 'detached' }); await rest(p) }
const at = async (p: Page, selector: string) => { const b = (await p.locator(selector).locator('visible=true').first().boundingBox())!; return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) } }
const hold = (p: Page, selector: string) => p.locator(selector).locator('visible=true').last().evaluate((el) => { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + Math.min(40, r.width / 2), clientY: r.y + r.height / 2 })) })
const pullOff = async (p: Page, card: string) => { const b = (await p.locator(card).last().boundingBox())!; await stroke(p, { x: b.x + b.width / 2, y: b.y + 30 }, 'down', FLICK); await p.locator(card).waitFor({ state: 'detached' }) }

// A voice note: held, slid to `way` and let go there.
const note = (way: 'bin' | 'lock' | 'send') => async (p: Page) => {
  const mic = await at(p, '.composer .mic'), hand = await finger(p, { x: mic.x })
  await hand.down(mic.y)
  await p.locator('.recording-label[aria-busy="false"]').waitFor()
  await p.waitForTimeout(700)
  if (way === 'bin') { const bin = await at(p, '.rec-trash'); for (let i = 1; i <= 8; i++) await hand.move({ x: mic.x + ((bin.x - mic.x) * i) / 8, y: mic.y }) }
  if (way === 'lock') for (let i = 1; i <= 8; i++) await hand.move({ x: mic.x, y: mic.y - 14 * i })
  await hand.up()
  if (way === 'lock') { await p.locator('.rec-lock').waitFor({ state: 'detached' }); await p.waitForTimeout(400); await p.getByRole('button', { name: 'Discard voice message' }).tap() }
  await p.locator('.recording-label').waitFor({ state: 'detached' })
}
const drawer = (button: string, sheet: string, off: (p: Page) => Promise<unknown>) => async (p: Page) => { await p.getByRole('button', { name: button }).first().tap(); await p.locator(sheet).waitFor(); await rest(p); await off(p); await p.locator(sheet).waitFor({ state: 'detached' }) }

const letGo = (p: Page) => p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

const IN_CHAT: Record<string, (p: Page) => Promise<unknown>> = {
  'the + drawer, tapped again for the keyboard': async (p) => { await drawer('Add to message', '.attach-sheet', () => p.getByRole('button', { name: 'Add to message' }).first().tap())(p); await rest(p); await letGo(p) },
  'the + drawer, Back': drawer('Add to message', '.attach-sheet', back),
  'the + drawer, thrown down': drawer('Add to message', '.attach-sheet', async (p) => { const g = await at(p, '.attach-grab'); await stroke(p, g, 'down', FLICK) }),
  'the emoji drawer, Back': drawer('Emoji', '.emoji-drawer', back),
  'the keyboard, up and down': async (p) => { await p.locator('.composer textarea').tap(); await rest(p); await letGo(p) },
  'the keyboard, then the + drawer, then Back': async (p) => { await p.locator('.composer textarea').tap(); await rest(p); await p.getByRole('button', { name: 'Add to message' }).first().tap(); await p.locator('.attach-sheet').waitFor(); await rest(p); await back(p); await letGo(p) },
  "a message's sheet, thrown down": async (p) => { await hold(p, '.chat-history .message .markdown'); await p.locator('.sheet-layer .sheet').waitFor(); await rest(p); await pullOff(p, '.sheet-layer .sheet') },
  "a message's sheet, Back": async (p) => { await hold(p, '.chat-history .message .markdown'); await p.locator('.sheet-layer .sheet').waitFor(); await rest(p); await back(p) },
  'a swipe to reply, given up': async (p) => { const m = (await p.locator('.chat-history .message .markdown').last().boundingBox())!; await stroke(p, { x: 300, y: m.y + 6 }, 'left', [[12, 20], [24, 50], [24, 400]]) },
  "the chat's page, Back": async (p) => { await p.locator('.chat-header .chat-title').tap(); await p.locator('.channel-panel, .side-panel, .sheet').first().waitFor(); await rest(p); await back(p) },
  'a swipe back, given up': async (p) => { await stroke(p, { x: 6, y: 400 }, 'right', [[20, 20], [60, 60], [60, 400], [20, 460], [10, 700]]) },
  'the list, and the chat again': async (p) => { await list(p); await chat(p) },
  'the keyboard up, the list, and the chat again': async (p) => { await p.locator('.composer textarea').tap(); await rest(p); await list(p); await chat(p) },
  'the list while a sheet is still going, and the chat again': async (p) => {
    await hold(p, '.chat-history .message .markdown'); await p.locator('.sheet-layer .sheet').waitFor(); await rest(p)
    const b = (await p.locator('.sheet-layer .sheet').boundingBox())!, menu = await at(p, '.chat-header .menu')
    await stroke(p, { x: b.x + b.width / 2, y: b.y + 30 }, 'down', FLICK)
    await p.touchscreen.tap(menu.x, menu.y)
    await rest(p); await list(p); await chat(p)
  },
  ...(engine === 'chromium' && {
    'a voice note dropped on the bin': note('bin'),
    'a voice note locked, then discarded': note('lock'),
    'a voice note sent': note('send'),
  }),
}
const IN_LIST: Record<string, (p: Page) => Promise<unknown>> = {
  'Notifications, Back': async (p) => { await p.locator('.user-panel .inbox-button').tap(); await p.locator('.inbox-panel').waitFor(); await rest(p); await back(p) },
  'Notifications, pulled off': async (p) => { await p.locator('.user-panel .inbox-button').tap(); await p.locator('.inbox-panel').waitFor(); await rest(p); await pullOff(p, '.inbox-panel') },
  'Notifications, swiped half and back': async (p) => { await p.locator('.user-panel .inbox-button').tap(); await p.locator('.inbox-panel').waitFor(); await rest(p); await stroke(p, { x: 80, y: 400 }, 'right', [[20, 20], [90, 60], [90, 400], [40, 460], [20, 700]]); await rest(p); await back(p) },
  'Agents, pulled off': async (p) => { await p.locator('.user-panel .agents-button').tap(); await p.locator('.agents-panel').waitFor(); await rest(p); await pullOff(p, '.agents-panel') },
  'his profile, Back': async (p) => { await p.locator('.sidebar .user-panel-me').tap(); await p.locator('.self-sheet').waitFor(); await rest(p); await back(p) },
  'Settings, pulled off, and his profile': async (p) => { await p.locator('.sidebar .user-panel-me').tap(); await p.locator('.self-sheet').waitFor(); await rest(p); await p.locator('.self-sheet').getByRole('button', { name: /^Settings/ }).first().tap(); await p.locator('.settings-layer').waitFor(); await rest(p); await pullOff(p, '.settings-layer'); await rest(p); if (await p.locator('.self-sheet').count()) await back(p) },
  "a channel's sheet, thrown down": async (p) => { await hold(p, `.channel-list [data-nav="${f.demo.website.id}"]`); await p.locator('.sheet-layer .sheet').waitFor(); await rest(p); await pullOff(p, '.sheet-layer .sheet') },
  'Create Channel, Back': async (p) => { await p.locator('.channel-list .category-name').first().evaluate((el) => { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 40, clientY: r.y + 10 })) }); await rest(p); await p.locator('.sheet-layer').getByRole('menuitem', { name: 'Create Channel' }).tap(); await p.locator('.modal.create-channel').waitFor(); await rest(p); await back(p) },
}

for (const [where, all] of [['in a chat', IN_CHAT], ['in the list', IN_LIST]] as const)
  test.skipIf(!behaviour)(`as the app on a phone, ${where}: whatever he opens, holds or drags leaves nothing behind`, async () => {
    const p = await f.page('phone', {}, { touch: true, ios: ['keyboard', 'keyboard-overlay', 'keyboard-moving', 'viewport', 'photos', 'photos-pick'] })
    try {
      await p.context().addInitScript(PHONE)
      await p.context().route('**/app/photos/thumb/**', (route) => route.fulfill({ contentType: 'image/png', body: icon }))
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.chat-history .message').last().waitFor()
      if (all === IN_LIST) await list(p)
      await rest(p)
      for (const [name, act] of Object.entries(all)) {
        const was = await standing(p)
        await act(p); await rest(p)
        expect.soft(changed(was, await standing(p)), name).toEqual([])
      }
    } finally { await p.context().close() }
  }, 240_000)

// A notification that comes while his finger holds the chat half way back (reported 9 and 12 Dec: a shadow stayed, and
// the chat stood half way). It changes the list under the chat and stands over both.
test.skipIf(!behaviour || engine !== 'chromium')('as the app on a phone, a notification in mid swipe back leaves nothing behind, whether he goes back or gives it up', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-history .message').last().waitFor()
    const told = async (n: number, wait = true) => {
      await f.demo.website.send(`<@${f.owner}> The gate is shut, ${n}.`); await f.hub.events.flush()
      if (wait) await p.locator('.notice', { hasText: `shut, ${n}.` }).waitFor()
    }
    // It goes by itself; the same count of digits is on the marks before and after.
    const gone = async () => { await p.locator('.notice').waitFor({ state: 'detached', timeout: 20_000 }); await rest(p) }
    const chatLeft = () => p.locator('.app > .chat').first().evaluate((el) => Math.round(el.getBoundingClientRect().left))
    await told(1); await gone()
    await list(p); await chat(p)
    const inChat = await standing(p)
    await list(p)
    const inList = await standing(p)
    await chat(p)
    for (const [n, end] of [[2, 'given up'], [3, 'gone back']] as const) {
      const hand = await finger(p, { x: 6 })
      await hand.down(400)
      for (const x of [20, 50, 90, 130, 170]) await hand.move(400, x)
      await expect.poll(chatLeft).toBeGreaterThan(100)
      const held = await chatLeft()
      await told(n)
      await p.waitForTimeout(300)
      expect(Math.abs(await chatLeft() - held), `${end}: the chat stays under the finger`).toBeLessThanOrEqual(1)
      const way = end === 'given up' ? [140, 90, 40] : [220, 280, 340]
      for (const x of way) await hand.move(400, x)
      if (end === 'given up') hand.rest(200)
      await hand.up()
      await gone()
      expect.soft(changed(end === 'given up' ? inChat : inList, await standing(p)), end).toEqual([])
    }
  } finally { await p.context().close() }
}, 120_000)
