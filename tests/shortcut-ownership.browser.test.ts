// Test the key's effect on both the foreground control and the draft under it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import sharp from 'sharp'
import { appKeyboard, behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, topic: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Review changes' })
  topic = t.id
  const files = []
  for (const background of ['#467799', '#884477', '#337755']) {
    files.push({ name: `card-${files.length}.png`, attachment: await sharp({ create: { width: 240, height: 180, channels: 3, background } }).png().toBuffer() })
  }
  await t.send({ content: 'Three cards', files })
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const focused = (el: Locator) => el.evaluate(n => n === document.activeElement)
const layers = (p: Page) => p.evaluate(() => history.state?.layers?.length ?? 0)
const frames = (p: Page) => p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
const draft = 'Private draft'
const composition = (field: Locator, key: string, init: Pick<KeyboardEventInit, 'ctrlKey' | 'keyCode' | 'isComposing'> = {}) => field.evaluate((el, args) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, isComposing: true, ...args })), { key, ...init })

for (const theme of ['vocorum', 'dark']) {
  const shot = async (p: Page, name: string) => {
    const dir = process.env['HUB_SCREENSHOTS']
    if (dir) await p.screenshot({ path: `${dir}/${name}-${theme}.png` })
  }
  const open = async (size?: { width: number; height: number }) => {
    const p = await f.page(size ?? 'desktop', { theme }, size ? { ios: true, touch: true } : { windows: true })
    const posts: string[] = []
    p.on('request', r => {
      if (r.method() === 'POST' && /\/client\/channels\/\d+\/messages$/.test(new URL(r.url()).pathname)) posts.push(new URL(r.url()).pathname)
    })
    await f.go(p, `#/c/${topic}`)
    const box = p.locator('.composer textarea').first()
    await box.click()
    await box.fill(draft)
    return { p, box, posts }
  }

  for (const key of ['Space', 'Enter']) test.skipIf(!behaviour)(`Add opened by a key owns ${key} with an attachment ${theme}`, async () => {
    const { p, box, posts } = await open()
    try {
      await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'kept.txt', mimeType: 'text/plain', buffer: Buffer.from('Keep these bytes') })
      const tile = p.locator('.upload-tile[aria-label="kept.txt"]')
      await tile.waitFor()
      await box.click()
      const choosers: boolean[] = []
      p.on('filechooser', chooser => choosers.push(chooser.isMultiple()))
      await p.getByRole('button', { name: 'Add to message' }).first().press('Enter')
      const action = p.getByRole('menuitem', { name: 'Upload a File', exact: true })
      await action.waitFor()
      await frames(p)
      expect.soft(await focused(action)).toBe(true)
      await p.keyboard.press(key)
      await frames(p)
      await shot(p, `add-${key}`)
      expect.soft(posts).toEqual([])
      expect.soft(await box.inputValue()).toBe(draft)
      expect.soft(await tile.count()).toBe(1)
      await expect.poll(() => choosers.length, { timeout: 2000 }).toBe(1)
      await p.locator('.sheet').waitFor({ state: 'detached' })
      expect(await focused(p.getByRole('button', { name: 'Add to message' }))).toBe(true)
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`message menu owns the keys while the row keeps focus ${theme}`, async () => {
    const { p, box, posts } = await open()
    try {
      const row = p.locator('.messages .message', { hasText: 'Three cards' }).first()
      await row.click({ button: 'right', position: { x: 350, y: 8 } })
      const menu = p.locator('.sheet').first()
      await menu.waitFor()
      expect(await focused(row)).toBe(true)
      await p.keyboard.press('r')
      await p.keyboard.press('Space')
      await p.keyboard.press('Shift+Enter')
      await shot(p, 'row-menu')
      expect.soft(await p.getByText('Replying to').count()).toBe(0)
      expect.soft(await box.inputValue()).toBe(draft)
      await p.keyboard.press('ArrowDown')
      expect(await menu.locator('.sheet-item:focus').count()).toBe(1)
      await p.keyboard.press('Escape')
      await menu.waitFor({ state: 'detached' })
      expect(await focused(row)).toBe(true)
      await p.keyboard.press('r')
      await p.getByText('Replying to').waitFor()
      expect(posts).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`an IME owns its confirmation, Escape and chords before the composer and switcher ${theme}`, async () => {
    const { p, box, posts } = await open()
    try {
      const search = p.locator('.switcher input')
      expect.soft(await composition(box, 'k', { ctrlKey: true })).toBe(true)
      await frames(p)
      expect.soft(await search.count()).toBe(0)
      if (await search.count()) await p.keyboard.press('Escape')
      // Some engines clear isComposing on the confirming key, but still report 229.
      expect.soft(await composition(box, 'Enter', { isComposing: false, keyCode: 229 })).toBe(true)
      await frames(p)
      await shot(p, 'ime-confirm')
      expect.soft(posts).toEqual([])
      expect.soft(await box.inputValue()).toBe(draft)
      await p.keyboard.press('Control+k')
      await search.fill('Review')
      await p.keyboard.press('Space')
      expect(await search.inputValue()).toBe('Review ')
      for (const key of ['ArrowDown', 'Enter', 'Escape']) expect(await composition(search, key)).toBe(true)
      expect.soft(await composition(search, 'Escape', { isComposing: false, keyCode: 229 })).toBe(true)
      await frames(p)
      await shot(p, 'ime-switcher')
      expect(await search.count()).toBe(1)
      await p.keyboard.press('Escape')
      await search.waitFor({ state: 'detached' })
      expect(await focused(box)).toBe(true)
      expect(await box.inputValue()).toBe(draft)
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`quick switcher on the first route takes Back and keeps shortcuts off the draft ${theme}`, async () => {
    const { p, box, posts } = await open()
    try {
      await p.keyboard.press('Control+k')
      const search = p.locator('.switcher input')
      await search.fill('Review')
      await expect.poll(() => layers(p)).toBe(1)
      await p.keyboard.press('Control+Shift+u')
      await frames(p)
      await shot(p, 'switcher-add')
      expect.soft(await p.locator('.sheet').count()).toBe(0)
      if (await p.locator('.sheet').count()) {
        await p.keyboard.press('Escape')
        await expect.poll(() => layers(p)).toBe(1)
      }
      await p.keyboard.press('Alt+ArrowLeft')
      await frames(p)
      await shot(p, 'switcher-back')
      await expect.poll(() => search.count(), { timeout: 2000 }).toBe(0)
      expect(await focused(box)).toBe(true)
      expect(await box.inputValue()).toBe(draft)
      expect(await p.evaluate(() => location.hash)).toBe(`#/c/${topic}`)
      expect(posts).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`Space steps one attachment, history closes only the preview ${theme}`, async () => {
    const { p, box, posts } = await open()
    try {
      const tiles = p.locator('.mosaic-3 .media-open')
      await tiles.first().focus()
      await p.keyboard.press('Enter')
      const preview = p.locator('.lightbox')
      await preview.getByRole('button', { name: 'Next' }).focus()
      await p.keyboard.press('Space')
      expect(await preview.getAttribute('aria-label')).toBe('card-1.png')
      await p.keyboard.press('ArrowRight')
      expect(await preview.getAttribute('aria-label')).toBe('card-2.png')
      await p.keyboard.press('Alt+ArrowLeft')
      await frames(p)
      await shot(p, 'preview-back')
      await expect.poll(() => preview.count(), { timeout: 2000 }).toBe(0)
      expect(await focused(tiles.first())).toBe(true)
      expect(await box.inputValue()).toBe(draft)
      expect(await p.evaluate(() => location.hash)).toBe(`#/c/${topic}`)
      expect(posts).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`switcher Return, Back and Forward preserve separate drafts and the original attachment ${theme}`, async () => {
    const { p, box, posts } = await open()
    try {
      await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'only-here.txt', mimeType: 'text/plain', buffer: Buffer.from('Original attachment') })
      const file = p.locator('.upload-tile[aria-label="only-here.txt"]')
      await file.waitFor()
      await box.focus()
      await p.keyboard.press('Control+k')
      await p.locator('.switcher input').fill('website')
      await p.locator('.switcher-item.picked', { hasText: 'website' }).waitFor()
      await p.keyboard.press('Enter')
      await expect.poll(() => box.inputValue(), { timeout: 2500 }).toBe('')
      expect(await file.count()).toBe(0)
      await box.fill('Second draft')
      await p.getByRole('button', { name: 'Add to message' }).first().press('Enter')
      await p.getByRole('menuitem', { name: 'Upload a File', exact: true }).waitFor()
      await p.keyboard.press('Control+[')
      await p.locator('.sheet').waitFor({ state: 'detached' })
      await expect.poll(() => layers(p)).toBe(0)
      expect(await box.inputValue()).toBe('Second draft')
      await p.keyboard.press('Alt+ArrowLeft')
      await expect.poll(() => box.inputValue(), { timeout: 2500 }).toBe(draft)
      expect(await file.count()).toBe(1)
      await p.keyboard.press('Alt+ArrowRight')
      await expect.poll(() => box.inputValue(), { timeout: 2500 }).toBe('Second draft')
      expect(await file.count()).toBe(0)
      expect(posts).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`Escape dismisses the composer choice before the pins panel ${theme}`, async () => {
    const { p, box, posts } = await open()
    try {
      await p.keyboard.press('Control+p')
      const panel = p.locator('.side-panel')
      await panel.waitFor()
      await box.fill('@')
      const choices = p.locator('.palette.suggest')
      await choices.waitFor()
      await p.keyboard.press('Escape')
      await choices.waitFor({ state: 'detached' })
      await frames(p)
      await shot(p, 'choice-escape')
      expect(await panel.count()).toBe(1)
      expect(await focused(box)).toBe(true)
      await p.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
      expect(await box.inputValue()).toBe('@')
      expect(posts).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`Escape cancels a reply before closing the open panel ${theme}`, async () => {
    const { p, box, posts } = await open()
    try {
      await p.keyboard.press('Control+p')
      const panel = p.locator('.side-panel')
      await panel.waitFor()
      await p.locator('.messages .message', { hasText: 'Three cards' }).first().focus()
      await p.keyboard.press('r')
      const reply = p.getByRole('button', { name: 'Cancel reply' })
      await reply.waitFor()
      await box.focus()
      await p.keyboard.press('Escape')
      await reply.waitFor({ state: 'detached' })
      await frames(p)
      await shot(p, 'reply-escape')
      expect(await panel.count()).toBe(1)
      expect(await box.inputValue()).toBe(draft)
      await p.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
      expect(posts).toEqual([])
    } finally { await p.context().close() }
  })

  for (const size of [{ width: 834, height: 1194 }, { width: 1180, height: 820 }]) {
    test.skipIf(!behaviour)(`raw bar clears typing without changing hardware Return across a switch ${theme} ${size.width}`, async () => {
      const { p, box, posts } = await open(size)
      try {
        const room = () => box.evaluate(el => Math.round(innerHeight - el.getBoundingClientRect().bottom))
        const bar = () => p.evaluate(() => {
          // Keyboard.swift reports the hardware shortcut bar as cover only.
          const root = document.documentElement
          root.style.setProperty('--kb-height', '0px')
          root.style.setProperty('--kb-cover', '64px')
          root.dataset.kb = 'closed'
          window.dispatchEvent(new Event('vocorum:viewport'))
        })
        await appKeyboard(p, 328)
        await expect.poll(room).toBeGreaterThanOrEqual(328)
        await p.keyboard.press('Enter')
        await p.keyboard.insertText('Second')
        expect(await box.inputValue()).toBe(`${draft}\nSecond`)
        await bar()
        await p.keyboard.press('Shift+Enter')
        await p.keyboard.insertText('Third')
        await frames(p)
        await shot(p, `bar-${size.width}`)
        expect.soft(await room()).toBeGreaterThanOrEqual(64)
        expect(await box.inputValue()).toBe(`${draft}\nSecond\nThird`)
        expect(await p.evaluate(() => localStorage.getItem(`vocorum.keyboard-height.${innerWidth}`))).toBe('328')
        expect(posts).toEqual([])
        await p.evaluate(id => { location.hash = `#/c/${id}` }, f.demo.website.id)
        await expect.poll(() => box.inputValue()).toBe('')
        await box.fill('Only this one')
        await frames(p)
        expect.soft(await room()).toBeGreaterThanOrEqual(64)
        await p.keyboard.press('Enter')
        await expect.poll(() => posts).toEqual([`/client/channels/${f.demo.website.id}/messages`])
        await appKeyboard(p, 0)
        await p.evaluate(id => { location.hash = `#/c/${id}` }, topic)
        await expect.poll(() => box.inputValue()).toBe(`${draft}\nSecond\nThird`)
        await expect.poll(room).toBeLessThan(64)
        expect(await p.evaluate(() => scrollY)).toBe(0)
        expect(posts).toHaveLength(1)
      } finally { await p.context().close() }
    })
  }
}
