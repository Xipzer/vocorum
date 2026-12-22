import { test, expect } from 'vitest'
import { behaviour, startFold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

test.skipIf(!behaviour)('desktop history follows keys, buttons and side buttons and drops a forward branch', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop', {}, { windows: true })
    await f.go(p, NO_CHAT)
    const back = p.getByRole('button', { name: 'Go back', exact: true })
    const forward = p.getByRole('button', { name: 'Go forward', exact: true })
    expect(await back.isDisabled()).toBe(true)
    await p.locator('.titlebar .inbox-button').waitFor()
    expect(await p.locator('.user-panel .inbox-button').count()).toBe(0)
    await p.evaluate(id => { location.hash = `#/c/${id}` }, f.demo.thread.id)
    await expect.poll(() => back.isEnabled()).toBe(true)
    await back.hover()
    await expect.poll(() => p.locator('[role="tooltip"] kbd').allTextContents()).toEqual(['Alt', '←'])
    // As Discord's: the keys on their own line under the label, each a raised cap of its own.
    const [label, caps] = await p.locator('.tip:not(.out)').last().evaluate((tip) => {
      const range = document.createRange()
      range.selectNodeContents(tip.firstChild!)
      return [range.getBoundingClientRect().bottom, [...tip.querySelectorAll('kbd')].map((k) => { const r = k.getBoundingClientRect(); return { top: r.top, width: r.width, height: r.height, upper: getComputedStyle(k).textTransform } })] as const
    })
    for (const cap of caps) expect(cap).toMatchObject({ upper: 'uppercase' })
    expect(caps.every((c) => c.top >= label && c.height >= 20 && c.width >= 20)).toBe(true)
    await back.click()
    await p.waitForURL(`**/${NO_CHAT}`)
    await forward.click()
    await p.waitForURL(`**/#/c/${f.demo.thread.id}`)
    await p.keyboard.press('Alt+ArrowLeft')
    await p.waitForURL(`**/${NO_CHAT}`)
    await expect.poll(() => forward.isEnabled()).toBe(true)
    await p.evaluate(() => window.dispatchEvent(new MouseEvent('mouseup', { button: 4 })))
    await p.waitForURL(`**/#/c/${f.demo.thread.id}`)
    await back.click()
    await p.waitForURL(`**/${NO_CHAT}`)
    await p.evaluate(id => { location.hash = `#/c/${id}` }, f.demo.website.id)
    await expect.poll(() => forward.isDisabled()).toBe(true)
  } finally { await f.stop() }
}, 60000)
