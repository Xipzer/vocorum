// Always underline links, as Discord's Accessibility page: off, a link in a message is underlined only
// under the pointer; on, at rest too, pills excepted. Kept on this device.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`links are underlined at rest once chosen: ${size}`, async () => {
  const p = await f.page(size, { theme: 'dark' })
  const lines = () => p.evaluate(() => {
    const row = document.createElement('div')
    row.className = 'markdown'
    row.innerHTML = '<a href="https://example.com">https://example.com</a><a class="mention channel-chip" href="#/c/1">general</a>'
    document.body.append(row)
    const out = [...row.children].map((a) => getComputedStyle(a).textDecorationLine)
    row.remove()
    return out
  })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    expect(await lines()).toEqual(['none', 'none'])
    await p.evaluate(() => localStorage.setItem('underlineLinks', 'on'))
    await p.reload()
    await p.locator('.composer textarea').first().waitFor()
    expect(await lines()).toEqual(['underline', 'none'])
    if (size === 'phone') return
    await p.getByRole('button', { name: 'Open settings' }).first().click()
    await p.locator('.settings-nav-item', { hasText: /^Accessibility$/ }).click()
    const toggle = p.getByRole('switch', { name: 'Always underline links' })
    const link = p.locator('.settings-preview a')
    expect(await toggle.getAttribute('aria-checked')).toBe('true')
    expect(await link.evaluate((a) => getComputedStyle(a).textDecorationLine)).toBe('underline')
    await toggle.click()
    expect(await link.evaluate((a) => getComputedStyle(a).textDecorationLine)).toBe('none')
    expect(await p.evaluate(() => localStorage.getItem('underlineLinks'))).toBe(null)
  } finally {
    await p.context().close()
  }
}, 60_000)
