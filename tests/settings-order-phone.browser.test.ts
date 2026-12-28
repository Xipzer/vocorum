// Where a row has no room for arrows (Settings on a phone) channels, categories and roles are put in order by holding one and
// moving on, by its menu, or with Control+Shift and an arrow (row-order.ts), against the real test hub.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { touchLine } from './touch-kit.ts'

let f: Fold
const PARTS = [['Harbour', ['tides', 'moorings', 'boats']], ['Quiet rooms', []]] as const
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const guildId = f.demo.website.guildId
  for (const [i, [name, inside]] of PARTS.entries()) {
    const category = await f.hub.twin.simulateChannelCreate({ guildId, name, type: 4, position: 10 + i })
    for (const [n, one] of inside.entries()) await f.hub.twin.simulateChannelCreate({ guildId, name: one, type: 0, position: n, parentId: category.id })
  }
}, 120_000)
afterAll(async () => { await f?.stop() })

type Row = { id: string; name: string; type?: number; position: number; parent_id?: string | null }
const state = (p: Page) => p.evaluate(() => fetch('/client/state').then((r) => r.json())) as Promise<{ guild: { id: string }; channels: Row[]; roles: Record<string, Row[]> }>
/** What the hub has: each made category with its channels, in their order. */
const kept = async (p: Page) => {
  const { channels } = await state(p), up = (a: Row, b: Row) => a.position - b.position
  return channels.filter((c) => c.type === 4 && PARTS.some(([name]) => name === c.name)).sort(up).map((k) => `${k.name}: ${channels.filter((c) => c.parent_id === k.id).sort(up).map((c) => c.name).join(' ')}`).join(', ')
}
const shown = (p: Page) => p.locator('.settings-channel-group').evaluateAll((all) => all.filter((g) => ['Harbour', 'Quiet rooms'].includes(g.getAttribute('aria-label')!))
  .map((g) => `${g.getAttribute('aria-label')}: ${[...g.querySelectorAll('.settings-name')].map((n) => n.textContent).join(' ')}`).join(', '))

async function open(section: 'Channels' | 'Roles', motion?: true) {
  const p = await f.page('phone', {}, { motion })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.side-title').first().tap()
  await p.locator('.sheet-item', { hasText: 'Server Settings' }).tap()
  await p.locator('.settings-phone-row', { hasText: new RegExp(`^${section}$`) }).first().tap()
  await p.locator('.settings-channel-group').first().waitFor()
  await p.waitForFunction(() => document.querySelector('.settings-layer')!.getAnimations({ subtree: true }).every((a) => a.playState === 'finished'))
  const line = await touchLine(p)
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) => line.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
  const row = (name: string) => p.locator('.settings-channel-group [data-row]', { hasText: name }).first(), menu = p.locator('.sheet-layer .sheet')
  const middle = async (on: Locator) => { const b = (await on.boundingBox())!; return { x: b.x + b.width / 3, y: b.y + b.height / 2 } }
  const rest = () => p.waitForFunction(() => !document.querySelector('.row-ghost, [data-lifted]') && document.querySelector('.settings-layer')!.getAnimations({ subtree: true }).every((a) => a.playState === 'finished'))
  /** Held until its menu is there, then to `dy` from the middle of another, and let go. */
  const drag = async (name: string, over: string, dy: number, onWay?: () => Promise<unknown>) => {
    await row(name).evaluate((el) => (el as unknown as { scrollIntoView(o: object): void }).scrollIntoView({ block: 'center' }))
    const from = await middle(row(name))
    await touch('touchStart', from.x, from.y)
    await menu.waitFor()
    const to = await middle(row(over))
    for (let i = 1; i <= 8; i++) await touch('touchMove', from.x, from.y + ((to.y + dy - from.y) * i) / 8)
    await p.locator('.row-line:not([hidden])').waitFor()
    expect(await p.locator('.row-ghost').count()).toBe(1)
    await expect.poll(() => menu.count()).toBe(0)
    await onWay?.()
    await touch('touchEnd')
    await rest()
  }
  return { p, touch, row, menu, middle, rest, drag }
}

test.skipIf(!behaviour)('a channel held shows its menu, and moved on from there it goes beside another, or into another category', async () => {
  const { p, touch, row, menu, middle, drag, rest } = await open('Channels')
  try {
    // One thing at the right of each row, and nothing to be seen of an order but the line that says how.
    expect(await p.locator('.settings-channel-group .icon-button').count()).toBe(0)
    await p.getByText('Hold a channel to move it.').waitFor()
    await row('tides').evaluate((el) => (el as unknown as { scrollIntoView(o: object): void }).scrollIntoView({ block: 'center' }))
    const at = await middle(row('tides'))
    await touch('touchStart', at.x, at.y)
    await menu.waitFor()
    await touch('touchEnd')
    expect((await menu.locator('.sheet-item').allInnerTexts()).map((t) => t.trim())).toEqual(['Edit Channel', 'Move Down'])
    expect(await p.locator('.row-ghost').count()).toBe(0)
    await menu.getByText('Move Down').tap()
    await expect.poll(() => shown(p)).toBe('Harbour: moorings tides boats, Quiet rooms: ')
    await expect.poll(() => kept(p)).toBe('Harbour: moorings tides boats, Quiet rooms: ')
    await expect.poll(() => menu.count()).toBe(0)
    await rest()

    await drag('moorings', 'boats', 12, async () => expect(await shown(p)).toBe('Harbour: moorings tides boats, Quiet rooms: '))
    expect(await shown(p)).toBe('Harbour: tides boats moorings, Quiet rooms: ')
    await expect.poll(() => kept(p)).toBe('Harbour: tides boats moorings, Quiet rooms: ')

    await drag('boats', 'Quiet rooms', 0)
    expect(await shown(p)).toBe('Harbour: tides moorings, Quiet rooms: boats')
    await expect.poll(() => kept(p)).toBe('Harbour: tides moorings, Quiet rooms: boats')

    // A category goes with all that is in it.
    await drag('Quiet rooms', 'Harbour', -6)
    expect(await shown(p)).toBe('Quiet rooms: boats, Harbour: tides moorings')
    await expect.poll(() => kept(p)).toBe('Quiet rooms: boats, Harbour: tides moorings')

    // Broken off, nothing has moved; and a finger that moves at once takes nothing along.
    await drag('tides', 'moorings', 12, () => p.keyboard.press('Escape'))
    expect(await shown(p)).toBe('Quiet rooms: boats, Harbour: tides moorings')
    const start = await middle(row('tides'))
    await touch('touchStart', start.x, start.y)
    for (let i = 1; i <= 4; i++) await touch('touchMove', start.x, start.y - i * 20)
    expect(await p.locator('.row-ghost').count()).toBe(0)
    await touch('touchEnd')
    await p.waitForTimeout(300)
    expect(await kept(p)).toBe('Quiet rooms: boats, Harbour: tides moorings')
    expect(await p.locator('[data-held]').count()).toBe(0)

    // The keyboard's way, and the row keeps the focus.
    await row('tides').focus()
    await p.keyboard.press('Control+Shift+ArrowDown')
    await expect.poll(() => shown(p)).toBe('Quiet rooms: boats, Harbour: moorings tides')
    expect(await row('tides').evaluate((el) => el === document.activeElement)).toBe(true)
    // A press opens its settings, and so does its menu: the next pages of the same stack, so Back leads to this list again.
    const over = p.locator('.settings-behind > .behind'), overview = async () => {
      await over.getByRole('button', { name: 'Overview' }).tap()
      await expect.poll(() => p.getByRole('textbox', { name: 'Channel Name' }).inputValue()).toBe('moorings')
      for (const left of [1, 0]) { await p.goBack(); await expect.poll(() => over.count()).toBe(left) }
      expect(await shown(p)).toBe('Quiet rooms: boats, Harbour: moorings tides')
      await rest()
    }
    await rest()
    await row('moorings').tap()
    await overview()
    const held = await middle(row('moorings'))
    await touch('touchStart', held.x, held.y)
    await menu.waitFor()
    await touch('touchEnd')
    await menu.getByText('Edit Channel').tap()
    await overview()
    // One that somebody deletes meanwhile takes its pages along.
    await row('moorings').tap()
    await over.getByRole('button', { name: 'Overview' }).tap()
    await expect.poll(() => over.count()).toBe(2)
    await f.hub.twin.simulateChannelDelete({ channelId: (await state(p)).channels.find((c) => c.name === 'moorings')!.id })
    await expect.poll(() => over.count()).toBe(0)
    await expect.poll(() => shown(p)).toBe('Quiet rooms: boats, Harbour: tides')
    await rest()
    // Left while one is on its way, nothing of that stays.
    await drag('tides', 'boats', -12, () => p.goBack())
    expect(await p.locator('.settings-channel-group').count()).toBe(0)
    expect(await kept(p)).toBe('Quiet rooms: boats, Harbour: tides')
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('let go, a row comes down where it then stands, also where what he sees was held as it left its place', async () => {
  const guildId = f.demo.website.guildId, quay = await f.hub.twin.simulateChannelCreate({ guildId, name: 'Quay', type: 4, position: 30 })
  for (let n = 0; n < 16; n++) await f.hub.twin.simulateChannelCreate({ guildId, name: `berth-${n}`, type: 0, position: n, parentId: quay.id })
  const { p, touch, row, menu, middle, rest } = await open('Channels', true)
  try {
    // The first one he sees goes past the next three: those stay where they are, and what is under them makes room.
    await row('berth-1').evaluate((el) => {
      let box = el.parentElement!
      while (!(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight + 1)) box = box.parentElement!
      box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 4
    })
    await p.waitForTimeout(400)
    const from = await middle(row('berth-1')), to = await middle(row('berth-4')), next = (await middle(row('berth-2'))).y
    await touch('touchStart', from.x, from.y)
    await menu.waitFor()
    for (let i = 1; i <= 8; i++) await touch('touchMove', from.x, from.y + ((to.y + 12 - from.y) * i) / 8)
    await p.locator('.row-line:not([hidden])').waitFor()
    await expect.poll(() => menu.count()).toBe(0)
    await touch('touchEnd')
    const lands = await p.waitForFunction(() => {
      const ghost = document.querySelector('.row-ghost'), down = ghost?.getAnimations()[0]
      if (!down) return false
      down.pause()
      down.currentTime = Number(down.effect!.getComputedTiming().endTime)
      const { top } = ghost!.firstElementChild!.getBoundingClientRect()
      down.play()
      return { top }
    }).then((at) => at.jsonValue()) as { top: number }
    await rest()
    expect(Math.abs((await middle(row('berth-2'))).y - next)).toBeLessThan(1.5)
    expect(Math.abs((await row('berth-1').boundingBox())!.y - lands.top)).toBeLessThan(1.5)
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('a role goes past several at once, in one request, and its page is over the list', async () => {
  const p0 = await f.page('desktop')
  await f.go(p0, `#/c/${f.demo.website.id}`)
  const guild = f.demo.website.guildId, names = ['Guests', 'Pilots', 'Keepers', 'Crew']
  for (const name of names) await p0.evaluate(([guild, name]) => fetch(`/client/guilds/${guild}/roles`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) }).then((r) => { if (!r.ok) throw new Error(String(r.status)) }), [guild, name])
  await p0.context().close()
  const { p, drag, row, rest } = await open('Roles'), asked: unknown[] = []
  p.on('request', (r) => { if (r.method() === 'PATCH' && r.url().includes('/roles')) asked.push(r.postDataJSON()) })
  const made = async () => (await state(p)).roles[guild]!.filter((r) => names.includes(r.name)).sort((a, b) => b.position - a.position).map((r) => r.name).join(' ')
  const list = async () => (await p.locator('.settings-channel-group .settings-name').allInnerTexts()).map((t) => t.trim()).filter((n) => names.includes(n)).join(' ')
  try {
    await expect.poll(list).toBe('Crew Keepers Pilots Guests')
    await drag('Crew', 'Pilots', 12)
    expect(await list()).toBe('Keepers Pilots Crew Guests')
    await expect.poll(made).toBe('Keepers Pilots Crew Guests')
    expect(asked.length).toBe(1)
    await rest()
    await row('Pilots').tap()
    const over = p.locator('.settings-behind > .behind')
    await over.getByRole('textbox', { name: 'Role Name' }).waitFor()
    expect(await p.locator('.settings-push.page:not(.behind)').getAttribute('aria-hidden')).toBe('true')
    await over.getByRole('button', { name: 'Role Colour' }).tap()
    await over.last().getByRole('button', { name: '#3498db' }).tap()
    await over.last().getByRole('button', { name: 'Back' }).tap()
    await expect.poll(() => over.count()).toBe(1)
    await over.getByRole('img', { name: '#3498db' }).waitFor()
    await over.getByRole('button', { name: 'Delete Role' }).tap()
    await p.getByRole('alertdialog').getByRole('button', { name: 'Delete Role' }).tap()
    await over.waitFor({ state: 'detached' })
    await expect.poll(list).toBe('Keepers Crew Guests')
  } finally { await p.context().close() }
}, 120_000)
