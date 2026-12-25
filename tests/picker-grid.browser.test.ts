import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold, message: string
const entries = ['badge_left', 'workshop_badge_after_hours', 'badge_right', 'badge_next', 'badge_last'].map((name, i) => ({ id: String(901 + i), name, animated: false }))
const draft = 'Keep this draft '
const art = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle cx="10" cy="10" r="9" fill="#54be89"/></svg>'
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  message = (await f.demo.kimaki.send('Try a reaction')).id
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['vocorum', 'dark']) for (const phone of [true, false]) for (const reaction of [false, true]) {
  const scene = `${reaction ? 'reaction' : 'drawer'}-${theme}-${phone ? '320' : 'desktop'}`
  test.skipIf(!behaviour || (phone && reaction && engine !== 'chromium'))(`One missing server image in the shared grid: ${scene}`, async () => {
    const p = await f.page(phone ? { width: 320, height: 640 } : 'desktop', { theme }, { ios: phone, touch: phone })
    if (engine === 'webkit') await pairedEvents(f, p)
    const release = Promise.withResolvers<void>()
    const writes: string[] = []
    try {
      await p.route('**/client/guilds/*/emojis', r => r.fulfill({ json: entries }))
      await p.route('**/client/emojis/*', async r => {
        if (new URL(r.request().url()).pathname.endsWith('/902')) {
          await release.promise
          return r.fulfill({ status: 404 })
        }
        return r.fulfill({ contentType: 'image/svg+xml', body: art })
      })
      await p.route('**/reactions/**', r => {
        writes.push(`${r.request().method()} ${decodeURIComponent(new URL(r.request().url()).pathname.split('/').at(-1)!)}`)
        return r.fulfill({ status: 409 })
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const box = p.locator('.composer textarea').first()
      await box.fill(draft)
      await box.blur()
      const row = p.locator(`#m-${message}`)
      if (!reaction) {
        const open = p.getByRole('button', { name: 'Emoji', exact: true })
        await (phone ? open.tap() : open.click())
      } else if (phone) {
        const target = row.locator('.markdown').first()
        await target.tap({ trial: true })
        const b = (await target.boundingBox())!, c = await p.context().newCDPSession(p)
        await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 30, y: b.y + 10 }] })
        await p.locator('.sheet-quick.add').waitFor()
        await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await c.detach()
        await p.locator('.sheet-quick.add').tap()
      } else {
        await row.hover()
        await row.getByRole('button', { name: 'Add reaction', exact: true }).last().click()
      }
      const picker = p.locator('.emoji-picker'), cell = (i: number) => picker.getByRole('button', { name: entries[i]!.name, exact: true })
      await cell(1).waitFor()
      await cell(0).focus()
      await p.keyboard.press('ArrowRight')
      expect(await cell(1).evaluate(el => el === document.activeElement)).toBe(true)
      release.resolve()
      await cell(1).locator('img').waitFor({ state: 'detached' })
      await cell(2).locator('img').evaluate((img: HTMLImageElement) => img.decode())
      expect(await cell(1).evaluate(el => el === document.activeElement)).toBe(true)
      const cells = cell(1).locator('..').locator('.emoji-cell')
      const state = await cells.evaluateAll(nodes => nodes.map(node => {
        const b = node.getBoundingClientRect(), y = b.y + b.height / 2
        return { name: node.getAttribute('aria-label'), x: b.left, width: b.width, overflow: node.scrollWidth - node.clientWidth,
          hits: [b.left + 2, b.left + b.width / 2, b.right - 2].map(x => node.contains(document.elementFromPoint(x, y))) }
      }))
      if (!phone) {
        await cell(1).hover()
        await picker.locator('.emoji-foot .emoji-big').waitFor({ state: 'attached' })
        await picker.locator('.emoji-foot img').waitFor({ state: 'detached' })
      }
      const foot = await picker.locator('.emoji-foot').evaluate((el: HTMLElement) => ({ text: el.innerText, overflow: el.scrollWidth - el.clientWidth }))
      const folder = process.env['PICKER_GRID_SHOTS']
      if (folder) {
        await picker.screenshot({ path: `${folder}/${scene}.png` })
        fs.writeFileSync(`${folder}/${scene}.json`, JSON.stringify({ state, foot }))
      }
      expect(state.map(c => c.name)).toEqual(entries.map(e => e.name))
      expect.soft(state.every(c => c.overflow <= 1)).toBe(true)
      expect.soft(state.every(c => c.hits.every(Boolean))).toBe(true)
      if (!phone) {
        expect.soft(foot.text.split(`:${entries[1]!.name}:`)).toHaveLength(2)
        expect.soft(foot.overflow).toBeLessThanOrEqual(1)
      }
      await p.keyboard.press('ArrowRight')
      expect(await cell(2).evaluate(el => el === document.activeElement)).toBe(true)
      expect(await box.inputValue()).toBe(draft)
      expect(writes).toEqual([])
      const i = theme === 'dark' ? 1 : 0
      const entry = entries[i]!
      if (phone) await cell(i).tap()
      else {
        await p.keyboard.press('ArrowLeft')
        if (!i) await p.keyboard.press('ArrowLeft')
        await p.keyboard.press('Enter')
      }
      if (reaction) {
        await expect.poll(() => writes).toEqual([`PUT <:${entry.name}:${entry.id}>`])
        expect(await box.inputValue()).toBe(draft)
      } else {
        await expect.poll(() => box.inputValue()).toBe(`${draft}:${entry.name}:`)
        expect(writes).toEqual([])
      }
    } finally { release.resolve(); await p.context().close() }
  }, 30_000)
}

// Discord's Alt and a click: in Favorites without sending it, a ring spreads from it once, and it stays where it was
// clicked, so a second one takes it out again. The picker stays open and nothing is typed.
for (const still of [false, true]) test.skipIf(!behaviour)(`Alt and a click put an emoji in Favorites${still ? ', without the ring under Reduce motion' : ''}`, async () => {
  const p = await f.page('desktop', { theme: 'dark' }, { motion: still ? 'reduced' : true })
  try {
    await p.route('**/client/guilds/*/emojis', r => r.fulfill({ json: entries }))
    await p.route('**/client/emojis/*', r => r.fulfill({ contentType: 'image/svg+xml', body: art }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Emoji', exact: true }).click()
    const picker = p.locator('.emoji-picker'), of = (group: string) => picker.locator('section', { has: p.getByRole('heading', { name: group, exact: true }) })
    const cell = picker.locator('section').nth(1).getByRole('button').nth(3)
    await cell.waitFor()
    if (still) await picker.locator('.emoji-scroll').evaluate(el => { el.scrollTop = 40 })
    await p.waitForTimeout(300)
    const name = (await cell.getAttribute('aria-label'))!, box = (await cell.boundingBox())!, x = box.x + 24, y = box.y + 24
    const rings = await p.evaluateHandle(() => {
      const seen: Array<{ name: string; ms: number }> = []
      document.addEventListener('animationstart', e => { if (e.animationName === 'emoji-ring') seen.push({ name: (e.target as Element).getAttribute('aria-label')!, ms: parseFloat(getComputedStyle(e.target as Element, '::after').animationDuration) * 1000 }) })
      return seen
    })
    await p.keyboard.down('Alt')
    await p.mouse.click(x, y)
    await of('Favorites').getByRole('button', { name, exact: true }).waitFor()
    await p.waitForTimeout(400)
    expect(await rings.jsonValue()).toEqual(still ? [] : [{ name, ms: 250 }])
    expect(await p.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('.emoji-cell')?.getAttribute('aria-label'), [x, y])).toBe(name)
    await p.mouse.click(x, y)
    await of('Favorites').waitFor({ state: 'detached' })
    await p.keyboard.up('Alt')
    expect((await rings.jsonValue()).length).toBe(still ? 0 : 1)
    expect(await picker.isVisible()).toBe(true)
    expect(await p.locator('.composer textarea').first().inputValue()).toBe('')
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!behaviour)('a search that finds nothing says so in the middle, with no empty group over it, and goes with the next word', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Emoji', exact: true }).click()
    const picker = p.locator('.emoji-picker'), field = picker.getByPlaceholder('Find the perfect emoji')
    await field.fill('zzqq')
    const none = picker.locator('.emoji-scroll [role=status]')
    await none.getByText('No emoji found').waitFor()
    expect(await picker.locator('.emoji-scroll h4').count()).toBe(0)
    const [list, said] = [(await picker.locator('.emoji-scroll').boundingBox())!, (await none.locator('.empty').boundingBox())!]
    expect(Math.abs(list.x + list.width / 2 - said.x - said.width / 2)).toBeLessThanOrEqual(8)
    await field.fill('smile')
    await picker.locator('.emoji-cell').first().waitFor()
    expect(await none.count()).toBe(0)
  } finally { await p.context().close() }
}, 30_000)
