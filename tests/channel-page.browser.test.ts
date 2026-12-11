// A channel's own page, as Discord's on a phone and an iPad: a tap on its name in the header opens
// it (Back; Search, Notifications, Edit and More; what the channel is; its topic; tabs). The tabs
// are the Members, Pins and Threads panels themselves, shown under the page's head. One page for
// both: full screen on a phone and on a touch tablet. A computer's header keeps its own buttons.

import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let thread = ''

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Live deal board' })
  await t.send('First note.')
  thread = t.id
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const box = (p: Page, selector: string) => p.locator(selector).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) } })

for (const [name, size] of [['a phone', { width: 440, height: 956 }], ['an iPad', { width: 1376, height: 1032 }]] as const) {
  test.skipIf(!behaviour)(`${name}: a tap on the channel's name opens its page, with Members, Pins and Threads as tabs`, async () => {
    const p = await f.page(size, {}, { touch: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .chat-title').tap()
    const page = p.locator('.app > .channel-panel')
    await page.waitFor()
    await p.waitForTimeout(600)
    // The whole screen, on both.
    expect(await box(p, '.app > .channel-panel')).toEqual({ left: 0, top: 0, width: size.width, height: size.height })
    // Its head: Back first, then Search, Notifications, Edit and More; no close at its end.
    expect(await page.locator('.panel-head button').evaluateAll((all) => all.filter((b) => (b as HTMLElement).offsetParent).map((b) => b.getAttribute('aria-label')))).toEqual(['Close panel', 'Search', 'Notifications', 'Edit channel', 'More options'])
    // What it is.
    expect(await page.locator('.channel-page-name').innerText()).toBe('kimaki')
    expect(await page.locator('.channel-page-kind').innerText()).toBe('Text Channel')
    expect(await page.locator('.channel-page-topic').innerText()).toContain('~/code/kimaki')
    // Its tabs, Members first: the member list itself, with Discord's "Online — N".
    expect(await page.getByRole('tab').allInnerTexts()).toEqual(['Members', 'Pins', 'Threads'])
    expect(await page.getByRole('tab', { name: 'Members' }).getAttribute('aria-selected')).toBe('true')
    await page.locator('.member').first().waitFor()
    expect(await page.locator('.panel-section').first().innerText()).toMatch(/^Online —\s+\d+$/)
    // The panels bring no second frame or head of their own.
    expect(await p.locator('.side-panel').count()).toBe(1)
    expect(await page.locator('.panel-head').count()).toBe(1)
    await page.getByRole('tab', { name: 'Pins' }).tap()
    await page.getByText('No pinned messages').waitFor()
    await page.getByRole('tab', { name: 'Threads' }).tap()
    await page.locator('.thread-group', { hasText: 'Live deal board' }).waitFor()
    // A thread chosen there opens, and the page goes with the chat it was about.
    await page.locator('.thread-group').getByText('Live deal board').tap()
    await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${thread}`)
    await expect.poll(() => p.locator('.channel-panel').count()).toBe(0)
    // A thread's page: "Thread in #channel", and no Threads tab.
    await p.locator('.chat-header .chat-title').waitFor()
    await p.waitForTimeout(800)
    await p.locator('.chat-header .chat-title').tap()
    await page.waitFor()
    expect(await page.locator('.channel-page-name').innerText()).toBe('Live deal board')
    expect(await page.locator('.channel-page-kind').innerText()).toBe('Thread in #kimaki')
    expect(await page.getByRole('tab').allInnerTexts()).toEqual(['Members', 'Pins'])
    // More: the page goes and the chat's options open (Workspace, Linked sessions and the rest).
    await page.getByRole('button', { name: 'More options' }).tap()
    const sheet = p.locator('.sheet-layer .sheet')
    await sheet.waitFor()
    expect(await p.locator('.channel-panel').count()).toBe(0)
    for (const item of ['Workspace', 'Linked sessions']) expect(await sheet.getByRole('menuitem', { name: item }).count(), item).toBe(1)
    await p.keyboard.press('Escape')
    // Back leaves the page for the chat.
    await expect.poll(() => p.locator('.sheet-layer').count()).toBe(0)
    await p.locator('.chat-header .chat-title').tap()
    await page.waitFor()
    await p.waitForTimeout(500)
    await page.getByRole('button', { name: 'Close panel' }).tap()
    await expect.poll(() => p.locator('.channel-panel').count()).toBe(0)
    await p.context().close()
  }, 90_000)
}

test.skipIf(!behaviour)('a computer: the name in the header opens no page, and the panels are as they were', async () => {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header .chat-title').click()
  await p.waitForTimeout(400)
  expect(await p.locator('.channel-panel').count()).toBe(0)
  await p.locator('.chat-header').getByRole('button', { name: 'Members' }).click()
  await p.locator('.side-panel.members-panel .member').first().waitFor()
  await p.context().close()
}, 60_000)
