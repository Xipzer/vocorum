// What calls him leads to what it says, and is over everywhere once he has seen it: the red numbers of this device and of
// another, the card at the top, the bell. What he has not come to stays.
import type { Page } from 'playwright-core'
import type { TextChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { TAPS_APART } from './helpers.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold, n = 0
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

const phone = async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  if (engine === 'webkit') await pairedEvents(f, p)
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.chat-history .message').first().waitFor()
  return p
}
const computer = async () => {
  const p = await f.page('desktop')
  if (engine === 'webkit') await pairedEvents(f, p)
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.chat-history .message').first().waitFor()
  return p
}
const room = async () => await f.demo.kimaki.guild.channels.create({ name: `calls-${++n}` }) as TextChannel
const many = async (c: { send(s: string): Promise<unknown> }, words: string, count: number) => { for (let i = 0; i < count; i++) await c.send(`${words} ${i}`) }
const alert = (p: Page, channel: string, message: string | null) => p.evaluate(([channel_id, message_id]) =>
  navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'notification-click', channel_id, message_id } })), [channel, message])
const row = (p: Page, id: string) => p.locator(`.sidebar [data-nav="${id}"]`)
const count = async (p: Page, id: string) => {
  const badge = row(p, id).locator('.badge')
  return (await badge.count()) ? Number(await badge.first().textContent()) : 0
}
const unread = (p: Page, id: string) => row(p, id).evaluate((e) => e.classList.contains('unread'))
const settled = (p: Page) => p.waitForFunction(() => !document.querySelector('.chat-ghost') && document.getAnimations().every((x) => x.playState !== 'running' || x.effect?.getTiming().iterations === Infinity))
const away = async (p: Page) => { await alert(p, f.demo.website.id, null); await p.waitForFunction((id) => location.hash.includes(id), f.demo.website.id) }

test.skipIf(!behaviour)('a mention he was brought to is over on both devices, what came after it stays new', async () => {
  const p = await phone(), m = await computer(), c = await room()
  try {
    const call = await c.send(`<@${f.owner}> look at the gate`)
    await many(c, 'Later', 45)
    for (const x of [p, m]) await expect.poll(() => count(x, c.id)).toBe(1)
    await alert(p, c.id, call.id)
    await p.locator(`#m-${call.id}`).waitFor()
    await settled(p)
    const at = (await p.locator(`#m-${call.id}`).boundingBox())!.y
    await expect.poll(() => count(m, c.id)).toBe(0)
    await p.waitForTimeout(400)
    // Never read before: no line comes up under it and moves it.
    expect((await p.locator(`#m-${call.id}`).boundingBox())!.y).toBeCloseTo(at, 0)
    expect(await unread(m, c.id)).toBe(true)
    await away(p)
    expect([await count(p, c.id), await unread(p, c.id)]).toEqual([0, true])
  } finally { await p.context().close(); await m.context().close() }
}, 60_000)

test.skipIf(!behaviour)('of two mentions far apart the one he has not come to still counts, whichever he opens first', async () => {
  const p = await phone(), m = await computer(), c = await room()
  try {
    const first = await c.send(`<@${f.owner}> the first`)
    await many(c, 'Between', 55)
    const second = await c.send(`<@${f.owner}> the second`)
    await many(c, 'After', 55)
    for (const x of [p, m]) await expect.poll(() => count(x, c.id)).toBe(2)
    // The later one first: the other stands unread before it.
    await alert(p, c.id, second.id)
    await p.locator(`#m-${second.id}`).waitFor()
    await settled(p)
    await p.waitForTimeout(700)
    await away(p)
    expect([await count(p, c.id), await count(m, c.id)]).toEqual([2, 2])
    await alert(p, c.id, first.id)
    await p.locator(`#m-${first.id}`).waitFor()
    await expect.poll(() => count(m, c.id)).toBe(1)
    await away(p)
    for (const x of [p, m]) await expect.poll(() => count(x, c.id)).toBe(1)
  } finally { await p.context().close(); await m.context().close() }
}, 90_000)

test.skipIf(!behaviour)('the card at the top goes as its message is read on another device', async () => {
  const p = await phone(), m = await computer(), c = await room()
  try {
    const call = await c.send(`<@${f.owner}> are you there`)
    const card = m.locator('.notice', { hasText: 'are you there' })
    await card.waitFor()
    const at = Date.now()
    await alert(p, c.id, call.id)
    await card.waitFor({ state: 'detached' })
    expect(Date.now() - at, 'it stands 5 s by itself').toBeLessThan(3000)
  } finally { await p.context().close(); await m.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a chat whose only message was deleted is read once he has been in it', async () => {
  const p = await phone(), c = await room()
  try {
    await (await c.send('Gone in a moment')).delete()
    await row(p, c.id).waitFor({ state: 'attached' })
    await expect.poll(() => unread(p, c.id)).toBe(true)
    await alert(p, c.id, null)
    await p.waitForFunction((id) => location.hash.includes(id), c.id)
    await settled(p)
    await p.waitForTimeout(500)
    await away(p)
    await expect.poll(() => unread(p, c.id)).toBe(false)
  } finally { await p.context().close() }
}, 60_000)

const agents = async (p: Page) => {
  await p.locator('.chat-header .menu').first().tap()
  await settled(p)
  await p.waitForTimeout(TAPS_APART)
  await p.locator('.user-panel').getByRole('button', { name: /^Agents/ }).tap()
  await p.locator('.db-tabs, [role=tablist]').first().waitFor()
  await settled(p)
}

test.skipIf(!behaviour)('a card under Needs you leads to the question, and Back to Agents', async () => {
  const p = await phone()
  try {
    const t = await f.demo.kimaki.threads.create({ name: 'Long errand' })
    await t.send('Working on it')
    const ask = await t.send({ content: '**Question:** Shall I go on?', components: [{ type: 1, components: [{ type: 2, style: 3, label: 'Go on', custom_id: 'go' }] }] } as never)
    await many(t, 'Another line', 40)
    await agents(p)
    const card = p.locator('.ov-main', { hasText: 'Long errand' })
    await card.last().tap()
    await p.waitForFunction((id) => location.hash.includes(id), t.id)
    await p.locator(`#m-${ask.id}`).waitFor()
    await settled(p)
    const at = await p.locator(`#m-${ask.id}`).boundingBox()
    expect(at!.y).toBeGreaterThan(0)
    expect(at!.y + at!.height).toBeLessThan(844)
    await p.locator('.chat-header .menu').first().tap()
    await card.last().waitFor()
    await settled(p)
    expect(await p.locator('.sheet, .side-panel').getByText('Long errand').count()).toBeGreaterThan(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a run that failed leaves the bell once he has read it, and stays under Failed', async () => {
  const p = await phone(), m = await computer()
  try {
    const bell = (x: Page) => x.locator('.user-panel .inbox-button').first().getAttribute('aria-label')
    const t = await f.demo.kimaki.threads.create({ name: 'Broken errand' })
    await t.send('Working')
    const before = await bell(m)
    const end = await t.send('**Error** the model stopped answering')
    await expect.poll(() => bell(m)).not.toBe(before)
    await alert(p, t.id, end.id)
    await p.locator(`#m-${end.id}`).waitFor()
    for (const x of [p, m]) await expect.poll(() => bell(x)).toBe(before)
    await m.locator('.user-panel').getByRole('button', { name: /^Agents/ }).click()
    await m.getByRole('tab', { name: /^Failed/ }).click()
    await m.locator('.ov-main', { hasText: 'Broken errand' }).first().waitFor()
  } finally { await p.context().close(); await m.context().close() }
}, 60_000)

test.skipIf(!behaviour)('Back from a form leads to the list it was opened from, by history and by the arrow', async () => {
  const p = await phone()
  try {
    const t = await f.demo.kimaki.threads.create({ name: 'Fence and gate' })
    await t.send('Two forms')
    for (const id of ['gate', 'post']) {
      const r = await fetch(`${f.hub.localUrl}/hub/workspace/${t.id}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json', 'x-ws-kind': 'briefing', 'x-ws-title': `The ${id}`, 'x-ws-filename': `${id}.json` },
        body: JSON.stringify({ title: `The ${id}`, sections: [{ title: 'Needs you', items: [{ id: 'one', title: 'Oak or pine?', choices: [{ label: 'Oak' }, { label: 'Pine' }] }] }] }) })
      expect(r.ok).toBe(true)
    }
    await agents(p)
    const pressed = p.locator('.dashboard-panel button', { hasText: 'The gate' }).last(), form = p.locator('.workspace-pop')
    await pressed.tap()
    await form.waitFor()
    await settled(p)
    await p.goBack()
    await pressed.waitFor()
    expect(await form.count()).toBe(0)
    await settled(p)
    await p.waitForTimeout(TAPS_APART)
    await pressed.tap()
    await form.waitFor()
    await settled(p)
    await p.waitForTimeout(TAPS_APART)
    await p.locator('.chat-header .menu').first().tap()
    await pressed.waitFor()
    await settled(p)
    // One form over the other in the same thread, from the Inbox: Back is the first again, alone and straight.
    await p.waitForTimeout(TAPS_APART)
    await p.keyboard.press('Escape')
    await pressed.waitFor({ state: 'detached' })
    await settled(p)
    await p.locator('.user-panel .inbox-button').tap()
    await settled(p)
    await p.waitForTimeout(TAPS_APART)
    await p.getByText('The post').last().tap()
    await expect.poll(() => p.evaluate(() => location.hash)).toContain('w=post')
    await settled(p)
    await p.goBack()
    await expect.poll(() => p.evaluate(() => location.hash)).toContain('w=gate')
    await p.waitForTimeout(600)
    expect(await p.locator('.app > .chat').evaluate((e) => Math.round(e.getBoundingClientRect().left))).toBe(0)
    expect(await form.count()).toBe(1)
  } finally { await p.context().close() }
}, 90_000)
