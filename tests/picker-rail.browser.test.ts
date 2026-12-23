import path from 'node:path'
import fs from 'node:fs'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appKeyboard, behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { wholeState } from './helpers.ts'

let f: Fold, message: string
const shots = process.env['PICKER_PAIRS']
const recent = ['🤣', '👀', '🕋', '👍', '❤️', '🕊️', '😂', '✅', '🔥', '🥀', '🔙', '💯', '‼️', '🫡', '❌', '🚀', '🆕', '🔬', '💎', '😭']
const art = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle cx="10" cy="10" r="9" fill="#54be89"/></svg>'
const draft = 'Keep this draft '
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  message = (await f.demo.kimaki.send('Try the picker')).id
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const settle = (p: Page) => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
const railState = (picker: Locator) => picker.locator('.emoji-rail').evaluate(rail => {
  const rect = rail.getBoundingClientRect()
  const buttons = [...rail.querySelectorAll('button')].map(b => {
    const r = b.getBoundingClientRect(), img = b.querySelector('img')
    return { label: b.getAttribute('aria-label'), mark: img ? (img.naturalWidth ? 'image' : 'missing') : b.querySelector('svg') ? 'icon' : b.textContent,
      x: r.x, width: r.width, height: r.height, overflow: b.scrollWidth - b.clientWidth,
      hit: b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) }
  })
  return { bottom: rect.bottom, padding: getComputedStyle(rail).paddingInline, overflow: rail.scrollWidth - rail.clientWidth, buttons }
})

for (const theme of ['vocorum', 'dark']) for (const width of [320, 440]) {
  const height = width === 440 ? 956 : 640
  const label = `${theme} ${width}`
  const scene = async (icon: 'good' | 'absent' | 'failed') => {
    const p = await f.page({ width, height }, { theme, 'emoji:recent': JSON.stringify(recent), 'emoji:favorites': JSON.stringify(['👍']) }, { ios: true, touch: true })
    const errors: string[] = [], writes: string[] = []
    p.on('pageerror', err => errors.push(err.message))
    await p.route('**/client/state', async r => {
      const response = await wholeState(r), state = await response.json()
      for (const guild of [state.guild, ...(state.guilds ?? [])]) if (guild?.id === f.demo.kimaki.guildId) {
        guild.name = 'Workshop'; guild.icon = icon === 'absent' ? null : 'sample'
      }
      await r.fulfill({ response, json: state })
    })
    await p.route('**/client/guilds/*/emojis', r => r.fulfill({ json: [{ id: '901', name: 'workshop_badge', animated: false }] }))
    await p.route('**/client/guild-icons/**', r => icon === 'failed' ? r.fulfill({ status: 404 }) : r.fulfill({ contentType: 'image/svg+xml', body: art }))
    await p.route('**/client/emojis/*', r => icon === 'absent' ? r.fulfill({ status: 404 }) : r.fulfill({ contentType: 'image/svg+xml', body: art }))
    await p.route('**/reactions/**', r => { writes.push(r.request().method()); return r.fulfill({ status: 409 }) })
    const box = p.locator('.composer textarea').first()
    const open = async () => {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await box.fill(draft); await box.blur()
    }
    const save = async (name: string, data: object) => {
      if (!shots) return
      const at = path.join(shots, `${name}-${theme}-${width}`)
      await p.screenshot({ path: `${at}.png` })
      fs.writeFileSync(`${at}.json`, JSON.stringify(data))
    }
    const check = async () => {
      expect(await box.inputValue()).toBe(draft)
      expect(writes).toEqual([])
      expect(errors).toEqual([])
    }
    return { p, box, open, save, check }
  }

  for (const icon of ['good', 'failed', 'absent'] as const) for (const mode of ['drawer', 'reaction'] as const) {
    test.skipIf(!behaviour || (engine !== 'chromium' && mode === 'reaction'))(`shared picker symbols and rail: ${icon} ${mode} ${label}`, async () => {
      const { p, open, save, check } = await scene(icon)
      try {
        await open()
        if (mode === 'drawer') await p.getByRole('button', { name: 'Emoji', exact: true }).tap()
        else {
          const target = p.locator(`#m-${message} .markdown`).first()
          await target.tap({ trial: true })
          const b = (await target.boundingBox())!, c = await p.context().newCDPSession(p)
          await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 30, y: b.y + 10 }] })
          await p.locator('.sheet-quick.add').waitFor()
          await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
          await p.locator('.sheet-quick.add').tap()
        }
        const picker = p.locator('.emoji-picker'), server = picker.getByRole('button', { name: 'Workshop', exact: true })
        await server.waitFor()
        await expect.poll(() => picker.locator('.emoji-rail img').evaluateAll(els => els.every(el => (el as HTMLImageElement).complete))).toBe(true)
        const first = picker.locator('.emoji-grid').first()
        await first.locator('img').first().evaluate((el: HTMLImageElement) => el.decode())
        await settle(p)
        const grid = await first.locator('.emoji-cell').evaluateAll(all => {
          const cells = all.map(el => el.getBoundingClientRect())
          return { columns: cells.filter(c => c.y === cells[0]!.y).length, pitch: cells[1]!.x - cells[0]!.x,
            row: cells[10]!.y - cells[0]!.y, glyph: all[0]!.querySelector('img')!.getBoundingClientRect().width }
        })
        const rail = await railState(picker)
        await save(`${mode}-${icon}`, { grid, rail })
        expect(grid.columns).toBe(10)
        expect(rail.buttons.map(b => b.label)).toEqual(['Frequently Used', 'Favorites', 'Workshop', 'Smileys & Emotion', 'People & Body', 'Animals & Nature', 'Food & Drink', 'Travel & Places', 'Activities', 'Objects', 'Symbols', 'Flags', ...(mode === 'drawer' ? ['Delete'] : [])])
        expect.soft(rail.overflow).toBe(0)
        expect.soft(rail.buttons.every(b => b.width >= 24 && b.height >= 44 && b.hit)).toBe(true)
        expect.soft(rail.buttons.every(b => b.mark && b.mark !== 'missing' && b.overflow <= 1)).toBe(true)
        await server.tap()
        await expect.poll(() => server.getAttribute('aria-current')).toBe('true')
        const section = picker.getByRole('heading', { name: 'Workshop', exact: true })
        expect(await section.evaluate(h => Math.abs(h.getBoundingClientRect().y - h.closest('.emoji-scroll')!.getBoundingClientRect().y))).toBeLessThan(2)
        await check()
      } finally { await p.context().close() }
    })
  }

  test.skipIf(!behaviour || engine !== 'chromium')(`picker drag, footer and keyboard return: ${label}`, async () => {
    const { p, box, open, save, check } = await scene('good')
    try {
      await open()
      const key = (name: string) => p.getByRole('button', { name, exact: true })
      await key('Emoji').tap()
      const drawer = p.getByRole('region', { name: 'Emoji' })
      await drawer.getByRole('button', { name: 'Workshop', exact: true }).waitFor()
      const c = await p.context().newCDPSession(p)
      const top = () => drawer.evaluate(e => Math.round(e.getBoundingClientRect().top))
      const half = await top(), bottoms: number[] = []
      const pull = async (dy: number) => {
        const r = (await drawer.locator('.attach-grab').boundingBox())!
        const x = r.x + r.width / 2, y = r.y + r.height / 2
        await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
        for (let i = 1; i <= 8; i++) {
          await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + dy * i / 8 }] })
          bottoms.push((await railState(drawer)).bottom)
        }
        await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await settle(p)
        bottoms.push((await railState(drawer)).bottom)
      }
      await pull(-Math.round(half * 0.8))
      await expect.poll(() => drawer.getAttribute('data-height')).toBe('full')
      const full = await top()
      await save('full', { half, full, rail: await railState(drawer) })
      await drawer.locator('.emoji-cell').first().tap()
      expect(await box.inputValue()).toBe(draft + recent[0])
      await pull(Math.round((half - full) * 0.7))
      await expect.poll(top).toBe(half)
      await save('return', { half, full, bottoms })
      expect.soft(bottoms.every(y => Math.abs(y - height) <= 1)).toBe(true)
      await key('Delete').tap()
      expect(await box.inputValue()).toBe(draft)
      const sheet = await p.locator('.attach-sheet').elementHandle()
      await key('Add to message').tap()
      const bar = p.getByRole('toolbar', { name: 'Add to message' })
      await bar.waitFor(); await settle(p)
      expect(await bar.locator('button').allInnerTexts()).toEqual(['Photos', 'Files', 'As file', 'Schedule', 'Voice'])
      expect(await p.locator('.attach-sheet').evaluate((el, original) => el === original, sheet)).toBe(true)
      await save('attachments', { controls: await bar.locator('button').allInnerTexts(), bottom: await bar.evaluate(el => el.getBoundingClientRect().bottom) })
      await key('Emoji').tap(); await drawer.locator('.emoji-cell').first().tap()
      await key('Keyboard').tap(); await appKeyboard(p, 295)
      await drawer.waitFor({ state: 'detached' })
      expect(await box.evaluate(el => el === document.activeElement)).toBe(true)
      await p.keyboard.press('x')
      expect(await box.inputValue()).toBe(draft + recent[0] + 'x')
      await save('keyboard', { first: await box.inputValue(), focused: await box.evaluate(el => el === document.activeElement) })
      await key('Emoji').tap(); await appKeyboard(p, 0)
      await key('Delete').tap(); await key('Delete').tap()
      await check()
    } finally { await p.context().close() }
  })
}
