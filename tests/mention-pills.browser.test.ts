// Mentions in a message are Discord's pills: a user, a role, a channel and a thread mention share one
// look, a tint over the whole text (never cut short by the line), 2px each side, small corners, and
// solid on hover; a thread's carries Discord's thread glyph. The colours are the theme's: Discord's
// blurple under Dark (and Ash and Onyx), the accent's tint under Vocorum. PILL_SHOTS=<dir> takes stills in both themes.

import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let roleId: string
let redId: string

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  roleId = (await f.hub.twin.createRole({ guildId: f.hub.options.config.guildId, name: 'Crew', mentionable: true })).id
  redId = (await f.hub.twin.createRole({ guildId: f.hub.options.config.guildId, name: 'Painters', color: 0xff0000, mentionable: true })).id
  await f.demo.kimaki.send(`Over to <@&${redId}> in <#${f.demo.kimaki.id}>, nobody else.`)
  await f.demo.kimaki.send(`Handed to <@${f.owner}> and <@&${roleId}>: see <#${f.demo.kimaki.id}> and the <#${f.demo.thread.id}> thread for the rest.`)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const pills = (p: Page) => p.locator('.message', { hasText: 'Handed to' }).last().locator('.mention').evaluateAll((all) => all.map((el) => {
  const s = getComputedStyle(el)
  const box = el.getBoundingClientRect()
  // The text's own height in this font: the tint must cover it all.
  const r = document.createRange()
  r.selectNodeContents(el)
  const text = [...r.getClientRects()].reduce((h, x) => Math.max(h, x.height), 0)
  // How far the glyph's middle is from its line's, which is that of the capitals beside it.
  const offCentre = (a: Element, pill: Element) => {
    const at = a.getBoundingClientRect(), line = pill.getClientRects()[0]!
    return Math.abs((at.top + at.bottom) / 2 - (line.top + line.bottom) / 2) <= 0.6 ? 'centred' : `${at.top} to ${at.bottom} in ${line.top} to ${line.bottom}`
  }
  const svg = el.querySelector('svg')
  return { text: el.textContent, display: s.display, transition: s.transitionDuration, glyph: svg ? [svg.getBoundingClientRect().width === parseFloat(s.fontSize), getComputedStyle(svg).marginRight, offCentre(svg, el)] : null, pad: [s.paddingLeft, s.paddingRight], radius: s.borderTopLeftRadius, bg: s.backgroundColor, covers: box.height >= text - 0.5, icon: el.querySelector('svg path')?.getAttribute('d')?.slice(0, 6) ?? null }
}))

for (const theme of ['vocorum', 'dark', 'ash', 'onyx'] as const) {
  test.skipIf(!ready)(`${theme}: user, role, channel and thread mentions are one pill, whole, in the theme's tint`, async () => {
    const discord = theme !== 'vocorum'
    const p = await f.page('desktop', discord ? { theme } : {})
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.message', { hasText: 'Handed to' }).last().locator('.mention').nth(3).waitFor()
      const all = await pills(p)
      expect(all.map((x) => x.text)).toEqual(['@owner', '@Crew', 'kimaki', 'Fix footer on short turns'])
      for (const x of all) {
        expect(x.display, x.text!).toBe('inline')
        expect(x.pad, x.text!).toEqual(['2px', '2px'])
        expect(x.radius, x.text!).toBe('3px')
        expect(x.covers, x.text!).toBe(true)
      }
      // Discord's 50 ms colour change (these windows reduce motion, so the token is read).
      expect(await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--t-snap').trim())).toMatch(/^50ms /)
      // The glyph: a 1em square, 4px after it, in the middle of the line.
      expect(all[2]!.glyph).toEqual([true, '4px', 'centred'])
      expect(all[3]!.glyph).toEqual([true, '4px', 'centred'])
      // Never the mentioned row's gold.
      const [user, , channel, thread] = all
      if (discord) {
        expect([user!.bg, channel!.bg, thread!.bg]).toEqual(['rgba(88, 101, 242, 0.24)', 'rgba(88, 101, 242, 0.24)', 'rgba(88, 101, 242, 0.24)'])
      } else {
        const tint = await p.evaluate(() => { const e = document.createElement('i'); e.style.background = 'rgb(var(--accent-rgb) / 0.14)'; document.body.append(e); const v = getComputedStyle(e).backgroundColor; e.remove(); return v })
        expect([user!.bg, channel!.bg, thread!.bg]).toEqual([tint, tint, tint])
      }
      // The channel's # and the thread's own glyph.
      expect(channel!.icon).not.toBe(thread!.icon)
      expect(thread!.icon).toBe('M12.07')
      // Solid on hover, as Discord's, in a message that does not mention him.
      const other = p.locator('.message', { hasText: 'Over to' }).last()
      const chip = other.locator('.channel-chip').first()
      await chip.hover()
      await p.waitForTimeout(250)
      const hover = await chip.evaluate((el) => getComputedStyle(el).backgroundColor)
      expect(hover).toBe(discord ? 'rgb(88, 101, 242)' : await p.evaluate(() => { const e = document.createElement('i'); e.style.background = 'rgb(var(--accent-rgb) / 0.9)'; document.body.append(e); const v = getComputedStyle(e).backgroundColor; e.remove(); return v }))
      // A coloured role: its colour at 10%, 30% on hover, the text staying in the colour.
      const red = other.locator('.role-mention')
      expect(await red.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color])).toEqual(['rgba(255, 0, 0, 0.1)', 'rgb(255, 0, 0)'])
      await red.hover()
      await p.waitForTimeout(250)
      expect(await red.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color])).toEqual(['rgba(255, 0, 0, 0.3)', 'rgb(255, 0, 0)'])
      // In the message that mentions him the pill underlines instead of filling.
      const mine = p.locator('.message', { hasText: 'Handed to' }).last()
      expect(await mine.evaluate((el) => el.classList.contains('mentioned'))).toBe(true)
      const inMine = mine.locator('.channel-chip').first()
      await inMine.hover()
      await p.waitForTimeout(250)
      expect(await inMine.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).textDecorationLine])).toEqual([user!.bg, 'underline'])
      if (process.env['PILL_SHOTS']) {
        await p.mouse.move(0, 0)
        await p.waitForTimeout(250)
        await p.locator('.message', { hasText: 'Handed to' }).last().locator('.markdown').first().screenshot({ path: path.join(process.env['PILL_SHOTS'], `mention-pills-${theme}.png`) })
      }
    } finally {
      await p.context().close()
    }
  }, 60_000)
}

test.skipIf(!ready)('a channel, a person and a role that nobody knows are grey, also under the mouse: they lead nowhere', async () => {
  await f.demo.kimaki.send('Lost: <#1500000000000000001>, <@1500000000000000002>, <@&1500000000000000003>.')
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const lost = p.locator('.message', { hasText: 'Lost:' }).last().locator('.mention')
    await expect.poll(() => lost.allTextContents()).toEqual(['#unknown', '@unknown-user', '@unknown-role'])
    const look = (i: number) => lost.nth(i).evaluate((el) => { const s = getComputedStyle(el); return [s.color, s.backgroundColor, s.cursor] })
    const grey = await p.evaluate(() => { const e = document.createElement('i'); e.style.color = 'var(--text-muted)'; document.body.append(e); const v = getComputedStyle(e).color; e.remove(); return v })
    const [first] = await look(0)
    expect(first).toBe(grey)
    for (const i of [0, 1, 2]) {
      const still = await look(i)
      expect(still).toEqual(await look(0))
      expect(still[2]).not.toBe('pointer')
      await lost.nth(i).hover()
      await p.waitForTimeout(250)
      expect(await look(i)).toEqual(still)
      await p.mouse.move(0, 0)
      await p.waitForTimeout(250)
    }
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!ready)('a phone: the same pills, whole at the phone\'s text size, and a larger chat font', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.message', { hasText: 'Handed to' }).last().locator('.mention').nth(3).waitFor()
    for (const size of ['', '20px', '24px']) {
      if (size) await p.locator('.message', { hasText: 'Handed to' }).last().locator('.markdown').first().evaluate((el, px) => { (el as HTMLElement).style.fontSize = px; (el as HTMLElement).style.lineHeight = '1.1' }, size)
      const all = await pills(p)
      expect(all).toHaveLength(4)
      for (const x of all) expect([x.display, x.pad, x.covers], `${x.text} at ${size || 'the phone size'}`).toEqual(['inline', ['2px', '2px'], true])
      // A wrapped channel or thread pill keeps its glyph with its first word.
      const parted = await p.locator('.message', { hasText: 'Handed to' }).last().locator('.channel-chip').evaluateAll((all) => all.some((c) => { const svg = c.querySelector('svg')!.getBoundingClientRect(); const r = document.createRange(); const lead = c.querySelector('.chip-lead')!; r.setStart(lead.lastChild!, 0); r.setEnd(lead.lastChild!, 1); const t = r.getBoundingClientRect(); return !(svg.top < t.bottom && svg.bottom > t.top) }))
      expect(parted).toBe(false)
    }
    if (process.env['PILL_SHOTS']) {
      await p.locator('.message', { hasText: 'Handed to' }).last().locator('.markdown').first().evaluate((el) => { (el as HTMLElement).style.fontSize = ''; (el as HTMLElement).style.lineHeight = '' })
      await p.locator('.message', { hasText: 'Handed to' }).last().locator('.markdown').first().screenshot({ path: path.join(process.env['PILL_SHOTS'], 'mention-pills-phone.png') })
    }
  } finally {
    await p.context().close()
  }
}, 60_000)

