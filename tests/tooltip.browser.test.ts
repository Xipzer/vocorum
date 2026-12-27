// A dropdown's first button is close to the window edge, but closer still to the title bar.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { behaviour, ready, shots, stage, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  if (stage) fs.mkdirSync(shots, { recursive: true })
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

// A box can be in bounds but hidden by a stacking context or a panel's overflow. Make it
// hit-testable just for these samples, including both ends of the line of text.
async function visibleTip(p: Page, button: Locator, label: string) {
  const tip = p.locator('.tip:not(.out)', { hasText: label })
  const rect = await tip.evaluate(async el => {
    // The arrow's offset is a layout measurement, compare it with the box at full scale.
    await Promise.all(el.getAnimations().map(a => a.finished))
    const r = el.getBoundingClientRect()
    const y = r.top + r.height / 2
    const style = (el as HTMLElement).style
    const pass = getComputedStyle(el).pointerEvents
    style.pointerEvents = 'auto'
    const visible = [r.left + 5, r.left + r.width / 2, r.right - 5].every(x => el.contains(document.elementFromPoint(x, y)))
    style.pointerEvents = ''
    const bar = document.querySelector('.titlebar')!.getBoundingClientRect()
    const arrow = getComputedStyle(el, '::after')
    return {
      visible, pass, left: r.left, right: innerWidth - r.right, top: r.top - bar.bottom, bottom: innerHeight - r.bottom,
      y: r.top, end: r.bottom, arrow: r.left + el.clientLeft + parseFloat(arrow.left) + parseFloat(arrow.marginLeft) + parseFloat(arrow.width) / 2,
    }
  })
  expect(rect.pass).toBe('none')
  expect(Math.min(rect.left, rect.right, rect.top, rect.bottom)).toBeGreaterThanOrEqual(7.5)
  expect(rect.visible).toBe(true)
  const b = (await button.boundingBox())!
  expect(rect.end < b.y || rect.y > b.y + b.height).toBe(true)
  expect(Math.abs(rect.arrow - b.x - b.width / 2)).toBeLessThan(1)
}

for (const theme of ['vocorum', 'dark']) for (const kind of ['agents', 'machines', 'inbox']) {
  test.skipIf(!ready)(`${theme}: ${kind} tooltips clear the title bar and every edge on hover and keyboard focus`, async () => {
    const p = await f.page('desktop', { theme }, { windows: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const trigger = p.locator(`#desktop-alerts .${kind}-button`)
      if (!stage) {
        await trigger.hover()
        await visibleTip(p, trigger, kind[0]!.toUpperCase() + kind.slice(1))
      }
      await trigger.click()
      const panel = p.locator(`.${kind}-panel.popout`)
      // Inbox has actions in the header of Mentions rather than a Close button.
      if (kind === 'inbox') await panel.getByRole('tab', { name: 'Mentions' }).click()
      const label = kind === 'inbox' ? 'Filter mentions' : 'Close'
      const button = panel.locator('.panel-head').getByRole('button', { name: label, exact: true })
      await button.waitFor()
      await p.evaluate(async () => { await document.fonts.ready })
      for (const corner of ['normal', 'top left', 'top right', 'bottom left', 'bottom right']) {
        if (corner !== 'normal') {
          // Keep the actual clipped popout and control. Pin the control into each corner,
          // including the edges a right-aligned title bar button cannot reach by itself.
          await button.evaluate((el, corner) => {
            const panel = el.closest<HTMLElement>('.popout')!
            const top = document.querySelector('.titlebar')!.getBoundingClientRect().bottom
            const [y, x] = corner.split(' ')
            Object.assign(panel.style, { inset: 'auto', [x!]: '0', [y!]: y === 'top' ? `${top}px` : '0', zIndex: '200' })
            Object.assign((el as HTMLElement).style, { position: 'absolute', inset: 'auto', [x!]: '6px', [y!]: '6px', zIndex: '1' })
          }, corner)
        }
        for (const input of ['hover', 'keyboard']) {
          if (input === 'hover') await button.hover()
          else {
            await p.mouse.move(720, 450)
            await p.locator('.tip').waitFor({ state: 'detached' })
            await button.focus()
            await p.keyboard.press('Tab')
            await p.keyboard.press('Shift+Tab')
            expect(await button.evaluate(el => el.matches(':focus-visible'))).toBe(true)
          }
          if (stage !== 'before') await visibleTip(p, button, label)
          if (stage && corner === 'normal') {
            if (kind !== 'inbox') await p.locator('.tip:not(.out)', { hasText: label }).waitFor()
            const b = (await panel.boundingBox())!
            const clip = { x: Math.round(b.x) - 16, y: 0, width: Math.round(b.width) + 32, height: 154 }
            await p.screenshot({ path: path.join(shots, `${stage}-${theme}-${kind}-${input}.png`), clip })
          }
        }
        if (stage === 'before') break
        await p.keyboard.press('Tab')
      }
    } finally { await p.context().close() }
  }, 45_000)
}

test.skipIf(!behaviour)('a wrapped shortcut fits below the button and follows keyboard focus through a resize', async () => {
  const p = await f.page('desktop', {}, { windows: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.agents-button').click()
    await p.mouse.move(600, 300)
    const panel = p.locator('.agents-panel.popout')
    const button = panel.locator('.panel-close')
    // Enough room above for one line but not two lines and a row of key caps.
    await panel.evaluate(el => { (el as HTMLElement).style.top = '76px' })
    const label = 'Notification settings for this channel and its threads'
    await button.evaluate((el, label) => el.setAttribute('title', `${label} (Ctrl+Shift+F)`), label)
    await panel.getByRole('tab', { selected: true }).focus()
    await p.keyboard.press('Shift+Tab')
    await visibleTip(p, button, label)
    expect(await p.locator('.tip kbd').allTextContents()).toEqual(['Ctrl', 'Shift', 'F'])
    await p.setViewportSize({ width: 960, height: 540 })
    await expect.poll(async () => (await button.boundingBox())?.x).toBeLessThan(960)
    await visibleTip(p, button, label)
    expect(await button.evaluate(el => el.matches(':focus-visible'))).toBe(true)
    await p.keyboard.press('Escape')
    await panel.waitFor({ state: 'detached' })
    // The closed panel's label goes with it. Escape gives keyboard focus back to
    // the Agents button, which then shows its own label, as any focused control does.
    await p.locator('.tip', { hasText: label }).waitFor({ state: 'detached' })
    const opener = p.locator('.agents-button')
    expect(await opener.evaluate(el => el === document.activeElement && el.matches(':focus-visible'))).toBe(true)
    await expect.poll(() => p.locator('.tip').allTextContents()).toEqual([expect.stringMatching(/^Agents/)])
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('a press in the moment the pointer arrives leaves no label behind, in the corner or anywhere', async () => {
  const p = await f.page('desktop', {}, {})
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.agents-button').waitFor()
    await p.mouse.move(600, 300)
    // Both before the page draws, as on a busy machine: where every label drawn in the next frames stood.
    const drawn = (first: string | null) => p.evaluate(async (first) => {
      const at = (s: string) => document.querySelector(s)!
      const over = (el: Element) => el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
      const frame = () => new Promise((done) => requestAnimationFrame(done))
      if (first) { over(at(first)); await frame(); await frame() }
      const seen: string[] = []
      over(at('.agents-button'))
      at('.agents-button').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }))
      for (let i = 0; i < 6; i++) { await frame(); const tip = document.querySelector('.tip'); if (tip) seen.push(`${tip.textContent} at ${(tip as HTMLElement).style.left || 'the corner'}`) }
      return seen
    }, first)
    expect(await drawn(null)).toEqual([])
    // Nor over the control whose label was up before it.
    expect(await drawn('.machines-button')).toEqual([])
  } finally { await p.context().close() }
})

// One part tells every cut text in full (recurring fault 14): no list or card has to remember a title.
test.skipIf(!ready)('text cut short is shown whole under a resting mouse; text that fits, or has its own title, is not', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  const whole = 'A name long enough that a narrow column has to cut it short'
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.evaluate((whole) => {
      const box = document.createElement('div')
      box.style.cssText = 'position:fixed;left:500px;top:300px;z-index:9999;width:160px;background:#000;color:#fff'
      const line = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:8px 0'
      box.innerHTML = `<div id="cut" style="${line}"><b>${whole}</b></div><div id="fits" style="${line}">Short</div><div id="titled" title="Own" style="${line}">${whole}</div>`
        + `<div id="clamped" style="display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden">${whole} ${whole}</div>`
      document.body.append(box)
    }, whole)
    const tip = p.locator('.tip:not(.out)')
    await p.locator('#cut b').hover({ position: { x: 20, y: 8 } })
    await tip.waitFor()
    expect((await tip.innerText()).trim()).toBe(whole)
    // Moving within it keeps the one tip.
    await p.locator('#cut').hover({ position: { x: 60, y: 3 } })
    expect(await tip.count()).toBe(1)
    for (const id of ['#fits', '#titled']) {
      await p.locator(id).hover({ position: { x: 20, y: 12 } })
      await p.waitForTimeout(700)
      expect(await tip.count(), id).toBe(0)
    }
    await p.locator('#clamped').hover({ position: { x: 20, y: 12 } })
    await tip.waitFor()
    expect((await tip.innerText()).trim()).toBe(`${whole} ${whole}`)
    await p.mouse.move(30, 700)
    await expect.poll(() => tip.count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

// A command picked from its list by a tap brought a tip with its whole name: the strip that says it cut short comes to
// stand where the finger was, and an emulated tap leaves a mouse there.
for (const by of ['a click', 'a key', 'a tap'] as const) test.skipIf(!ready)(`cut text that comes to stand under a pointer at rest says nothing until that moves: by ${by}`, async () => {
  const touch = by === 'a tap', p = touch ? await f.page({ width: 440, height: 956 }, { theme: 'dark' }, { touch: true, ios: true }) : await f.page('desktop', { theme: 'dark' })
  const whole = 'A name long enough that a narrow column has to cut it short'
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.evaluate(([whole, by]) => {
      const row = document.createElement('button'), place = 'position:fixed;left:100px;top:300px;z-index:9999;width:160px;padding:8px 0;background:#000;color:#fff;'
      row.id = 'row'; row.textContent = 'Pick'; row.style.cssText = place
      const cut = document.createElement('div')
      cut.id = 'cut'; cut.textContent = whole; cut.style.cssText = `${place}overflow:hidden;text-overflow:ellipsis;white-space:nowrap`
      const pick = () => row.replaceWith(cut)
      if (by === 'a key') addEventListener('keydown', pick, { once: true })
      else row.addEventListener('click', pick)
      document.body.append(row)
    }, [whole, by] as const)
    const tip = p.locator('.tip:not(.out)')
    if (touch) await p.locator('#row').tap({ position: { x: 40, y: 16 } })
    else {
      await p.mouse.move(130, 310)
      await p.mouse.move(140, 316)
      await (by === 'a key' ? p.keyboard.press('Shift') : p.mouse.click(140, 316))
    }
    await p.locator('#cut').waitFor()
    await p.waitForTimeout(900)
    expect(await tip.count()).toBe(0)
    if (touch) return
    await p.mouse.move(150, 318)
    await tip.waitFor()
    expect((await tip.innerText()).trim()).toBe(whole)
  } finally { await p.context().close() }
}, 60_000)
