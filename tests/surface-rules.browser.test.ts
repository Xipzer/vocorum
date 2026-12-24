// Rules every surface keeps, read on the surfaces themselves, so a new one cannot bring an old fault
// back (recurring faults 13, 20 and 24): no scrollbar where nothing scrolls or beside a page, no list with
// fewer rows to a screen than Discord's, no button taller than Discord's and no icon too large for its words.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

// Classic bars take room, as on Windows: the platform where a needless one is seen.
const classic = behaviour && engine === 'chromium'
let f: Fold
beforeAll(async () => {
  if (classic) f = await startFold({ classicScrollbars: true, args: ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar'] })
}, 120_000)
afterAll(async () => { await f?.stop() })

const needless = (p: Page) => p.evaluate(() => {
  const out: string[] = []
  for (const el of document.querySelectorAll<HTMLElement>('body, body *')) {
    if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || !el.clientWidth) continue
    const style = getComputedStyle(el), scrolls = (v: string) => v === 'auto' || v === 'scroll'
    const wide = el.scrollWidth - el.clientWidth, tall = el.scrollHeight - el.clientHeight
    const name = `${el.tagName.toLowerCase()}.${el.className}`
    if (style.scrollbarWidth === 'none') continue
    // A list may keep an empty, unseen lane for its bar (`--lane-y`, 52-accessibility.css).
    // A bar for a rounding, not for content.
    if (scrolls(style.overflowX) && wide > 0 && wide < 4) out.push(`${name}: sideways by ${wide}`)
    if (scrolls(style.overflowY) && tall > 0 && tall < 4) out.push(`${name}: down by ${tall}`)
    if ((style.overflowX === 'scroll' && !wide || style.overflowY === 'scroll' && !tall && getComputedStyle(el, '::-webkit-scrollbar').width !== style.getPropertyValue('--lane'))) out.push(`${name}: a bar with nothing to scroll`)
    // What scrolls down and also goes sideways is a page or a list with something too wide in it.
    if (scrolls(style.overflowX) && scrolls(style.overflowY) && wide >= 4 && tall >= 4 && !el.closest('pre, code, table, textarea')) out.push(`${name}: a page that also goes sideways, by ${wide}`)
  }
  return out
})

for (const [name, size] of [['a wide window', { width: 1440, height: 900 }], ['a small window', { width: 820, height: 620 }], ['a phone', 'phone']] as const) {
  test.skipIf(!classic)(`no needless scrollbar: ${name}`, async () => {
    const p = await f.page(size, { theme: 'dark' })
    const found: Record<string, string[]> = {}
    const look = async (where: string) => {
      let bars = await needless(p)
      // A page that happens to be a pixel taller than this window is content: in a window a little taller it
      // fits. A rounding is still there.
      if (bars.length && size !== 'phone') {
        const at = p.viewportSize()!
        await p.setViewportSize({ ...at, height: at.height + 8 })
        await p.waitForTimeout(150)
        const still = await needless(p)
        bars = bars.filter((bar) => still.includes(bar))
        await p.setViewportSize(at)
      }
      if (bars.length) found[where] = bars
    }
    try {
      for (const id of [f.demo.website.id, f.demo.kimaki.id, f.demo.thread.id]) {
        await f.go(p, `#/c/${id}`)
        await p.locator('.message').first().waitFor()
        await look(`chat ${id}`)
      }
      if (size !== 'phone') {
        await p.getByRole('button', { name: 'Open settings' }).first().click()
        await p.locator('.settings-nav-item').first().waitFor()
        const pages = p.locator('.settings-nav-item').filter({ hasNotText: 'Log Out' })
        for (let i = 0, n = await pages.count(); i < n; i++) {
          const page = `${i}: ${await pages.nth(i).innerText()}`
          await pages.nth(i).click()
          await p.locator('.settings-content .settings-group, .settings-content .settings-item').first().waitFor()
          await p.waitForTimeout(150)
          await look(page)
        }
      }
      expect(found).toEqual({})
    } finally { await p.context().close() }
  }, 90_000)
}

// A bar that takes room takes it out of the list's own inset: the rows end as far in as they begin, and do not move
// as the list grows too long for its box.
test.skipIf(!classic)('a list keeps its rows in place with and without a scrollbar', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  const sides = (list: string, inner?: string) => p.locator(list).last().evaluate((el, inner) => {
    const read = () => {
      const box = el.getBoundingClientRect(), rows = inner ? [...el.querySelectorAll(inner)] : [...el.children].filter((c) => c.getBoundingClientRect().width > el.clientWidth * 0.5)
      return [Math.min(...rows.map((c) => c.getBoundingClientRect().left - box.left)), Math.min(...rows.map((c) => box.right - c.getBoundingClientRect().right))].map(Math.round)
    }
    const short = read(), pad = document.createElement('div'), { height, maxHeight } = (el as HTMLElement).style
    Object.assign((el as HTMLElement).style, { height: `${el.getBoundingClientRect().height}px`, maxHeight: 'none' })
    pad.style.cssText = 'flex:none;height:4000px;width:1px'
    el.append(pad)
    const long = read(), scrolls = el.scrollHeight > el.clientHeight
    pad.remove()
    Object.assign((el as HTMLElement).style, { height, maxHeight })
    return { short, long, scrolls }
  }, inner)
  const look = async (name: string, list: string, inset: number, inner?: string) => {
    await p.locator(list).last().waitFor()
    await p.waitForTimeout(200)
    expect.soft(await sides(list, inner), name).toEqual({ short: [inset, inset], long: [inset, inset], scrolls: true })
  }
  const shut = async (what: string) => { await p.keyboard.press('Escape'); await p.locator(what).waitFor({ state: 'detached' }) }
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    for (const name of ['Agents', 'Machines', 'Inbox']) {
      await p.getByRole('button', { name: new RegExp(`^${name}`) }).first().click()
      await look(name, '.side-panel.popout .panel-body', 16)
      await shut('.side-panel.popout')
    }
    await p.keyboard.press('Control+k')
    await look('quick switcher', '.switcher-list', 20)
    await shut('.switcher-list')
    await p.locator('.sidebar .side-title').click()
    await p.getByRole('menuitem', { name: /^Create Channel$/i }).click()
    await look('a dialog', '.modal-body', 24)
    await shut('.overlay')
    await p.getByRole('button', { name: 'Open settings' }).first().click()
    await look('the pages of Settings', '.settings-side', 16, '.settings-nav-item')
    // The column stands in the middle, on a page that scrolls and on one that does not.
    const column = async () => (await p.locator('.settings-content').boundingBox())!.x
    await p.locator('.settings-nav-item', { hasText: 'My Account' }).click()
    const at = await column()
    for (const page of ['Devices', 'Notifications', 'Keybinds']) {
      await p.locator('.settings-nav-item', { hasText: page }).click()
      await p.waitForTimeout(200)
      expect.soft(await column(), page).toBe(at)
    }
    const body = (await p.locator('.settings-body').boundingBox())!, content = (await p.locator('.settings-content').boundingBox())!
    expect.soft(content.x - body.x).toBeCloseTo(body.x + body.width - content.x - content.width, 0)
  } finally { await p.context().close() }
}, 90_000)

// The distance from one row to the next on Discord's desktop app at its default density
// (parity size-table.md and settings-nav.md): the rows a screen holds.
const PITCH = [
  ['.channel-list button.channel', 34],
  ['.member[data-key]', 44],
  ['.settings-nav-item', 40],
] as const
test.skipIf(!classic)('a screen holds as many rows as on Discord', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  const pitch = (selector: string) => p.locator(selector).evaluateAll((rows) => {
    const tops = rows.map((r) => r.getBoundingClientRect()).filter((r) => r.height).map((r) => r.top)
    const steps = tops.slice(1).map((t, i) => t - tops[i]!).filter((s) => s > 0)
    return steps.length ? Math.min(...steps) : 0
  })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Members' }).first().click()
    await p.locator('.member[data-key]').first().waitFor()
    const read: Record<string, number> = {}
    for (const [selector] of PITCH.slice(0, 2)) read[selector] = await pitch(selector)
    await p.getByRole('button', { name: 'Open settings' }).first().click()
    await p.locator('.settings-nav-item').first().waitFor()
    read[PITCH[2][0]] = await pitch(PITCH[2][0])
    for (const [selector, most] of PITCH) {
      expect(read[selector], selector).toBeGreaterThan(20)
      expect(read[selector], selector).toBeLessThanOrEqual(most)
    }
  } finally { await p.context().close() }
}, 60_000)

// The same for the iPhone app (tree of 2130/001, 010, 024, 040) and for a menu on a computer (10-message-context-menu.png, 36).
test.skipIf(!classic)('a phone and a menu hold as many rows as on Discord', async () => {
  const height = (p: Page, selector: string) => p.locator(selector).evaluateAll((rows) => Math.min(...rows.map((r) => r.getBoundingClientRect().height).filter((h) => h > 20)))
  const desk = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    await f.go(desk, `#/c/${f.demo.website.id}`)
    await desk.locator('.channel.active').click({ button: 'right' })
    await desk.locator('.sheet-item').first().waitFor()
    expect(await height(desk, '.sheet-item')).toBeLessThanOrEqual(36)
  } finally { await desk.context().close() }
  const p = await f.page('phone', { theme: 'dark' }, { touch: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.sidebar.open').waitFor()
    expect(await height(p, '.channel-list button.channel')).toBeLessThanOrEqual(39)
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-row').first().waitFor()
    expect(await height(p, '.settings-phone-row')).toBeLessThanOrEqual(56)
  } finally { await p.context().close() }
}, 60_000)

// A field nobody is in is still seen as a field: in a dialog it has the ground and the line it has in Settings.
test.skipIf(!classic)('a text field in a dialog stands out from it, in every look', async () => {
  for (const theme of ['dark', 'light', 'ash', 'onyx']) {
    const p = await f.page({ width: 1440, height: 900 }, { theme })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.sidebar .side-title').click()
      await p.getByRole('menuitem', { name: /^Create Channel$/i }).click()
      const field = p.getByRole('dialog', { name: 'Create Channel' }).locator('.field input:not([type=radio])')
      await field.evaluate((el: HTMLElement) => el.blur())
      await p.waitForTimeout(300)
      const seen = await field.evaluate((el) => {
        const probe = document.createElement('input'); probe.className = 'settings-input'; document.body.append(probe)
        const look = (e: Element) => { const c = getComputedStyle(e); return [c.backgroundColor, c.boxShadow] }
        const [own, settings] = [look(el), look(probe)]; probe.remove()
        return { own, settings, dialog: getComputedStyle(el.closest('.modal')!).backgroundColor }
      })
      expect(seen.own, theme).toEqual(seen.settings)
      expect(seen.own[0], theme).not.toBe(seen.dialog)
    } finally { await p.context().close() }
  }
}, 90_000)

// A ring drawn round a control is cut by a list or a fold that hides what runs over its edge. There it is
// drawn inside the control instead (52-accessibility.css).
test.skipIf(!classic)('the keyboard’s ring is whole wherever Tab goes', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  const cut = new Set<string>()
  const walk = async (steps: number) => {
    for (let i = 0; i < steps; i++) {
      await p.keyboard.press('Tab')
      const bad = await p.evaluate(() => {
        const el = document.activeElement
        if (!el || el === document.body || !el.matches(':focus')) return null
        const style = getComputedStyle(el), width = style.outlineStyle === 'none' ? 0 : parseFloat(style.outlineWidth), out = width + parseFloat(style.outlineOffset)
        if (!width || out <= 0) return null
        const r = el.getBoundingClientRect()
        for (let up = el.parentElement; up && up !== document.documentElement; up = up.parentElement) {
          const s = getComputedStyle(up), b = up.getBoundingClientRect(), left = b.left + up.clientLeft, top = b.top + up.clientTop
          const sideways = s.overflowX !== 'visible' && up.scrollWidth <= up.clientWidth && (r.left - out < left - 0.5 || r.right + out > left + up.clientWidth + 0.5)
          const upright = s.overflowY !== 'visible' && up.scrollHeight <= up.clientHeight && (r.top - out < top - 0.5 || r.bottom + out > top + up.clientHeight + 0.5)
          if (sideways || upright) return `${el.tagName.toLowerCase()}.${el.className} in ${up.tagName.toLowerCase()}.${up.className}`
          if (s.position === 'fixed') break
        }
        return null
      })
      if (bad) cut.add(bad)
    }
  }
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await walk(45)
    await p.getByRole('button', { name: 'Open settings' }).first().click()
    for (const page of ['My Account', 'Devices', 'Appearance', 'Accessibility', 'Notifications', 'Voice & Video']) {
      await p.locator('.settings-nav-item', { hasText: new RegExp(`^${page}$`) }).click()
      await walk(40)
    }
    expect([...cut]).toEqual([])
  } finally { await p.context().close() }
}, 120_000)

// Discord's own (parity size-table.md): a button is 40 tall on its iPhone app with a 14 label, 40 at most on a
// computer; a menu's icon is 20 beside 14 text, an iPhone sheet's 26 beside 16.
const LARGEST = { computer: { button: 40, label: 16, icon: 20 / 14 }, phone: { button: 40, label: 14, icon: 26 / 16 } } as const
const tooLarge = (p: Page, most: (typeof LARGEST)[keyof typeof LARGEST]) => p.evaluate((most) => {
  const out: string[] = []
  const shown = (el: Element) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
  const words = (el: Element) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())
  const size = (el: Element) => parseFloat(getComputedStyle(el).fontSize)
  for (const el of document.querySelectorAll<HTMLElement>('.button')) {
    if (!shown(el)) continue
    const s = getComputedStyle(el), height = el.offsetHeight, text = el.textContent!.trim().slice(0, 30)
    // Words that need two lines make a button as tall as they are.
    if (height > most.button && el.scrollHeight <= 48) out.push(`"${text}" is ${height} tall`)
    if (text && size(el) > most.label) out.push(`"${text}" is written at ${s.fontSize}`)
    if (matchMedia('(pointer: coarse)').matches) {
      const reach = getComputedStyle(el, '::before')
      if (height - (parseFloat(reach.top) || 0) - (parseFloat(reach.bottom) || 0) < 43.5) out.push(`"${text}" takes a finger over less than 44`)
    }
  }
  for (const svg of document.querySelectorAll('svg')) {
    const row = svg.closest('button, a, summary, h1, h2, h3, h4, label, [role=menuitem]')
    // An icon button's number is a badge on it, not its words; over its word, as a tab's, an icon is not beside it.
    if (!row || row.matches('.icon-button') || getComputedStyle(row).flexDirection === 'column' || !shown(svg)) continue
    const texts = [row, ...row.querySelectorAll('*')].filter((t) => words(t) && shown(t) && !t.closest('.visually-hidden, .badge')).map(size)
    const icon = svg.getBoundingClientRect().height
    if (texts.length && icon <= 40 && icon / Math.max(...texts) > most.icon + 0.02) out.push(`an icon of ${icon} beside ${Math.max(...texts)} text: "${row.textContent!.trim().slice(0, 30)}"`)
  }
  return [...new Set(out)]
}, most)
for (const kind of ['computer', 'phone'] as const) {
  test.skipIf(!classic)(`no button and no icon is larger than Discord's: ${kind}`, async () => {
    const phone = kind === 'phone'
    const p = await f.page(phone ? 'phone' : { width: 1440, height: 900 }, { theme: 'dark' })
    const found: Record<string, string[]> = {}
    const look = async (where: string) => { await p.waitForTimeout(150); const large = await tooLarge(p, LARGEST[kind]); if (large.length) found[where] = large }
    try {
      for (const [name, at] of [['channel', `#/c/${f.demo.website.id}`], ['agent channel', `#/c/${f.demo.kimaki.id}`], ['thread', `#/c/${f.demo.thread.id}`], ['dashboard', NO_CHAT]] as const) {
        await f.go(p, at)
        await look(name)
      }
      await f.go(p, `#/c/${f.demo.website.id}`)
      if (phone) {
        await p.getByRole('button', { name: 'Channels' }).first().click()
        await p.locator('.user-panel-me').click()
        await p.locator('.profile-actions .button').first().waitFor()
        await look('his card')
        await p.locator('.profile-dock button').first().click()
      } else await p.getByRole('button', { name: 'Open settings' }).first().click()
      const rows = p.locator(phone ? '.settings-phone-row' : '.settings-nav-item').filter({ hasNotText: 'Log Out' })
      await rows.first().waitFor()
      for (let i = 0, n = await rows.count(); i < n; i++) {
        const name = (await rows.nth(i).innerText()).split('\n')[0]!
        await rows.nth(i).click()
        await p.locator('.settings-group, .settings-item').first().waitFor()
        await look(`Settings, ${name}`)
        // A rule parts two sections: under the last one, with nothing drawn below it, there is none.
        const under = await p.locator('.settings-group').evaluateAll((all) => {
          const drawn = (e: Element) => e.getBoundingClientRect().height > 0, low = Math.max(...all.filter(drawn).map((e) => e.getBoundingClientRect().bottom)), last = all.find((e) => e.getBoundingClientRect().bottom === low)
          if (!last || parseFloat(getComputedStyle(last).borderBottomWidth) === 0) return false
          for (let next = last.nextElementSibling; next; next = next.nextElementSibling) if (drawn(next)) return false
          return true
        })
        if (under) (found[`Settings, ${name}`] ??= []).push('a rule under the last section')
        // A phone's rows stand in cards on every page, on the ground the list's own card has.
        const loose = phone ? await p.locator('.settings-content').evaluate((page) => {
          const probe = document.createElement('div')
          probe.className = 'settings-phone-group'
          page.append(probe)
          const card = getComputedStyle(probe).backgroundColor
          probe.remove()
          const on = (e: Element | null): boolean => Boolean(e && e !== page) && (getComputedStyle(e!).backgroundColor === card || on(e!.parentElement))
          return [...page.querySelectorAll('.settings-item, .settings-list > *, .settings-channel:not(.category)')].filter((e) => e.getBoundingClientRect().height && !on(e)).map((e) => `no card under "${e.textContent!.trim().slice(0, 30)}"`)
        }) : []
        if (loose.length) (found[`Settings, ${name}`] ??= []).push(...loose)
        if (phone) { await p.getByRole('button', { name: 'Back' }).last().click(); await rows.first().waitFor() }
      }
      expect(found).toEqual({})
    } finally { await p.context().close() }
  }, 90_000)
}

test.skipIf(!classic)('the window of a server\'s settings: the page\'s title stands over its sections, its opening words without a rule under them', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.side-title').click()
    await p.locator('.sheet-item', { hasText: 'Server Settings' }).first().click()
    for (const page of ['Members', 'Permissions', 'Roles']) {
      await p.locator('.settings-nav-item', { hasText: new RegExp(`^${page}$`) }).click()
      await p.locator('.settings-title', { hasText: page }).waitFor()
      const got = await p.locator('.settings-content').evaluate((el) => {
        const size = (s: string) => { const at = el.querySelector(s); return at ? parseFloat(getComputedStyle(at).fontSize) : 0 }
        const first = el.querySelector('.settings-title + .settings-group')!
        return { title: size('.settings-title'), heading: size('.settings-heading'), words: ![...first.children].some((c) => !c.matches('.settings-note, .settings-group-head, .settings-said')), rule: getComputedStyle(first).borderBottomWidth }
      })
      expect(got.heading, page).toBeLessThan(got.title)
      if (got.words && page !== 'Members') expect(got.rule, page).toBe('0px')
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!classic)('a switch\'s knob stretches on its way, both ways, and is round at each end', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Accessibility$/ }).click()
    const knob = p.locator('.settings-switch:not(:disabled)').first()
    await knob.waitFor()
    for (let way = 0; way < 2; way++) {
      const got = await knob.evaluate(async (el: HTMLElement) => {
        const at = () => { const s = getComputedStyle(el, '::after'); return { left: parseFloat(s.left), wide: el.offsetWidth - parseFloat(s.left) - parseFloat(s.right) } }
        const from = at(); let widest = 0
        el.click()
        for (const end = performance.now() + 400; performance.now() < end;) { await new Promise(requestAnimationFrame); widest = Math.max(widest, at().wide) }
        return { from, to: at(), widest }
      })
      expect(got.from.wide).toBe(16)
      expect(got.to.wide).toBe(16)
      expect(Math.abs(got.to.left - got.from.left)).toBe(24)
      expect(got.widest).toBeGreaterThan(19)
      expect(got.widest).toBeLessThan(34)
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!classic)('the face on the emoji button grows under the pointer with Discord\'s spring, and rests at 1.14', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.composer .emoji-button').hover()
    const face = p.locator('.composer .emoji-button .emoji-hover')
    // Read at set moments of the motion itself, not by the clock: on a busy machine it was over before the first look.
    const sizes = await face.evaluate((el: HTMLElement) => {
      el.style.animation = 'none'
      getComputedStyle(el).scale
      el.style.animation = ''
      const grow = el.getAnimations().find((a) => (a as CSSAnimation).animationName === 'emoji-grow')!, length = Number(grow.effect!.getTiming().duration)
      grow.pause()
      return [0, 0.28, 0.999].map((at) => { grow.currentTime = length * at; return parseFloat(getComputedStyle(el).scale) })
    })
    expect(sizes[0]).toBeLessThan(1.05)
    expect(sizes[1]).toBeGreaterThan(1.15)
    expect(sizes[2]).toBeCloseTo(1.14)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!classic)('a button lights up softly and lets go quickly', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${f.demo.website.id}`)
    const button = p.locator('.chat-actions .icon-button').filter({ visible: true }).first()
    const time = () => button.evaluate((el) => parseFloat(getComputedStyle(el).transitionDuration))
    expect(await time()).toBeCloseTo(0.05)
    await button.hover()
    expect(await time()).toBeCloseTo(0.12)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!classic)('what the app says for a moment slides in from the edge it stands at, by its own height', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await p.route('**/client/favourites/*', (r) => r.fulfill({ status: 403, json: { error: 'Not now.' } }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    // Where it first stands against where it rests, in its own heights: down from above, up from the foot.
    await p.evaluate(() => {
      const came: Record<string, number> = {}
      Object.assign(window, { came })
      document.addEventListener('animationstart', (e) => {
        const el = e.target as HTMLElement, a = el.getAnimations().find((x) => (x as CSSAnimation).animationName === e.animationName)
        if (!a || !el.matches('.snackbar, .copy-notice')) return
        a.pause(); a.currentTime = 0; const first = el.getBoundingClientRect().top
        a.finish(); came[el.classList[0]!] = Math.round(first - el.getBoundingClientRect().top) / Math.round(el.offsetHeight)
      })
    })
    await p.locator('[data-thread-row][data-nav]').first().click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Add to Favorites' }).click()
    await p.locator('.snackbar').waitFor()
    await p.locator('.message').last().click({ button: 'right' })
    await p.getByRole('menuitem', { name: /^Copy Text/ }).click()
    await p.locator('.copy-notice').waitFor()
    const came = (name: string) => p.evaluate((name) => (window as unknown as { came: Record<string, number> }).came[name] ?? 0, name)
    await expect.poll(() => came('snackbar')).toBeCloseTo(1, 1)
    await expect.poll(() => came('copy-notice')).toBeCloseTo(-1, 1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!classic)('nothing as wide as a phone has a blurred shadow: WebKit works it out in the first frame of its slide', async () => {
  const p = await f.page('phone', { theme: 'dark' }, { touch: true, ios: true })
  const found: Record<string, string> = {}
  const look = async (where: string) => {
    await p.waitForTimeout(400)
    for (const [what, shadow] of await p.evaluate(() => [...document.querySelectorAll('body *')].flatMap((el) => {
      const r = el.getBoundingClientRect(), shadow = getComputedStyle(el).boxShadow
      if (r.width < innerWidth * 0.95 || r.height < 200 || shadow === 'none') return []
      // Each layer's blur is its third length; an inset one stays inside.
      const large = shadow.split(/,(?![^(]*\))/).filter((layer) => !layer.includes('inset') && parseFloat(layer.match(/-?[\d.]+px/g)?.[2] ?? '0') >= 20)
      return large.length ? [[String(el.className), large.join()]] : []
    }))) found[`${where}: ${what}`] = shadow!
  }
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await look('chat')
    await p.locator('.composer .emoji-button').first().tap()
    await p.locator('.emoji-picker').waitFor()
    await look('emoji')
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await look('list')
    await p.locator('.sidebar .side-title').tap()
    await look('server menu')
    await p.getByRole('menuitem', { name: /^Create Channel$/i }).tap()
    await p.getByRole('dialog', { name: 'Create Channel' }).waitFor()
    await look('dialog')
    await p.getByRole('dialog', { name: 'Create Channel' }).getByRole('button', { name: 'Cancel' }).tap()
    await p.waitForTimeout(500)
    await p.locator('.user-panel-me').tap()
    await look('profile')
    await p.locator('.profile-dock button').tap()
    await look('settings')
    expect(found).toEqual({})
  } finally { await p.context().close() }
}, 60_000)
