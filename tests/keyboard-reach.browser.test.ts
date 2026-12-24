import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, topic: string, source: string, later: string
const words = 'One line\nAnother line'
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Keyboard review' })
  topic = t.id
  source = (await t.send(words)).id
  later = (await t.send('Later row')).id
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const frame = (p: Page) => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
for (const theme of ['vocorum', 'dark']) {
  const open = async (id = topic) => {
    const p = await f.page('desktop', { theme, 'emoji:recent': JSON.stringify(['🎒', '🎯', '🌱']) })
    const posts: string[] = []
    p.on('request', r => {
      if (r.method() === 'POST' && /\/channels\/\d+\/messages$/.test(new URL(r.url()).pathname)) posts.push(r.method())
    })
    await f.go(p, `#/c/${id}`)
    const box = p.locator('.composer textarea').first()
    await box.fill('Keep this')
    const shot = async (scene: string) => {
      await frame(p)
      const dir = process.env['HUB_SCREENSHOTS']
      if (dir) await p.screenshot({ path: `${dir}/${scene}-${theme}.png` })
    }
    return { p, box, posts, shot, row: p.locator(`#m-${source}`) }
  }

  test.skipIf(!behaviour)(`Tab from the page returns to the active split draft and respects its selection ${theme}`, async () => {
    const { p, box, posts, shot } = await open(f.demo.kimaki.id)
    try {
      await p.locator('.thread-card', { hasText: 'Fix footer on short turns' }).first().click()
      const side = p.locator('.split-panel .composer textarea')
      await side.fill('Keep old text')
      await side.evaluate((el: HTMLTextAreaElement) => { el.setSelectionRange(5, 8); el.blur() })
      await p.keyboard.press('Tab')
      await shot('tab')
      expect(await side.evaluate(el => el === document.activeElement)).toBe(true)
      await p.keyboard.insertText('new')
      expect(await side.inputValue()).toBe('Keep new text')
      await p.keyboard.press('Tab')
      expect(await side.evaluate(el => el === document.activeElement)).toBe(false)
      expect(await box.inputValue()).toBe('Keep this')
      expect(posts).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`focused row copy respects native selection and Q preserves the draft ${theme}`, async () => {
    const { p, box, row, posts, shot } = await open()
    try {
      const copies: string[] = []
      await p.exposeFunction('saveCopy', (value: string) => copies.push(value))
      await p.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: (window as unknown as { saveCopy: (value: string) => void }).saveCopy } }))
      await box.selectText()
      await row.focus()
      await row.evaluate(el => {
        const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        for (let n = text.nextNode(); n; n = text.nextNode()) {
          if (!n.textContent?.includes('One line')) continue
          const i = n.textContent.indexOf('One line')
          getSelection()!.setBaseAndExtent(n, i, n, i + 3)
          break
        }
      })
      expect(await p.evaluate(() => getSelection()?.toString())).toBe('One')
      await p.keyboard.press('Control+c')
      expect(copies).toEqual([])
      await p.evaluate(() => getSelection()?.removeAllRanges())
      await p.keyboard.press('Control+c')
      await frame(p)
      expect.soft(copies).toEqual([words])
      await row.click({ button: 'right', position: { x: 320, y: 8 } })
      await p.locator('.sheet').first().waitFor()
      await p.keyboard.press('Control+c')
      await p.keyboard.press('Escape')
      await p.locator('.sheet').waitFor({ state: 'detached' })
      expect.soft(copies).toEqual([words])
      await p.keyboard.press('q')
      await shot('quote')
      expect(await box.inputValue()).toBe('> One line\n> Another line\nKeep this')
      expect(await box.evaluate(el => el === document.activeElement)).toBe(true)
      expect(posts).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`the line of an answered message takes Tab, and Enter goes to that message ${theme}`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: 'Answered far up' }), first = await thread.send('The question')
    for (let i = 0; i < 12; i++) await thread.send(`Between ${i}\nA second line\nA third`)
    const answer = await thread.send({ content: 'The answer', reply: { messageReference: first.id } })
    const { p, box, posts, shot } = await open(thread.id)
    try {
      const line = p.locator(`#m-${answer.id}`).getByRole('button', { name: /The question/ })
      await line.waitFor()
      await p.locator(`#m-${answer.id}`).focus()
      await p.keyboard.press('Tab')
      expect(await line.evaluate(el => el === document.activeElement)).toBe(true)
      await shot('answer-line')
      await p.keyboard.press('Enter')
      await expect.poll(() => p.locator(`#m-${first.id}`).evaluate(el => {
        const row = el.getBoundingClientRect(), pane = el.closest('.chat-history')!.getBoundingClientRect()
        return row.top >= pane.top - 1 && row.bottom <= pane.bottom + 1
      })).toBe(true)
      expect(await box.inputValue()).toBe('Keep this')
      expect(posts).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`Alt+Enter marks the focused row and Shift+PageUp reaches that unread boundary ${theme}`, async () => {
    const { p, box, row, posts, shot } = await open()
    try {
      await row.focus()
      await p.keyboard.press('Alt+Enter')
      await shot('unread')
      const divider = p.locator('.new-divider')
      await divider.waitFor()
      await box.focus()
      await p.keyboard.press('Shift+PageUp')
      await shot('oldest')
      expect(await row.evaluate(el => el.classList.contains('highlight'))).toBe(true)
      expect(await box.inputValue()).toBe('Keep this')
      expect(posts).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`mention navigation skips ordinary unread rows in both directions ${theme}`, async () => {
    const { p, box, posts, shot } = await open(f.demo.kimaki.id)
    try {
      const badge = (id: string) => p.locator(`.sidebar [data-nav="${id}"] .badge`).first()
      await f.demo.thread.send('Plain update')
      await f.demo.website.send(`Next <@${f.owner}>`)
      await badge(f.demo.website.id).waitFor()
      await p.keyboard.press('Control+Shift+Alt+ArrowDown')
      await shot('mention-next')
      const route = () => p.evaluate(() => location.hash)
      expect(await route()).toBe(`#/c/${f.demo.website.id}`)
      await expect.poll(() => box.inputValue()).toBe('')
      await box.fill('Second draft')
      await f.demo.kimaki.send(`Previous <@${f.owner}>`)
      await badge(f.demo.kimaki.id).waitFor()
      await p.keyboard.press('Control+Shift+Alt+ArrowUp')
      await shot('mention-prev')
      expect(await route()).toBe(`#/c/${f.demo.kimaki.id}`)
      await expect.poll(() => box.inputValue()).toBe('Keep this')
      expect(posts).toEqual([])
    } finally { await p.context().close() }
  })

  for (const react of [false, true]) test.skipIf(!behaviour)(`Shift picks keep the ${react ? 'reaction' : 'composer'} picker and its target ${theme}`, async () => {
    const { p, box, posts, shot } = await open()
    // Each theme starts on its own unreacted message in the synthetic hub.
    const row = p.locator(`#m-${theme === 'dark' ? later : source}`)
    try {
      if (react) {
        expect(await row.locator('.reaction.me').count()).toBe(0)
        await row.focus()
        await p.keyboard.press('=')
      } else {
        await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 9))
        await p.keyboard.press('Control+e')
      }
      const picker = p.locator('.emoji-picker')
      const cells = picker.locator('.emoji-cell')
      await cells.first().click({ modifiers: ['Shift'] })
      await shot(react ? 'reaction' : 'insert')
      expect(await picker.count()).toBe(1)
      await cells.nth(1).click({ modifiers: ['Shift'] })
      await cells.nth(2).click()
      await picker.waitFor({ state: 'detached' })
      if (react) {
        await expect.poll(() => row.locator('.reaction.me img').evaluateAll(els => els.map(e => e.getAttribute('alt')).sort()), { timeout: 3000 }).toEqual(['🎒', '🎯', '🌱'].sort())
        expect(await box.inputValue()).toBe('Keep this')
      } else {
        await expect.poll(() => box.inputValue(), { timeout: 3000 }).toBe('Keep 🎒🎯🌱')
        await p.keyboard.press('x')
        expect(await box.inputValue()).toBe('Keep 🎒🎯🌱x')
      }
      expect(posts).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`the existing chat mentions list reaches older and newer mentions by keyboard ${theme}`, async () => {
    const first = await f.demo.thread.send(`<@${f.owner}> Earlier ${theme}`)
    const last = await f.demo.thread.send(`<@${f.owner}> Later ${theme}`)
    await f.hub.search.flush()
    const { p, box, posts, shot } = await open(f.demo.thread.id)
    try {
      for (const [label, id] of [['Earlier', first.id], ['Later', last.id]] as const) {
        const bell = p.getByRole('button', { name: 'Notification Settings', exact: true })
        await bell.focus()
        await p.keyboard.press('Enter')
        const menu = p.getByRole('menuitem', { name: 'Mentions in this chat' })
        await menu.focus()
        await p.keyboard.press('Enter')
        const link = p.locator('.mention-open', { hasText: `${label} ${theme}` })
        await link.waitFor()
        await link.focus()
        await p.keyboard.press('Enter')
        await p.locator(`#m-${id}.highlight`).waitFor()
        await shot(`mention-${label}`)
        if (await link.isVisible()) await p.keyboard.press('Escape')
      }
      expect(await box.inputValue()).toBe('Keep this')
      expect(posts).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`skin tone selection survives reopening and leaves unrelated emoji alone ${theme}`, async () => {
    const { p, box, posts, shot } = await open()
    try {
      const button = p.locator('.composer .emoji-button')
      await button.hover()
      await shot('hover')
      if (process.env['HUB_SCREENSHOTS']) {
        await p.emulateMedia({ reducedMotion: 'no-preference' })
        for (const at of [0, 650, 1200]) {
          await button.evaluate((el, t) => {
            for (const a of el.getAnimations({ subtree: true })) { a.pause(); a.currentTime = t }
          }, at)
          await button.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/face-${at}-${theme}.png` })
        }
        await p.emulateMedia({ reducedMotion: 'reduce' })
      }
      await button.click()
      const picker = p.locator('.emoji-picker')
      const search = picker.locator('input')
      await search.fill('thumbs up')
      await picker.locator('.emoji-cell[aria-label="thumbs up"]').first().waitFor()
      await shot('tone')
      const tone = picker.getByRole('button', { name: 'Skin tone' })
      expect(await tone.count()).toBe(1)
      await tone.click()
      await shot('tone-options')
      await p.getByText('Medium-dark', { exact: true }).click()
      await picker.locator('.emoji-cell img[alt="👍🏾"]').first().click()
      await expect.poll(() => box.inputValue()).toBe('Keep this👍🏾')
      await p.keyboard.press('Control+e')
      await search.fill('thumbs up')
      await picker.locator('.emoji-cell img[alt="👍🏾"]').first().waitFor()
      await search.fill('backpack')
      await picker.locator('.emoji-cell img[alt="🎒"]').first().click()
      await expect.poll(() => box.inputValue()).toBe('Keep this👍🏾🎒')
      expect(posts).toEqual([])
    } finally { await p.context().close() }
  })
}
