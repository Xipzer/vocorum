// Synthetic history and live replacements. Even a very long message is a read,
// not a send. All media, clipboard, share and file intake stay in this fixture.
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold, type Size } from './fold-kit.ts'
import { KEEP_OUTSIDE } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 90_000)
afterAll(async () => { if (f) await f.stop() })
const tablet = { width: 834, height: 1194 }
const draft = 'Still typing 🎒\n  keep this line'
const destination = 'https://target.invalid/path?q=one#here'
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#198974"/><circle fill="white" cx="160" cy="90" r="50"/></svg>'

async function scene(theme: string, size: Size, content: string, extra: Record<string, unknown> = {}) {
  const thread = await f.demo.kimaki.threads.create({ name: 'Mixed history' })
  const { id } = await thread.send('Example')
  const p = await f.page(size, { theme }, { ios: size !== 'desktop', touch: size !== 'desktop' })
  const row = p.locator(`#m-${id}`), box = p.locator('.composer textarea').first()
  const errors: string[] = []
  p.on('pageerror', e => errors.push(e.message))
  p.on('console', m => { if (m.type() === 'error' && /RangeError|Invalid time value/.test(m.text())) errors.push(m.text().slice(0, 120)) })
  await p.context().route(u => u.origin !== f.origin && /^https?:/.test(u.protocol), r => r.abort())
  await p.route('**/client/uploads**', r => r.abort())
  await p.route('**/client/emojis/*', r => r.request().url().endsWith('/101') ? r.fulfill({ contentType: 'image/svg+xml', body: svg }) : r.abort())
  await p.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s: string) => { document.documentElement.dataset.written = s } } })
    Object.defineProperty(navigator, 'share', { configurable: true, value: async ({ url }: ShareData) => { document.documentElement.dataset.shared = url } })
  })
  await p.addInitScript(KEEP_OUTSIDE)
  let message: Record<string, unknown>
  // The test hub's Secure cookie doesn't ride WebKit's plain localhost
  // socket. Deliver the same synthetic update frame over its local route.
  let frame: ((data: unknown) => void) | undefined
  if (engine === 'webkit') await p.routeWebSocket('**/client/events', ws => {
    frame = data => ws.send(JSON.stringify({ t: 'MESSAGE_UPDATE', d: data }))
  })
  await p.route(`**/client/channels/${thread.id}/messages?*`, async r => {
    const json = await (await r.fetch()).json()
    for (const m of json.messages) if (m.id === id) message = Object.assign(m, { content }, extra)
    await r.fulfill({ json })
  })
  const show = async () => {
    await f.go(p, `#/c/${thread.id}`)
    await row.waitFor()
    await box.fill(draft)
    await box.blur()
  }
  const edit = async (patch: Record<string, unknown>) => {
    message = { ...message, ...patch, edited_timestamp: new Date().toISOString() }
    if (engine === 'webkit') {
      await expect.poll(() => typeof frame).toBe('function')
      return frame!(message)
    }
    f.hub.events.send('MESSAGE_UPDATE', message, { channelId: thread.id })
    await f.hub.events.flush()
  }
  const shot = async (name: string) => {
    const dir = process.env['HUB_SCREENSHOTS']
    if (dir) await p.screenshot({ path: path.join(dir, `${name}-${theme}-${p.viewportSize()!.width}.png`), animations: 'disabled' })
  }
  return { p, row, box, show, edit, errors, shot }
}

const point = (loc: Locator) => loc.evaluate(el => {
  const r = el.getClientRects()[0]!
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
})

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!behaviour)(`timestamps outside the date range stay literal in live rows and previews (${theme})`, async () => {
    const { p, row, box, show, edit, errors, shot } = await scene(theme, 'phone', 'Initial text')
    try {
      await show()
      const bad = '<t:8640000000002:R>'
      await edit({ content: `# First line\n> ${bad}\n- **Next** <t:0:D>\n-# Still here` })
      await expect.poll(async () => errors.length > 0 || !(await row.count()) || (await row.textContent({ timeout: 500 }).catch(() => ''))?.includes(bad)).toBe(true)
      await shot('timestamp')
      expect(errors).toEqual([])
      expect(await row.locator('blockquote').innerText()).toContain(bad)
      expect(await row.locator('li strong').innerText()).toBe('Next')
      expect(await row.locator('time.timestamp-mention').getAttribute('datetime')).toBe('1970-01-01T00:00:00.000Z')
      expect(await box.inputValue()).toBe(draft)
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`long mixed prose preserves literal code, emoji and mentions across layout cuts (${theme})`, async () => {
    const code = `try https://not-a-link.invalid and <@${f.owner}>`
    const run = 'x'.repeat(63) + '𐐀' + 'x'.repeat(140)
    const { p, show, row, edit, box, shot } = await scene(theme, tablet, 'word '.repeat(1598) + `\`${code}\` **end** <@${f.owner}> ${run}`)
    try {
      await show()
      await shot('long-code')
      expect.soft(await row.locator('.markdown code').allTextContents()).toEqual([code])
      expect.soft(await row.locator('.markdown a').count()).toBe(0)
      expect.soft(await row.locator('.markdown .mention').count()).toBe(1)
      expect(await row.locator('.markdown strong').innerText()).toBe('end')
      expect.soft(await row.locator('.markdown').evaluate(el => Array.from(el.querySelectorAll('wbr')).some(w => /[\ud800-\udbff]$/.test(w.previousSibling?.textContent ?? '')))).toBe(false)
      await edit({ content: 'x'.repeat(7999) + '🎒 final' })
      await row.getByText(/final/).first().waitFor()
      await shot('long-emoji')
      expect(await row.locator('img[alt="🎒"]').count()).toBe(1)
      expect(await box.inputValue()).toBe(draft)
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`one long protected span cannot turn into active destinations (${theme})`, async () => {
    const inside = 'line '.repeat(3350) + `${destination} <@${f.owner}>`
    const { p, row, box, show, shot } = await scene(theme, 'phone', `Read \`${inside}\` and **finish**`)
    try {
      await show()
      await shot('large-span')
      expect.soft(await row.locator('.markdown a, .markdown .mention').count()).toBe(0)
      expect.soft(await row.locator('.markdown code').evaluateAll(els => els.map(el => el.textContent?.length))).toEqual([inside.length])
      expect(await row.locator('.markdown strong').innerText()).toBe('finish')
      expect(await box.inputValue()).toBe(draft)
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`an emphasis run around a mention survives a layout cut (${theme})`, async () => {
    const { p, row, show, box, shot } = await scene(theme, 'phone', 'word '.repeat(1598) + `**read <@${f.owner}> and _check_**`)
    try {
      await show()
      await shot('emphasis')
      expect(await row.locator('.markdown strong .mention').count()).toBe(1)
      expect(await row.locator('.markdown strong em').innerText()).toBe('check')
      expect(await box.inputValue()).toBe(draft)
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`copy selection matches keyboard copy including custom and Unicode emoji (${theme})`, async () => {
    const { p, show, row, box, shot } = await scene(theme, 'desktop', `**Selected** 🎒 <:leaf:101> <@${f.owner}>\nnext line <:lost:102>`)
    try {
      await show()
      const md = row.locator('.markdown').first()
      await expect.poll(() => md.textContent()).toContain(':lost:')
      const clipboard = await md.evaluate(el => {
        const range = document.createRange(), sel = getSelection()!
        range.selectNodeContents(el)
        sel.removeAllRanges(); sel.addRange(range)
        const data = new DataTransfer()
        document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, cancelable: true }))
        return data.getData('text/plain')
      })
      expect(clipboard).toMatch(/^Selected 🎒 :leaf: @.+\nnext line :lost:$/)
      const { x, y } = await point(md.locator('strong'))
      await p.mouse.click(x, y, { button: 'right' })
      await p.getByRole('menuitem', { name: 'Copy Selection' }).click()
      await shot('selection')
      // A menu's action runs once its history entry has gone (Sheet.tsx `finish`), a turn after the
      // click: read at once, WebKit had often not written yet (`undefined`).
      await expect.poll(() => p.evaluate(() => document.documentElement.dataset.written)).toBe(clipboard)
      expect(await box.inputValue()).toBe(draft)
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`formatted link labels have one destination for copy, share and open (${theme})`, async () => {
    const label = `**https://label.invalid** <@${f.owner}> <#${f.demo.website.id}>`
    const { p, row, show, box, shot } = await scene(theme, 'desktop', `[${label}](${destination})`)
    try {
      await show()
      const md = row.locator('.markdown').first()
      expect.soft(await md.locator('a a, a [role=button]').count()).toBe(0)
      const text = md.locator('strong')
      for (const [action, result] of [['Copy Link', 'written'], ['Share link', 'shared'], ['Open Link', 'opened']] as const) {
        await text.click({ button: 'right' })
        if (result === 'written') await shot('label')
        await p.getByRole('menuitem', { name: action, exact: true }).click()
        await expect.poll(() => p.evaluate(key => key === 'opened' ? (window as unknown as { opened: string[] }).opened[0] : document.documentElement.dataset[key], result), { message: action }).toBe(destination)
        await p.locator('.sheet').first().waitFor({ state: 'hidden' })
      }
      expect(await box.inputValue()).toBe(draft)
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour)(`Add cannot convert a stale draft after a late text change (${theme})`, async () => {
    const { p, show, box, shot } = await scene(theme, 'desktop', 'Text example')
    try {
      await show()
      const context = await box.evaluate(el => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
      expect(context).toBe(true)
      await p.locator('.composer .attach').click()
      const convert = p.getByRole('menuitem', { name: 'Upload your message as a file' })
      await convert.waitFor()
      // A late replacement (for example a spelling correction) does not click outside the menu.
      const next = draft + ' corrected'
      await box.evaluate((el, next) => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, next)
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' }))
      }, next)
      expect(await box.inputValue()).toBe(next)
      await convert.click()
      await shot('changed-draft')
      expect.soft(await box.inputValue()).toBe(next)
      expect.soft(await p.locator('.composer-box .upload-tile').count()).toBe(0)
      await p.reload()
      await p.locator('.message .markdown').first().waitFor()
      expect(await box.inputValue()).toBe(next)
      // A cached row can appear before the reload's background history refresh.
      await p.unrouteAll({ behavior: 'wait' })
    } finally { await p.context().close() }
  })
}

function touch(p: Page) {
  const c = p.context().newCDPSession(p)
  return async (type: 'touchStart' | 'touchMove' | 'touchEnd', ...touchPoints: Array<{ x: number; y: number }>) =>
    (await c).send('Input.dispatchTouchEvent', { type, touchPoints })
}

const asset = (id: number, filename: string) => ({ id: String(id), filename, url: `/attachments/${id}/${filename}`, width: 1200, height: 675, size: 1024, content_type: filename.endsWith('webm') ? 'video/webm' : 'image/png' })

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!behaviour)(`archive: missing and expired images keep their message; replacing a file retires pending exports (${theme})`, async () => {
    const old = asset(70, 'first.png'), next = asset(71, 'second.png')
    const { p, row, box, show, edit, shot, errors } = await scene(theme, 'phone', 'Keep this historical text', { attachments: [{ ...old, missing: true }] })
    const downloads: string[] = []
    p.on('download', file => downloads.push(file.suggestedFilename()))
    try {
      const other = 'Unrelated draft\n  keep my space'
      await f.go(p, `#/c/${f.demo.thread.id}`); await box.fill(other); await box.blur()
      await p.route('**/attachments/**', route => route.fulfill({ contentType: 'image/svg+xml', body: svg }))
      await show()
      await row.locator('.missing-file').waitFor()
      expect(await row.locator('[download], .media-open').count()).toBe(0)
      await shot('archive-missing')
      await edit({ attachments: [old] })
      await row.locator('.media-open').tap()
      const download = p.locator('.lightbox-bar [download]')
      const exportState = await p.evaluateHandle(() => {
        const original = window.fetch
        const state = { code: 410, requested: 0, completed: 0, shares: [] as string[], release: () => {} }
        const gate = new Promise<void>(done => { state.release = done })
        window.fetch = async (...args) => {
          // The file itself. Its small picture (?width=) the page may fetch by itself at any idle moment, to keep it.
          if (!/\/attachments\/70\/(?!.*[?&]width=)/.test(String(args[0]))) return original(...args)
          state.requested++
          if (state.code !== 200) return new Response('Unavailable', { status: state.code })
          await gate
          state.completed++
          return new Response('previous original', { headers: { 'content-type': 'image/png' } })
        }
        Object.defineProperty(navigator, 'canShare', { value: () => true })
        Object.defineProperty(navigator, 'share', { configurable: true, value: async ({ files }: ShareData) => { state.shares.push(files![0]!.name) } })
        return state
      })
      for (const [i, code] of [410, 403].entries()) {
        await exportState.evaluate((s, code) => { s.code = code }, code)
        await download.tap()
        // The notice of the one before may still stand: each is asked for before the next is pressed.
        await expect.poll(() => exportState.evaluate(s => s.requested)).toBe(i + 1)
        await p.locator('.copy-notice[role=alert]').waitFor()
        await shot(`archive-${code}`)
        expect(await exportState.evaluate(s => s.shares)).toHaveLength(0)
        expect(await p.locator('.copy-notice[role=status]').count()).toBe(0)
      }
      await exportState.evaluate(s => { s.code = 200 })
      await download.tap(); await p.waitForFunction(s => s.requested === 3, exportState)
      await edit({ attachments: [next] })
      await row.locator('[data-picture*="second.png"]').waitFor()
      await exportState.evaluate(s => s.release())
      await p.waitForFunction(s => s.completed === 1, exportState)
      await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      await shot('archive-newer')
      expect.soft(await exportState.evaluate(s => s.shares)).toEqual([])
      expect.soft(await p.locator('.lightbox, .media-export').count()).toBe(0)
      if (await download.count()) { await p.keyboard.press('Escape'); await download.waitFor({ state: 'detached' }) }
      await row.locator('.media-open').tap()
      expect(await download.getAttribute('download')).toBe('second.png')
      await download.tap()
      await expect.poll(() => exportState.evaluate(s => s.shares)).toContain('second.png')
      expect.soft(await exportState.evaluate(s => s.shares)).toEqual(['second.png'])
      await p.keyboard.press('Escape'); await download.waitFor({ state: 'detached' })
      expect(await row.innerText()).toContain('Keep this historical text')
      expect(await box.inputValue()).toBe(draft)
      await f.go(p, `#/c/${f.demo.thread.id}`)
      expect(await box.inputValue()).toBe(other)
      expect(downloads).toEqual([])
      expect(errors).toEqual([])
    } finally { await p.context().close() }
  })

  test.skipIf(!behaviour || engine !== 'chromium')(`archive: a permission refresh that keeps access keeps an open viewer and its copy prompt; a replacement closes them (${theme})`, async () => {
    const { p, row, box, show, shot, edit } = await scene(theme, tablet, 'Keep the caption', { attachments: [asset(72, 'held.png')] })
    try {
      await p.route('**/attachments/**', route => route.fulfill({ contentType: 'image/svg+xml', body: svg }))
      await show()
      await row.locator('.media-open').tap()
      await p.evaluate(() => {
        Object.defineProperty(navigator, 'canShare', { value: () => true })
        Object.defineProperty(navigator, 'share', { value: async () => { document.documentElement.dataset.shared = 'unexpected' } })
      })
      const offer = async () => {
        await p.locator('.lightbox-stage img').click({ button: 'right' })
        await p.locator('.sheet-item').filter({ hasText: 'Copy Image' }).tap()
        await p.getByRole('button', { name: 'Open Share Sheet' }).waitFor()
      }
      await offer()
      // An access check that keeps access: what was open stays open (only a settled loss retires it).
      const refreshed = p.waitForResponse(r => new URL(r.url()).pathname === '/client/state')
      f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.thread.guildId }); await f.hub.events.flush()
      await refreshed
      await p.waitForTimeout(300)
      await shot('archive-access')
      expect(await p.locator('.media-export').count()).toBe(1)
      expect(await p.locator('.lightbox').count()).toBe(1)
      // A replacement retires the viewer's pending copy prompt.
      await edit({ attachments: [asset(73, 'new.png')] })
      await row.locator('[data-picture*="new.png"]').waitFor()
      await shot('archive-retired-prompt')
      expect.soft(await p.locator('.media-export').count()).toBe(0)
      if (await p.locator('.media-export').count()) {
        await p.keyboard.press('Escape'); await p.locator('.media-export').waitFor({ state: 'detached' })
      }
      if (await p.locator('.lightbox').count()) {
        await p.keyboard.press('Escape'); await p.locator('.lightbox').waitFor({ state: 'detached' })
      }
      expect(await row.innerText()).toContain('Keep the caption')
      expect(await box.inputValue()).toBe(draft)
      expect(await p.evaluate(() => document.documentElement.dataset.shared)).toBeUndefined()
    } finally { await p.context().close() }
  })
}

for (const theme of ['vocorum', 'dark']) {
  for (const size of ['phone', tablet] as const) {
    test.skipIf(!behaviour || engine !== 'chromium')(`expanding a playing clip leaves only the viewer playing: ${theme} ${size === 'phone' ? 'phone' : 'tablet'}`, async ctx => {
      let clip: Buffer
      try {
        clip = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10', '-t', '6', '-c:v', 'libvpx', '-threads', '1', '-f', 'webm', 'pipe:1'])
      } catch { return ctx.skip() }
      const { p, show, row, box, shot, edit } = await scene(theme, size, 'Watch', { attachments: [asset(20, 'clip.webm')] })
      try {
        await p.route('**/attachments/**', r => r.request().url().includes('poster=1') ? r.fulfill({ contentType: 'image/svg+xml', body: svg }) : r.fulfill({ contentType: 'video/webm', body: clip }))
        await show()
        const video = row.locator('video[src]')
        await video.evaluate(el => (el as HTMLVideoElement).play())
        const playing = (loc: Locator) => loc.evaluate(el => !(el as HTMLVideoElement).paused && (el as HTMLVideoElement).currentTime > 0.2)
        await expect.poll(() => playing(video)).toBe(true)
        await row.getByLabel('Open full screen').tap()
        await expect.poll(() => playing(p.locator('.lightbox-stage video'))).toBe(true)
        await shot('playing')
        // The row lets its player go while the viewer has the clip (Media.tsx): no decoder, no src.
        expect(await playing(row.locator('video'))).toBe(false)
        expect(await row.locator('video[src]').count()).toBe(0)
        await p.keyboard.press('Escape')
        await p.locator('.lightbox').waitFor({ state: 'detached' })
        await row.getByLabel('Open full screen').tap()
        await expect.poll(() => playing(p.locator('.lightbox-stage video'))).toBe(true)
        const old = await p.locator('.lightbox-stage video').elementHandle()
        await edit({ attachments: [asset(21, 'SPOILER_new.webm')] })
        await row.getByLabel('Show spoiler').waitFor()
        await shot('archive-video-replaced')
        expect.soft(await p.locator('.lightbox').count()).toBe(0)
        expect.soft(await old!.evaluate(el => (el as HTMLVideoElement).paused)).toBe(true)
        expect(await row.locator('video').count(), 'covered: its still, no player').toBe(0)
        expect(await row.innerText()).toContain('Watch')
        expect(await box.inputValue()).toBe(draft)
      } finally { await p.context().close() }
    })

    test.skipIf(!behaviour || engine !== 'chromium')(`a hold belongs to the apparent link or player, never its message: ${theme} ${size === 'phone' ? 'phone' : 'tablet'}`, async () => {
      const { p, show, row, shot, box } = await scene(theme, size, `[**https://label.invalid**](${destination})`, { attachments: [asset(20, 'clip.webm')] })
      try {
        await p.route('**/attachments/**', r => r.fulfill({ contentType: 'image/svg+xml', body: svg }))
        await show()
        const send = touch(p)
        await send('touchStart', await point(row.locator('.markdown strong')))
        await p.getByText('Copy Link', { exact: true }).waitFor()
        await send('touchEnd')
        await shot('held-label')
        await p.getByText('Copy Link', { exact: true }).click()
        await expect.poll(() => p.evaluate(() => document.documentElement.dataset.written)).toBe(destination)
        await p.locator('.sheet').first().waitFor({ state: 'hidden' })
        await send('touchStart', await point(row.locator('video')))
        await p.waitForTimeout(620)
        await send('touchEnd')
        await shot('held-player')
        expect(await p.locator('.sheet').count()).toBe(0)
        expect(await box.inputValue()).toBe(draft)
      } finally { await p.context().close() }
    })

    test.skipIf(!behaviour || engine !== 'chromium')(`held paragraph crossing a mention and Add release: ${theme} ${size === 'phone' ? 'phone' : 'tablet'}`, async () => {
      const { p, show, row, box, shot } = await scene(theme, size, `**Check** <@${f.owner}> in this paragraph.\nThen come back to the same line.`)
      try {
        await show()
        expect(await row.evaluate(el => el.classList.contains('mentioned'))).toBe(true)
        // It stands still first: a message comes in by a move.
        let before = await point(row.locator('strong'))
        await expect.poll(async () => { const was = before; await p.waitForTimeout(100); before = await point(row.locator('strong')); return before.y - was.y }).toBe(0)
        const start = before, pill = await point(row.locator('.markdown .mention'))
        const send = touch(p)
        await send('touchStart', start)
        await send('touchMove', pill)
        await p.waitForTimeout(600)
        await send('touchMove', start)
        await send('touchEnd')
        expect(await p.locator('.sheet, .profile-card, .reaction').count()).toBe(0)
        expect(await p.evaluate(() => getSelection()?.toString())).toBe('')
        await send('touchStart', pill)
        await p.locator('.sheet').first().waitFor()
        await send('touchMove', start)
        await send('touchEnd')
        await shot('held-mention')
        expect(await p.locator('.sheet').count()).toBe(1)
        await p.keyboard.press('Escape')
        await p.locator('.sheet').first().waitFor({ state: 'hidden' })
        expect(await point(row.locator('strong'))).toEqual(start)
        expect(await row.locator('.reaction').count()).toBe(0)
        const add = p.locator('.composer .attach')
        await send('touchStart', await point(add))
        await p.waitForTimeout(610)
        await send('touchEnd')
        await expect.poll(() => add.getAttribute('aria-expanded')).toBe('true')
        await shot('held-add')
        await add.tap()
        expect(await box.inputValue()).toBe(draft)
      } finally { await p.context().close() }
    })

    test.skipIf(!behaviour)(`a spoiler owns the reveal; a changed emoji and spoiler start fresh: ${theme} ${size === 'phone' ? 'phone' : 'tablet'}`, async () => {
      const { p, row, box, edit, show, shot } = await scene(theme, size, `Missing <:lost:102>\n||[Hidden](${destination}) <@${f.owner}> 🎒||`, {
        sticker_items: [{ id: '7001', name: 'Water', format_type: 1 }, { id: '7002', name: 'Wave', format_type: 3 }],
      })
      try {
        await p.addInitScript(() => document.addEventListener('click', e => {
          if ((e.target as Element).closest('.markdown a')) { e.preventDefault(); document.documentElement.dataset.followed = 'yes' }
        }, true))
        await show()
        await expect.poll(() => row.locator('.sticker.missing').allInnerTexts()).toEqual(['Water', 'Wave'])
        await expect.poll(() => row.textContent()).toContain(':lost:')
        const spoiler = row.locator('.markdown .spoiler')
        await shot('spoiler')
        expect.soft(await spoiler.locator('a:visible, img:visible, [role=button]:visible').count()).toBe(0)
        const at = await point(spoiler)
        await p.touchscreen.tap(at.x - 22, at.y)
        expect.soft(await p.evaluate(() => document.documentElement.dataset.followed)).toBeUndefined()
        expect(await spoiler.locator('a:visible').count()).toBe(1)
        await edit({ content: 'Available <:leaf:101>\n||different text||' })
        await row.getByText(/Available/).first().waitFor()
        await shot('replacement')
        expect.soft(await row.locator('img[alt=":leaf:"]').count()).toBe(1)
        expect.soft(await spoiler.evaluate(el => el.classList.contains('shown'))).toBe(false)
        await spoiler.evaluate(el => { (el as HTMLElement).click(); (el as HTMLElement).click() })
        await p.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)))
        expect(await row.locator('.reaction').count()).toBe(0)
        expect(await box.inputValue()).toBe(draft)
      } finally { await p.context().close() }
    })

    test.skipIf(!behaviour)(`image failure keeps the matching thumbnail and original actions: ${theme} ${size === 'phone' ? 'phone' : 'tablet'}`, async () => {
      const photo = asset(10, 'landscape.png')
      const { p, show, row, edit, box, shot } = await scene(theme, size, 'Cached preview', { attachments: [photo] })
      try {
        let originals = 0
        await p.route('**/attachments/**', r => {
          if (r.request().url().includes('landscape.png?width=')) return r.fulfill({ contentType: 'image/svg+xml', body: svg })
          originals++
          return r.fulfill({ status: 404 })
        })
        await show()
        await row.locator('.media-open img').evaluate(el => (el as HTMLImageElement).decode())
        await row.locator('.media-open').tap()
        await expect.poll(() => originals).toBe(1)
        const img = p.locator('.lightbox-stage img')
        await expect.poll(() => img.evaluate(el => (el as HTMLImageElement).complete)).toBe(true)
        await shot('original-failed')
        await expect.poll(() => img.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
        expect(await img.evaluate(el => (el as HTMLImageElement).currentSrc)).toContain(photo.url + '?width=')
        // An iPad's viewer has no download beside the picture, as Discord's: Save Image is in its menu.
        const download = p.locator('.lightbox [download]')
        if (size === 'phone') expect(await download.getAttribute('href')).toBe(photo.url)
        else expect(await download.count()).toBe(0)
        if (engine === 'chromium') {
          const send = touch(p)
          // Out of its tile and at rest, so the fingers and the hold are on it.
          await img.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
          const { x, y } = await point(img)
          const pair = (d: number) => [{ x: x - d, y }, { x: x + d, y }]
          await send('touchStart', ...pair(28))
          await send('touchMove', ...pair(85))
          await p.waitForTimeout(610)
          await send('touchEnd')
          await p.locator('.lightbox[data-pinched]').waitFor()
          expect(await p.locator('.sheet').count()).toBe(0)
          await send('touchStart', { x, y })
          await p.getByText('Copy Media Link', { exact: true }).waitFor()
          await send('touchEnd')
          await p.getByText('Copy Media Link', { exact: true }).click()
          expect(await p.evaluate(() => document.documentElement.dataset.written)).toBe(f.origin + photo.url)
          await p.locator('.sheet').first().waitFor({ state: 'hidden' })
        }
        await p.keyboard.press('Escape')
        await p.locator('.lightbox').waitFor({ state: 'hidden' })
        const unavailable = asset(11, 'unavailable.png')
        await edit({ attachments: [unavailable] })
        const fallback = row.locator('.media-cell.failed')
        await fallback.waitFor()
        await fallback.click({ button: 'right' })
        await p.locator('.sheet').first().waitFor()
        await shot('failed-menu')
        const link = p.getByText('Copy Media Link', { exact: true })
        expect(await link.count()).toBe(1)
        await link.click()
        expect(await p.evaluate(() => document.documentElement.dataset.written)).toBe(f.origin + unavailable.url)
        expect(await box.inputValue()).toBe(draft)
      } finally { await p.context().close() }
    })

    // Chromium only, as every case here that shows a player: the test WebKit on this machine loses its
    // page the moment a message with a video is drawn (the page's `crash` event; a real mp4 and a missing
    // file alike), so the case ended as "Target page, context or browser has been closed". The
    // spoiler's recheck is the page's own code, the same in both engines.
    test.skipIf(!behaviour || engine !== 'chromium')(`a video replacement rechecks spoiler state and owns its controls: ${theme} ${size === 'phone' ? 'phone' : 'tablet'}`, async () => {
      const { p, row, edit, show, shot, box } = await scene(theme, size, 'Video', { attachments: [asset(20, 'clip.webm')] })
      try {
        await p.route('**/attachments/**', r => r.request().url().includes('poster=1') ? r.fulfill({ contentType: 'image/svg+xml', body: svg }) : r.fulfill({ status: 404 }))
        await show()
        await row.locator('video[controls]').waitFor()
        await edit({ attachments: [asset(21, 'SPOILER_new.webm')] })
        await row.locator('.video-attachment.spoiler .covered-still').waitFor()
        await shot('video-replaced')
        expect.soft(await row.locator('video').count()).toBe(0)
        const cover = row.getByLabel('Show spoiler')
        expect.soft(await cover.count()).toBe(1)
        if (await cover.count()) await cover.tap()
        // The player comes with the tap, and says that it cannot play once it has asked for the clip.
        await row.locator('video[controls][src]').evaluate(el => (el as HTMLVideoElement).play().catch(() => {}))
        await row.locator('[download="SPOILER_new.webm"]').waitFor()
        await shot('video-error')
        await row.getByLabel('Open full screen').tap()
        await p.locator('.lightbox-stage video').evaluate(el => (el as HTMLVideoElement).play().catch(() => {}))
        await shot('viewer-error')
        expect(await p.locator('.lightbox [role=status]').count()).toBe(1)
        // The words stand on the player they are about.
        const [words, player] = await Promise.all(['.lightbox [role=status]', '.lightbox-stage video'].map(s => p.locator(s).boundingBox()))
        expect(Math.abs(words!.y + words!.height / 2 - player!.y - player!.height / 2)).toBeLessThan(2)
        expect(await p.locator('.lightbox [download]').getAttribute('href')).toBe('/attachments/21/SPOILER_new.webm')
        await p.keyboard.press('Escape')
        expect(await box.inputValue()).toBe(draft)
      } finally { await p.context().close() }
    })
  }
}
