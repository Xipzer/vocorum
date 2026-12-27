// What a surface shows while it is read: nothing for a moment,
// then the outline of what comes, in its place; never "nothing here" before that is known. Opened again it shows
// what it held last at once. What could not be read says so, with Retry.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page, Route } from 'playwright-core'
import { AttachmentBuilder } from 'discord.js'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

/** Reads of these addresses wait until `free`, or fail with `status`. */
async function held(p: Page, url: RegExp) {
  let hold = true
  const waiting: Route[] = []
  await p.route(url, (r) => (hold && r.request().method() === 'GET' ? void waiting.push(r) : r.fallback()))
  return {
    asked: () => expect.poll(() => waiting.length).toBeGreaterThan(0),
    hold: () => { hold = true },
    free: async () => { hold = false; for (const r of waiting.splice(0)) await r.fallback().catch(() => {}) },
    fail: async () => { hold = false; for (const r of waiting.splice(0)) await r.fulfill({ status: 500, json: { message: 'no' } }).catch(() => {}) },
  }
}
const outline = (p: Page, label: string) => p.getByRole('status', { name: label, exact: true })
const open = async (name: string, phone = false) => {
  const thread = await f.demo.kimaki.threads.create({ name })
  const post = await thread.send({ content: 'The tide table for the week: https://example.com/tides', files: [new AttachmentBuilder(Buffer.from('# Tides'), { name: 'tides.md' })] })
  await post.pin()
  const p = await f.page(phone ? 'phone' : 'desktop')
  return { thread, p }
}

test.skipIf(!behaviour)('computer: pins wait as an outline, and are there at once the second time', async () => {
  const { thread, p } = await open('Harbour lights')
  try {
    const read = await held(p, new RegExp(`/channels/${thread.id}/pins`))
    await f.go(p, `#/c/${thread.id}`)
    const button = p.locator('.chat-header').getByRole('button', { name: 'Pinned Messages' })
    const moment = p.evaluate(() => new Promise<{ hiddenFor: number; high: number }>((done) => {
      let from: Animation | undefined, high = 0
      // By the clock of its own motion: a busy computer hears late that it stands there.
      const look = () => {
        const el = document.querySelector('.pins-panel .outlines')
        if (el && !from) { from = el.getAnimations().find((a) => (a as CSSAnimation).animationName === 'loading-wait'); high = el.getBoundingClientRect().height }
        return el
      }
      new MutationObserver(look).observe(document.body, { childList: true, subtree: true })
      const frame = () => {
        const el = look()
        if (el && getComputedStyle(el).visibility === 'visible') return done({ hiddenFor: from ? Number(document.timeline.currentTime) - Number(from.startTime) : 0, high })
        requestAnimationFrame(frame)
      }
      frame()
    }))
    await button.click()
    await read.asked()
    const wait = outline(p, 'Loading pinned messages')
    await wait.waitFor()
    // Its first moment is kept empty, with its room.
    const first = await moment
    expect(first.hiddenFor).toBeGreaterThan(150)
    expect(first.high).toBeGreaterThan(60)
    expect(await p.getByText('No pinned messages').count()).toBe(0)
    await read.free()
    await p.locator('.pins-panel .pin:not(.outlines *)').waitFor()
    expect(await wait.count()).toBe(0)
    read.hold()
    await p.keyboard.press('Escape')
    await p.locator('.pins-panel').waitFor({ state: 'detached' })
    await button.click()
    await p.locator('.pins-panel .pin:not(.outlines *)').waitFor()
    expect(await wait.count()).toBe(0)
    await read.free()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: a pin deleted meanwhile is not shown again', async () => {
  const { thread, p } = await open('Harbour bells')
  try {
    const read = await held(p, new RegExp(`/channels/${thread.id}/pins`))
    await read.free()
    await f.go(p, `#/c/${thread.id}`)
    const button = p.locator('.chat-header').getByRole('button', { name: 'Pinned Messages' })
    await button.click()
    await p.locator('.pins-panel .pin:not(.outlines *)').waitFor()
    await p.keyboard.press('Escape')
    await p.locator('.pins-panel').waitFor({ state: 'detached' })
    for (const m of (await thread.messages.fetch()).values()) if (m.pinned) await m.delete()
    await p.locator('.chat .message', { hasText: 'The tide table' }).waitFor({ state: 'detached' })
    read.hold()
    await button.click()
    await p.locator('.pins-panel').waitFor()
    expect(await p.locator('.pins-panel .pin:not(.outlines *)').count()).toBe(0)
    await read.free()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: the Workspace does not say it is empty before it knows; a failed read has Retry', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Quiet dock' })
  await thread.send('Nothing to look at.')
  const p = await f.page('desktop')
  try {
    const read = await held(p, new RegExp(`/threads/${thread.id}/workspace$`))
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.chat-header [aria-label^="Workspace"]:visible').click()
    const pop = p.locator('.workspace-pop')
    await outline(p, 'Loading the Workspace').waitFor()
    expect(await pop.locator('.wsp-empty').count()).toBe(0)
    await read.fail()
    await pop.locator('.not-loaded').waitFor()
    await pop.getByRole('button', { name: 'Retry' }).click()
    await pop.locator('.wsp-empty').waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: a thread in the Threads window keeps the room of its first message', async () => {
  const { thread, p } = await open('Lamp oil')
  await f.demo.kimaki.send('Later talk.')
  try {
    const read = await held(p, new RegExp(`/channels/${f.demo.kimaki.id}/messages\\?limit=1&`))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header').getByRole('button', { name: 'Threads', exact: true }).click()
    const card = p.locator(`[data-thread="${thread.id}"]`)
    await card.waitFor()
    const high = () => card.evaluate((el) => el.getBoundingClientRect().height)
    // Its words may already be here with the chat; then nothing waits.
    if (await card.locator('.outlines').count()) {
      const before = await high()
      await read.free()
      await card.locator('.outlines').waitFor({ state: 'detached' })
      if (await card.locator('.ov-line').count()) expect(Math.abs((await high()) - before)).toBeLessThanOrEqual(20)
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: a chat page\u2019s Members and Links wait as outlines, and say when they could not be read', async () => {
  const { thread, p } = await open('Mooring ropes', true)
  try {
    const roster = await held(p, new RegExp(`/channels/${thread.id}/thread-members$`))
    const search = await held(p, /\/client\/search\?/)
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.chat-header .chat-title').tap()
    await p.locator('.channel-panel').getByRole('tab', { name: 'Members' }).tap()
    const wait = outline(p, 'Loading members')
    await wait.waitFor()
    // As high as the rows that come.
    const row = await wait.locator('.member').first().evaluate((el) => el.getBoundingClientRect().height)
    const cardTop = () => p.locator('.channel-panel .member-card').first().evaluate((el) => Math.round(el.getBoundingClientRect().top))
    const top = await cardTop()
    expect(await p.locator('.channel-panel .panel-section .to-come').first().evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(40)
    expect(await p.getByText('Thread members').count()).toBe(0)
    await roster.fail()
    await p.getByText("Couldn't load the members.").waitFor()
    await p.getByRole('button', { name: 'Retry' }).tap()
    const member = p.locator('.member-card > button.member').first()
    await member.waitFor()
    expect(await member.evaluate((el) => el.getBoundingClientRect().height)).toBe(row)
    expect(Math.abs((await cardTop()) - top)).toBeLessThanOrEqual(1)
    const tab = (name: string) => p.locator('.channel-panel').getByRole('tab', { name }).or(p.locator('.channel-panel').getByRole('button', { name, exact: true })).first()
    await tab('Links').tap()
    await outline(p, 'Loading links').waitFor()
    await search.free()
    await p.locator('.find-row:not(.outlines *)').waitFor()
    search.hold()
    await tab('Members').tap()
    await member.waitFor()
    expect(await wait.count()).toBe(0)
    await tab('Links').tap()
    await p.locator('.find-row:not(.outlines *)').waitFor()
    expect(await outline(p, 'Loading links').count()).toBe(0)
    await search.free()
  } finally { await p.context().close() }
}, 60_000)

for (const [name, size] of [['phone', 'phone'], ['iPad upright', { width: 820, height: 1180 }]] as const) test.skipIf(!behaviour)(`${name}: the Inbox waits as the notifications that come: their heading, their faces, down the page`, async () => {
  const thread = await f.demo.website.threads.create({ name: `Lock gates ${name}` })
  await thread.send(`<@${f.owner}> The gates are open`)
  const p = await f.page(size, {}, { touch: true, ios: true })
  try {
    const inbox = await held(p, /\/client\/inbox$/)
    await f.go(p, `#/c/${thread.id}`)
    if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.inbox-button:visible').first().tap()
    const body = p.locator('.panel-body.notifications'), wait = outline(p, 'Loading inbox')
    await wait.waitFor()
    const at = (css: string) => body.locator(css).first().evaluate((el) => { const r = el.getBoundingClientRect(), b = el.closest('.panel-body')!.getBoundingClientRect(); return { x: Math.round(r.left - b.left), y: Math.round(r.top - b.top), w: Math.round(r.width) } })
    const face = await at('.outlines .notif-avatar')
    expect((await at('.outlines .notif-section .to-come')).w, 'its heading is a bar that is seen').toBeGreaterThan(60)
    const [high, room] = await body.evaluate((el) => [el.querySelector('.outlines[data-of=notice]')!.getBoundingClientRect().height, el.clientHeight])
    expect(high! / room!).toBeGreaterThan(0.6)
    await inbox.free()
    await body.locator('.notif-avatar:not(.outlines *)').first().waitFor()
    const real = await at('.notif-avatar:not(.outlines *)')
    expect({ x: real.x, w: real.w }).toEqual({ x: face.x, w: face.w })
    expect(Math.abs(real.y - face.y)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)
