// Colour themes use their own base for readable text. Choosing a flat theme must
// clear the overlay, without changing the user’s independent accent or wallpaper.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, shots, stage, MODES, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

// A device with no saved theme opens in Discord's own default, Dark, from the first paint (the browser's bar and
// an installed app's frame with it, and the sign-in screen before any session); Vocorum stays first in the row, a
// choice of Vocorum is kept, and a theme he saved is never changed.
test.skipIf(!ready || Boolean(stage))('no saved theme opens in Dark from the first paint; Vocorum is first and stays when chosen', async () => {
  const first = () => (window as unknown as { __first: unknown }).__first
  const watchFirst = (p: Page) => p.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
    (window as unknown as { __first: unknown }).__first = { theme: document.documentElement.dataset['theme'] ?? null, bar: document.querySelector('meta[name="theme-color"]')?.getAttribute('content') }
  }))
  const dark = { theme: 'dark', bar: '#121214' }
  // Signed out: the sign-in screen.
  const out = await f.page('desktop', { theme: null })
  try {
    await out.context().clearCookies()
    const p = out
    await watchFirst(p)
    await p.goto(`${f.origin}/`)
    await p.getByRole('heading').first().waitFor()
    await expect.poll(() => p.evaluate(first)).toEqual(dark)
    expect(await p.evaluate(() => localStorage.getItem('theme'))).toBeNull()
  } finally { await out.context().close() }
  const p = await f.page('desktop', { theme: null })
  try {
    await watchFirst(p)
    await f.go(p, `#/c/${f.demo.website.id}`)
    expect(await p.evaluate(first)).toEqual(dark)
    expect(await p.locator('meta[name="theme-color"]').getAttribute('content')).toBe(dark.bar)
    // An installed app's frame and splash, before any page draws.
    const manifest = await p.evaluate(async () => (await fetch('/manifest.webmanifest')).json() as Promise<{ theme_color: string; background_color: string }>)
    expect({ theme_color: manifest.theme_color, background_color: manifest.background_color }).toEqual({ theme_color: dark.bar, background_color: dark.bar })
    await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Appearance$/ }).click()
    const row = p.getByRole('radiogroup', { name: 'Theme', exact: true })
    await expect.poll(() => row.getByRole('radio').evaluateAll((all) => all.map((r) => r.getAttribute('aria-label')))).toEqual(['Vocorum', 'Light', 'Ash', 'Dark', 'Onyx'])
    expect(await row.getByRole('radio', { name: 'Dark' }).isChecked()).toBe(true)
    await row.locator('label', { has: p.getByRole('radio', { name: 'Vocorum', exact: true }) }).click()
    expect(await p.evaluate(() => document.documentElement.dataset['theme'] ?? null)).toBeNull()
    await p.reload()
    await p.locator('.chat-header').first().waitFor()
    expect(await p.evaluate(first)).toEqual({ theme: null, bar: '#060608' })
  } finally { await p.context().close() }
  const ash = await f.page('desktop', { theme: 'ash' })
  try {
    await watchFirst(ash)
    await f.go(ash, `#/c/${f.demo.website.id}`)
    expect(await ash.evaluate(first)).toMatchObject({ theme: 'ash' })
    expect(await ash.evaluate(() => localStorage.getItem('theme'))).toBe('ash')
  } finally { await ash.context().close() }
}, 60_000)

test.skipIf(!ready)('an open Appearance picker follows system changes without pinning the old accent or backdrop', async () => {
  const p = await f.page('desktop', { accent: 'pink', themeAuto: 'on' })
  try {
    await p.emulateMedia({ colorScheme: 'dark' })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Appearance$/ }).click()
    const selected = () => p.locator('.accent-swatch[aria-checked=true]').getAttribute('aria-label')
    const gradient = p.getByRole('switch', { name: 'Background gradient' })
    expect(await selected()).toBe('Pink')
    await p.emulateMedia({ colorScheme: 'light' })
    await expect.poll(selected).toBe('Blurple')
    expect(await gradient.isChecked()).toBe(false)
    await p.getByRole('radio', { name: 'Green', exact: true }).click()
    await p.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(() => gradient.isChecked()).toBe(true)
    expect(await selected()).toBe('Green')
    await p.getByRole('button', { name: 'Use the theme’s colour' }).click()
    expect(await selected()).toBe('Cyan')
    expect(await p.evaluate(() => localStorage.getItem('chatGradient'))).toBeNull()
  } finally { await p.context().close() }
})

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready)(`${theme}: Appearance offers the full set of colour themes, persists and clears the choice`, async () => {
  const p = await f.page('desktop', {}, { windows: true })
  await p.addInitScript(value => { if (!sessionStorage.getItem('theme-seeded')) { localStorage.setItem('theme', value); sessionStorage.setItem('theme-seeded', '1') } }, theme)
  const open = async () => {
    await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Appearance$/ }).click()
    await p.locator('.settings-themes').first().waitFor()
  }
  const still = async (name: string) => {
    if (stage) await p.screenshot({ path: `${shots}/${stage}-${theme}-${name}.png` })
  }
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await open()
    const grid = p.getByRole('radiogroup', { name: 'Colour theme' })
    await still('picker')
    if (stage === 'before') {
      await p.keyboard.press('Escape')
      await p.locator('.settings-layer').waitFor({ state: 'detached' })
      await still('chat')
      return
    }
    expect(await grid.getByRole('radio').count()).toBe(23)
    const pick = (label: string) => grid.locator('label', { has: p.getByRole('radio', { name: label, exact: true }) }).click()
    const root = p.locator('html')
    await pick('Mint Apple')
    expect(await root.getAttribute('data-theme')).toBe('light')
    expect(await root.getAttribute('data-theme-gradient')).toBe('mint-apple')
    await pick('Aurora')
    expect(await root.getAttribute('data-theme')).toBe('dark')
    await p.reload()
    await p.locator('.chat-header').first().waitFor()
    expect(await root.getAttribute('data-theme-gradient')).toBe('aurora')
    expect(await root.getAttribute('data-theme')).toBe('dark')
    expect(await p.locator('#root').evaluate(el => getComputedStyle(el).backgroundImage)).toContain('linear-gradient')
    await still('chat')
    await open()
    await pick('None')
    expect(await root.getAttribute('data-theme-gradient')).toBeNull()
    await pick('Forest')
    await p.getByRole('radiogroup', { name: 'Theme', exact: true }).locator('label', { has: p.getByRole('radio', { name: 'Ash', exact: true }) }).click()
    expect(await root.getAttribute('data-theme')).toBe('ash')
    expect(await root.getAttribute('data-theme-gradient')).toBeNull()
    expect(await grid.getByRole('radio', { name: 'None' }).isChecked()).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

for (const [mode, app] of MODES) for (const phone of [true, false]) {
  test.skipIf(!ready)(`${phone ? 'phone' : 'tablet'} as ${mode}: last colour fits and uses the correct device base`, async () => {
    const p = await f.page(phone ? 'phone' : { width: 1376, height: 1032 }, {}, { touch: true, ...app })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (phone) await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.user-panel-me').tap()
      // Settings at the foot of his own profile, a phone's sheet or an iPad's form card.
      await p.locator('.profile-dock button').tap()
      await p.locator(phone ? '.settings-phone-row' : '.settings-nav-item', { hasText: /^Appearance$/ }).tap()
      const grid = p.getByRole('radiogroup', { name: 'Colour theme' })
      expect(await grid.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
      const auto = p.getByRole('switch', { name: 'Same as device theme' })
      await auto.tap()
      await grid.locator('label').last().tap()
      const root = p.locator('html')
      expect(await root.getAttribute('data-theme-gradient')).toBe('blurple-twilight')
      expect(await root.getAttribute('data-theme')).toBe('dark')
      expect(await auto.getAttribute('aria-checked')).toBe('false')
      await auto.tap()
      expect(await root.getAttribute('data-theme-gradient')).toBeNull()
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!ready)('a tablet gradient keeps the wide search tools over its translucent list', async () => {
  const p = await f.page({ width: 834, height: 1194 }, { theme: 'dark', themeGradient: 'aurora' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    expect(await p.locator('html').getAttribute('data-theme-gradient')).toBe('aurora')
    const colours = (selector: string) => p.locator(selector).evaluate(el =>
      ['--search-bg', '--search-line'].map(token => getComputedStyle(el).getPropertyValue(token).trim()))
    expect(await colours('.side-head .search')).toEqual(await colours('html'))
  } finally { await p.context().close() }
})

// The chat's ground was the theme's veil alone, over the window: on a phone, where it slides over the list, every
// row of the list showed through it.
for (const [name, storage] of [['Crimson Moon', { theme: 'dark', themeGradient: 'crimson-moon' }], ['Mint Apple', { theme: 'light', themeGradient: 'mint-apple' }]] as const)
  test.skipIf(!ready || Boolean(stage))(`${name}: on a phone the list does not show through the chat that slides over it`, async () => {
    const p = await f.page('phone', storage)
    try {
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.chat-history .message').first().waitFor()
      await p.waitForTimeout(500)
      // Back to the list, held a third of the way.
      await p.locator('.chat-header .menu').first().click()
      const left = await p.evaluate(() => {
        const chat = document.querySelector('.app > .chat')!
        for (const a of document.getAnimations()) if (chat.contains((a.effect as KeyframeEffect).target)) { a.pause(); a.currentTime = Number(a.effect!.getComputedTiming().duration) * 0.4 }
        return chat.getBoundingClientRect().left
      })
      expect(left).toBeGreaterThan(20)
      expect(left).toBeLessThan(300)
      // Below the button just pressed, which still moves.
      const clip = { x: Math.ceil(left) + 2, y: 100, width: 390 - Math.ceil(left) - 2, height: 744 }
      const over = await p.screenshot({ clip, caret: 'hide' })
      await p.addStyleTag({ content: '.sidebar { visibility: hidden !important }' })
      expect((await p.screenshot({ clip, caret: 'hide' })).equals(over), 'the same with no list beneath').toBe(true)
    } finally { await p.context().close() }
  }, 60_000)

// One surface for the whole window, as Discord's: the title bar, the rail, the corner the list's
// round edge leaves and the rail's foot under the user panel all read as the frame or the list,
// never as a plain theme's grey or the bare gradient.
for (const [name, storage] of [['Dark', { theme: 'dark' }], ['Crimson Moon', { theme: 'dark', themeGradient: 'crimson-moon' }], ['Mint Apple', { theme: 'light', themeGradient: 'mint-apple' }]] as const)
  test.skipIf(!ready || Boolean(stage))(`${name}: the window's frame is one surface`, async () => {
    const p = await f.page('desktop', storage, { windows: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.mouse.move(700, 400)
      await p.waitForTimeout(300)
      const shot = await p.screenshot()
      const px = await p.evaluate(async (src) => {
        const img = new Image(); img.src = src; await img.decode()
        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height
        const g = c.getContext('2d')!; g.drawImage(img, 0, 0)
        const at = (x: number, y: number) => [...g.getImageData(x, y, 1, 1).data.slice(0, 3)]
        const list = document.querySelector('.sidebar .side-main')!.getBoundingClientRect()
        const rail = document.querySelector('.sidebar .rail')!.getBoundingClientRect()
        const foot = innerHeight - 2
        return { bar: at(2, 4), railTop: at(2, rail.top + 2), corner: at(list.left + 1, list.top + 1), railFoot: at(2, foot), listFoot: at(list.left + 4, foot) }
      }, `data:image/png;base64,${shot.toString('base64')}`)
      const near = (a: number[], b: number[], d: number) => a.every((v, i) => Math.abs(v - b[i]!) <= d)
      expect(near(px.bar, px.railTop, 3), `title bar ${px.bar} beside the rail ${px.railTop}`).toBe(true)
      expect(near(px.corner, px.railTop, 12), `list corner ${px.corner} beside the rail ${px.railTop}`).toBe(true)
      expect(near(px.railFoot, px.listFoot, 4), `rail foot ${px.railFoot} beside the list ${px.listFoot}`).toBe(true)
    } finally { await p.context().close() }
  }, 60_000)

// Discord's: the member list lies on the window's gradient as the chat does, every solid surface and word takes the
// theme's tint, and words stay readable on each of them, on all 22.
test.skipIf(!ready || Boolean(stage))('a colour theme: the member list is as the chat, and no card, menu or Settings page stays a plain grey', async () => {
  const p = await f.page('desktop', { theme: 'dark', themeGradient: 'crimson-moon' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Members' }).first().click()
    await p.locator('.app > .side-panel').waitFor()
    await p.waitForTimeout(400)
    const ground = (sel: string) => p.locator(sel).first().evaluate((el) => getComputedStyle(el).backgroundImage + getComputedStyle(el).backgroundColor)
    expect(await ground('.app > .side-panel')).toContain(await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--colour-chat').trim().replace(/rgb\((\d+) (\d+) (\d+) \/ 0?(\.\d+?)0*\)/, 'rgba($1, $2, $3, 0$4)')))
    const themes = await p.evaluate(() => [...document.styleSheets].flatMap((s) => [...s.cssRules]).flatMap((r) => {
      const at = r instanceof CSSStyleRule && r.style.getPropertyValue('--theme-base') ? /data-theme-gradient=["']?([a-z-]+)/.exec(r.selectorText) : null
      return at ? [[at[1]!, (r as CSSStyleRule).style.getPropertyValue('--theme-base').trim()]] : []
    }))
    expect(themes.length).toBe(22)
    const poor = await p.evaluate((all) => {
      const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
      const probe = document.body.appendChild(document.createElement('i'))
      const rgb = (name: string) => { probe.style.color = ''; probe.style.color = `var(${name})`; c.clearRect(0, 0, 1, 1); c.fillStyle = getComputedStyle(probe).color; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data.slice(0, 3)] as number[] }
      const lum = (v: number[]) => v.map((n) => n / 255).map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)).reduce((t, n, i) => t + n * [0.2126, 0.7152, 0.0722][i]!, 0)
      const out: string[] = []
      for (const [name, base] of all) {
        document.documentElement.dataset['theme'] = base!; delete document.documentElement.dataset['themeGradient']
        const grounds = ['--bg-1', '--bg-2', '--bg-3', '--card-surface', '--menu-bg', '--menu-group-bg', '--settings-bg', '--panel-bg', '--composer-bg', '--sheet']
        const plain = grounds.map(rgb)
        document.documentElement.dataset['themeGradient'] = name!
        grounds.forEach((g, i) => {
          const at = rgb(g)
          if (at.join() === plain[i]!.join()) out.push(`${name} ${g} is the plain theme's`)
          for (const [ink, least] of [['--text', 7], ['--text-strong', 7], ['--text-muted', 4.5]] as const) {
            const [a, b] = [lum(rgb(ink)), lum(at)].sort((x, y) => y - x) as [number, number]
            if ((a + 0.05) / (b + 0.05) < least) out.push(`${name} ${ink} on ${g}: ${((a + 0.05) / (b + 0.05)).toFixed(1)}`)
          }
        })
      }
      probe.remove()
      return out
    }, themes)
    expect(poor).toEqual([])
  } finally { await p.context().close() }
}, 60_000)
