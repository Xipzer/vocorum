// Follow the phone's real list, including the scrollable child of a selector.
import type { TextChannel } from 'discord.js'
import { expect, test, vi } from 'vitest'
import { ownClock } from './clock-kit.ts'
import { behaviour, engine, startFold } from './fold-kit.ts'

// A finger the list itself scrolls under: only Chromium's test pages have one.
test.skipIf(!behaviour || engine === 'webkit')('one upward swipe opens a tall selector, keeps scrolling and never chooses an option', async () => {
  const f = await startFold()
  try {
    const options = Array.from({ length: 25 }, (_, i) => ({ label: `Project ${i + 1}`, value: `project-${i}` }))
    const msg = await f.demo.website.send({ content: 'Choose a project', components: [{ type: 1, components: [
      { type: 3, custom_id: 'project', placeholder: 'Choose a project', options },
    ] }] })
    const p = await f.page({ width: 440, height: 956 }, {}, { touch: true, ios: true })
    const interactions: string[] = []
    p.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('interactions')) interactions.push(r.method()) })
    await f.go(p, `#/c/${f.demo.website.id}`)
    const trigger = p.locator(`#m-${msg.id} .select-trigger`)
    await trigger.tap()
    const sheet = p.getByRole('dialog', { name: 'Choose a project' })
    await sheet.waitFor()
    const top = () => sheet.evaluate((el) => el.getBoundingClientRect().top)
    expect(await top()).toBeGreaterThan(420)
    const cdp = await p.context().newCDPSession(p)
    const drag = async (y: number, dy: number) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 160, y }] })
      for (let i = 1; i <= 9; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 160, y: y + dy * i / 9 }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    await drag(720, -160)
    await expect.poll(top).toBeLessThan(130)
    await expect.poll(() => sheet.getByRole('listbox').evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    await drag((await top()) + 22, 360)
    await sheet.waitFor({ state: 'detached' })
    expect(interactions).toEqual([])
    await trigger.tap()
    await expect.poll(top).toBeGreaterThan(420)
    await p.touchscreen.tap(24, 83)
    await sheet.waitFor({ state: 'detached' })
    expect(interactions).toEqual([])
  } finally { await f.stop() }
}, 30_000)

test.skipIf(!behaviour)('an older-only channel keeps both actions in one row, and the header gutter returns to the top', async () => {
  const f = await startFold()
  try {
    ownClock()
    vi.setSystemTime(Date.now() - 31 * 3_600_000)
    const second = (await f.hub.twin.simulateChannelCreate({ guildId: f.hub.options.config.guildId, type: 0, name: 'second' })).id
    const other = (await f.demo.kimaki.client.channels.fetch(second)) as TextChannel
    try {
      await f.demo.website.threads.create({ name: 'Earlier work' })
      for (let i = 0; i < 4; i++) await other.threads.create({ name: `Earlier ${i}` })
    } finally { vi.useRealTimers() }
    const p = await f.page({ width: 440, height: 956 }, {}, { touch: true, ios: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    const list = p.locator('.sidebar.open .channel-list')
    const older = list.locator('.channel.older[aria-label*="#website"]')
    await older.waitFor()
    const parent = list.locator(`[data-nav="${f.demo.website.id}"]`).first()
    const a = (await parent.boundingBox())!, b = (await older.boundingBox())!
    expect(Math.abs(a.y - b.y)).toBeLessThan(1)
    expect(a.x + a.width).toBeLessThanOrEqual(b.x + 1)
    // "1 older" and "4 older" end on one line.
    await list.locator('.channel.older[aria-label*="#second"]').waitFor()
    const ends = await list.locator('.channel.older .channel-name').evaluateAll((all) => all.map((el) => { const r = document.createRange(); r.selectNodeContents(el); return [el.textContent, r.getBoundingClientRect().right] as const }))
    expect(ends.map(([words]) => words).sort()).toEqual(['1 older', '4 older'])
    expect(Math.abs(ends[0]![1] - ends[1]![1]), JSON.stringify(ends)).toBeLessThan(0.6)
    await list.evaluate(async (el) => {
      const space = document.createElement('div')
      space.style.height = '1500px'
      el.append(space)
      // Let the list anchor the resized contents before starting a distinct scroll.
      await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
      el.scrollTop = 800
    })
    expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    const head = (await p.locator('.side-head').boundingBox())!
    await p.touchscreen.tap(head.x + head.width - 25, head.y + 18)
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0)
    expect(await p.locator('.sheet-layer').count()).toBe(0)
    await older.tap()
    await list.getByText('Earlier work', { exact: true }).waitFor()
    await list.getByRole('button', { name: 'Show less in #website' }).tap()
    await older.waitFor()
    await p.locator('.side-title').tap()
    await p.locator('.sheet-layer').waitFor()
  } finally { await f.stop() }
}, 30_000)
