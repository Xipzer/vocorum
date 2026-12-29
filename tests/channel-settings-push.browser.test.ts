// A chat's settings on a phone, opened from its page, are the next page of that sheet, as Discord's Thread
// Settings: pushed in from the right over the page, which gives way to
// the left, and off again the same way, by Back or a finger from the edge. They used to be there in one frame
// over an empty sheet and gone in one frame. Opened from anywhere else they come up from the foot and go down.
import type { Page } from 'playwright-core'
import { ChannelType } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { stroke } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const layer = '.settings-layer.phone', list = `${layer} .settings-push.list`, chat = '.sheet.panel-sheet'
const quiet = (p: Page) => p.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || !Number.isFinite(a.effect!.getComputedTiming().endTime as number)))
const names = (p: Page) => p.evaluate(() => document.getAnimations().map((a) => (a as CSSAnimation).animationName).filter(Boolean))
// Every move held where it is `ms` in.
const at = (p: Page, ms: number) => p.evaluate((ms) => { for (const a of document.getAnimations()) { a.pause(); a.currentTime = Math.min(ms, Number(a.effect!.getComputedTiming().endTime) - 0.1) } }, ms)
const place = (p: Page, sel: string) => p.locator(sel).evaluate((el) => {
  const b = el.getBoundingClientRect(), s = getComputedStyle(el)
  return { left: Math.round(b.left), top: Math.round(b.top), seen: s.visibility === 'visible', lit: Number(/brightness\(([\d.]+)\)/.exec(s.filter)?.[1] ?? 1) }
})
const go = (p: Page) => p.evaluate(() => { for (const a of document.getAnimations()) a.play() })

const page = async (motion: 'no-preference' | 'reduce' = 'no-preference') => {
  const p = await f.page('phone', { theme: 'dark' }, { ios: true })
  await p.emulateMedia({ reducedMotion: motion })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.chat-header .chat-title').tap()
  await p.locator('.channel-panel').waitFor()
  await quiet(p)
  return p
}
// The gear, pressed without the finger's own wait, so the first frames can be read.
const press = (p: Page, sel: string) => p.evaluate(async (sel) => {
  const el = document.querySelector<HTMLElement>(sel)!
  el.focus()
  el.click()
  await new Promise(requestAnimationFrame)
  for (const a of document.getAnimations()) a.pause()
}, sel)
const gear = '.channel-panel button[aria-label="Edit Thread"], .panel-sheet button[aria-label="Edit Thread"]'

test.skipIf(!ready)('a thread\'s settings are pushed in over its page and go off again the same way', async () => {
  const p = await page()
  try {
    const rest = await place(p, chat)
    await press(p, gear)
    await p.locator(list).waitFor({ state: 'attached' })
    // Its first frame: the page is all still there, the settings wholly off the right edge.
    await at(p, 0)
    expect(await place(p, chat)).toEqual({ ...rest, seen: true, lit: 1 })
    expect((await place(p, list)).left).toBe(390)
    expect(await p.locator(layer).evaluate((el) => getComputedStyle(el).backgroundColor), 'no empty sheet over the page').toBe('rgba(0, 0, 0, 0)')
    // Under way: the page gives way to the left, no further than a third, and neither moves down or back.
    await at(p, 100)
    const [under, over] = [await place(p, chat), await place(p, list)]
    expect(over.left).toBeGreaterThan(20)
    expect(over.left).toBeLessThan(300)
    expect(under.left).toBeLessThan(0)
    expect(under.left).toBeGreaterThan(-118)
    expect(under).toMatchObject({ top: rest.top, seen: true })
    await go(p)
    await quiet(p)
    expect(await place(p, list)).toMatchObject({ left: 0, top: rest.top, seen: true })
    expect((await place(p, chat)).seen, 'the page beneath is not drawn').toBe(false)

    await press(p, `${layer} .settings-phone-head button`)
    await p.locator(`${layer}[data-leaving]`).waitFor({ state: 'attached' })
    expect(await names(p)).not.toContain('sheet-in')
    await at(p, 0)
    expect(await place(p, list)).toMatchObject({ left: 0 })
    expect(await place(p, chat)).toMatchObject({ left: -117, top: rest.top, seen: true, lit: 0.9 })
    await at(p, 100)
    expect((await place(p, list)).left).toBeGreaterThan(60)
    expect(await p.evaluate(([a, b]) => Number(getComputedStyle(document.querySelector(a!)!).zIndex) - Number(getComputedStyle(document.querySelector(b!)!.closest('.sheet-layer')!).zIndex), [layer, chat]), 'the settings go off over the page').toBeGreaterThan(0)
    await go(p)
    await p.locator(layer).waitFor({ state: 'detached' })
    await quiet(p)
    expect(await place(p, chat)).toEqual(rest)
    expect(await p.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Edit Thread')
    // And once more: the second time is as the first.
    await press(p, gear)
    await at(p, 0)
    expect((await place(p, list)).left).toBe(390)
    expect(await names(p)).not.toContain('sheet-in')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a finger from the left edge takes them off, and short of a third they spring back', async () => {
  const p = await page()
  try {
    const rest = await place(p, chat)
    await p.locator(gear).first().tap()
    await p.locator(list).waitFor()
    await quiet(p)
    await stroke(p, { x: 6, y: 400 }, 'right', [[20, 60], [50, 160], [80, 260], [90, 360], [90, 560]])
    await quiet(p)
    expect(await place(p, list)).toMatchObject({ left: 0 })
    expect((await place(p, chat)).seen).toBe(false)
    await stroke(p, { x: 6, y: 400 }, 'right', [[20, 60], [80, 160], [160, 260], [220, 360], [230, 560]])
    await p.locator(layer).waitFor({ state: 'detached' })
    expect(await names(p)).not.toContain('settings-list-back')
    await quiet(p)
    expect(await place(p, chat)).toEqual(rest)
    expect(await p.locator(chat).evaluate((el) => [(el as HTMLElement).style.transform, (el as HTMLElement).style.visibility, (el as HTMLElement).style.filter])).toEqual(['', '', ''])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a pull down takes the settings and the page they came from away together', async () => {
  const p = await page()
  try {
    await p.locator(gear).first().tap()
    await p.locator(list).waitFor()
    await quiet(p)
    const seen = p.evaluate(async () => {
      let shown = false
      const sheet = document.querySelector('.sheet.panel-sheet')!
      while (document.querySelector('.settings-layer')) { shown ||= sheet.isConnected && getComputedStyle(sheet).visibility === 'visible'; await new Promise(requestAnimationFrame) }
      return shown
    })
    await stroke(p, { x: 200, y: 60 }, 'down', [[30, 30], [120, 80], [240, 140], [320, 200], [330, 320]])
    expect(await seen, 'the page beneath does not show as they go').toBe(false)
    await p.locator('.channel-panel').waitFor({ state: 'detached' })
    await p.locator('.app > .chat .composer').waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('opened from the chat itself they come up from the foot and go back down, the dark behind them with them', async () => {
  const guild = f.demo.kimaki.guild
  const empty = await guild.channels.create({ name: 'fresh-room', type: ChannelType.GuildText })
  const p = await f.page('phone', { theme: 'dark' }, { ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  try {
    await f.go(p, `#/c/${empty.id}`)
    await p.getByRole('button', { name: /Edit channel/i }).first().tap()
    await p.locator(list).waitFor({ state: 'attached' })
    expect(await names(p)).toEqual(expect.arrayContaining(['settings-rise']))
    expect(await names(p)).not.toContain('settings-push')
    await quiet(p)
    // It lies over all of the window: a top that no theme set left it without a size.
    expect(await p.locator('.settings-dim').evaluate((el) => [el.clientWidth - innerWidth, el.clientHeight - innerHeight])).toEqual([0, 0])
    await p.evaluate(async () => {
      history.back()
      while (!document.querySelector('.settings-layer[data-leaving]')) await new Promise(requestAnimationFrame)
      for (const a of document.getAnimations()) a.pause()
    })
    await at(p, 100)
    expect((await place(p, layer)).top).toBeGreaterThan(200)
    expect(await p.locator('.settings-dim').evaluate((el) => Number(getComputedStyle(el).opacity))).toBeLessThan(0.7)
    await go(p)
    await p.locator(layer).waitFor({ state: 'detached' })
    expect(await p.locator('.settings-dim').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('with motion reduced they change places at once', async () => {
  const p = await page('reduce')
  try {
    const rest = await place(p, chat)
    await p.locator(gear).first().tap()
    await p.locator(list).waitFor()
    await expect.poll(() => place(p, list)).toMatchObject({ left: 0, seen: true })
    await p.locator(`${layer} .settings-phone-head button`).first().tap()
    await p.locator(layer).waitFor({ state: 'detached' })
    await expect.poll(() => place(p, chat)).toEqual(rest)
  } finally { await p.context().close() }
}, 60_000)

// Two sheets, one head: the arrow stood 16pt further out on a channel's settings than on his own, and the title in the middle there.
test.skipIf(!ready)('the arrow and the title of a page of a channel\'s settings stand where those of his own settings do', async () => {
  const sign = async (p: Page) => {
    await p.locator(`${layer} .settings-phone-row`).first().tap()
    await p.locator(`${layer} .settings-push.page .settings-phone-head svg`).waitFor()
    await quiet(p)
    return p.locator(`${layer} .settings-push.page .settings-phone-head`).evaluate((head) => {
      const words = document.createRange()
      words.selectNodeContents(head.querySelector('h1')!)
      return { arrow: head.querySelector('svg')!.getBoundingClientRect().left, title: words.getBoundingClientRect().left }
    })
  }
  const p = await page(), own = await f.page('phone', { theme: 'dark' }, { ios: true })
  try {
    await press(p, gear)
    await go(p)
    await quiet(p)
    const channel = await sign(p)
    await f.go(own, `#/c/${f.demo.kimaki.id}`)
    await own.getByRole('button', { name: 'Channels' }).first().tap()
    await own.locator('.user-panel-me').tap()
    await own.locator('.profile-dock button').tap()
    await own.locator('.menu-drawer .settings-phone-list').waitFor()
    await quiet(own)
    expect(await sign(own)).toEqual(channel)
  } finally { await p.context().close(); await own.context().close() }
}, 60_000)
