// The + sheet on a phone, as Discord's on iPhone. + turns to an X and a sheet opens under the
// message box, where the keyboard was, with the chat still in view above. In a browser or a
// home-screen app it is a bar of actions: Photos, Files, Schedule and Voice (Photos, the system's
// picker, offers the camera there). In the iPhone app it also has a grid of recent photos from the
// library, the camera its first tile: a tap ticks a photo and puts
// its thumbnail above the box, nothing is uploaded until Send, and the app then sends each
// original straight to the hub, with its progress on the thumbnail and on Send.
// The app's shell is stood in for here: the commands and addresses of the photo bridge, with a
// library of 150 drawn photos. Screenshots go to $HUB_SCREENSHOTS.

import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { expect, test } from 'vitest'
import { LOGIN } from './helpers.ts'
import { oneHub, shots, ready, icon, t, owner, browser, thread, phone, open, rect, still, pull, plus, sheet, bar, goingUp, rings, focused, shellState } from './phone-attach-kit.ts'

oneHub()

for (const viewport of [{ width: 390, height: 844 }, { width: 402, height: 874 }]) {
  const at = `${viewport.width}x${viewport.height}`

  test.skipIf(!ready)(`a phone's browser at ${at}: + opens a bar of actions under the box, with no grid`, async () => {
    const id = await thread(`Bar ${viewport.width}`)
    const context = await phone(viewport, false)
    const page = await open(context, id, `Bar ${viewport.width}`)
    try {
      const box = await rect(page, '.composer-box')
      expect(await plus(page).getAttribute('aria-expanded')).toBe('false')
      await plus(page).tap()
      await sheet(page).waitFor()
      await still(page, `sheet-${at}-browser`)
      // Not a layer over the app: it lies under the box, edge to edge, down to the bottom of the
      // screen, and the box has moved up by its height.
      expect(await page.locator('.sheet-layer, .modal-layer').count()).toBe(0)
      expect(await plus(page).evaluate((el) => [el.getAttribute('aria-expanded'), el.classList.contains('on'), getComputedStyle(el.querySelector('svg')!).transform !== 'none'])).toEqual(['true', true, true])
      const [panel, boxUp, tools] = [await rect(page, '.attach-sheet'), await rect(page, '.composer-box'), await rect(page, '.attach-bar')]
      expect([panel.x, panel.w, panel.bottom, Math.round(panel.y - boxUp.bottom)]).toEqual([0, viewport.width, viewport.height, 10])
      expect(boxUp.h).toBe(box.h)
      expect(await page.locator('.attach-sheet').evaluate((el) => [el.classList.contains('grid'), el.querySelector('.attach-grid, .attach-photos') !== null, getComputedStyle(el).borderTopLeftRadius])).toEqual([false, false, '22px'])
      // The chat above stays as it is, as Discord's: it dims once a file is picked (below).
      expect(await page.locator('.messages').evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
      expect(await page.locator('.composer-box').evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
      // Discord's bar: 68pt tall with 16pt corners, a 24pt glyph over a 12pt label. As Discord's: no
      // Camera in the bar (it is the grid's first tile), Photos before Files. With no grid under it the
      // bar spans the sheet, 8 in from each edge, its actions sharing the width: Discord's 68pt-wide
      // card alone in the middle of a full-width drawer looked unfinished (the phone audit's
      // lesser point 10). Over the grid it keeps Discord's 68pt actions.
      expect(await bar(page).getByRole('button').allInnerTexts()).toEqual(['Photos', 'Files', 'Schedule', 'Voice'])
      expect([tools.h, tools.w, Math.round(tools.x + tools.w / 2)]).toEqual([68, viewport.width - 16, viewport.width / 2])
      expect(await bar(page).evaluate((el) => { const b = el.querySelector('button')!, g = b.querySelector('svg')!.getBoundingClientRect(); return [getComputedStyle(el).borderRadius, g.width, g.height, getComputedStyle(b).fontSize] })).toEqual(['16px', 24, 24, '12px'])
      // The chat is still there above, at its end.
      const last = await rect(page, '.messages .message >> nth=-1')
      expect(last.y).toBeGreaterThan(0)
      expect(last.bottom).toBeLessThanOrEqual(boxUp.y)
      expect(await page.locator('.messages').evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))).toBeLessThanOrEqual(1)

      // Camera and Photos are the system's own, through file inputs (the camera's is the grid's tile).
      expect(await page.locator('.attach-sheet input[type=file]').evaluateAll((all) => all.map((i) => [(i as HTMLInputElement).accept, i.hasAttribute('capture'), (i as HTMLInputElement).multiple]))).toEqual([['image/*,video/*', true, false], ['image/*,video/*', false, true]])
      let chooser = page.waitForEvent('filechooser')
      await bar(page).getByRole('button', { name: 'Photos' }).tap()
      await (await chooser).setFiles([{ name: 'IMG_0001.png', mimeType: 'image/png', buffer: icon }, { name: 'IMG_0002.png', mimeType: 'image/png', buffer: icon }])
      await expect.poll(() => page.locator('.upload-row > .upload-thumb:not(.busy)').count()).toBe(2)
      expect(await bar(page).getByRole('button', { name: 'Camera' }).count()).toBe(0)
      chooser = page.waitForEvent('filechooser')
      await bar(page).getByRole('button', { name: 'Photos' }).tap()
      await (await chooser).setFiles([{ name: 'image.png', mimeType: 'image/png', buffer: icon }])
      chooser = page.waitForEvent('filechooser')
      await bar(page).getByRole('button', { name: 'Files' }).tap()
      expect((await chooser).isMultiple()).toBe(true)
      await (await chooser).setFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes\n') }])
      await expect.poll(() => page.locator('.upload-row > .upload-thumb:not(.busy)').count()).toBe(4)
      // The sheet stays open, and the thumbnails are above the box.
      expect(await sheet(page).count()).toBe(1)
      expect((await rect(page, '.upload-row')).bottom).toBeLessThanOrEqual((await rect(page, '.composer-box')).y)
      await expect.poll(() => page.locator('.messages').evaluate((el) => getComputedStyle(el).opacity)).toBe('0.7')
      expect(await page.locator('.composer-box').evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
      await still(page, `sheet-${at}-browser-files`)

      // The X closes it and gives the box the keyboard; the thumbnails stay.
      await plus(page).tap()
      await sheet(page).waitFor({ state: 'detached' })
      expect([await focused(page), await plus(page).getAttribute('aria-expanded'), await page.locator('.upload-thumb').count()]).toEqual([true, 'false', 4])
      expect(await page.locator('.messages').evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
      expect((await rect(page, '.composer-box')).bottom).toBe(box.bottom)
      // A tap in the box closes it too.
      await page.locator('.composer textarea').blur()
      await plus(page).tap()
      await sheet(page).waitFor()
      expect(await focused(page)).toBe(false)
      await page.locator('.composer textarea').tap()
      await sheet(page).waitFor({ state: 'detached' })
      expect(await page.locator('.upload-thumb').count()).toBe(4)
      // Pulled down by its handle it goes, and the keyboard is not called back.
      await page.locator('.composer textarea').blur()
      await plus(page).tap()
      const handle = await rect(page, '.attach-grab')
      await pull(page, [handle.x + handle.w / 2, handle.y + 8], 120)
      await sheet(page).waitFor({ state: 'detached' })
      expect(await focused(page)).toBe(false)

      // Schedule asks when, as from the desktop menu (with files: schedule-files.browser.test.ts).
      await page.locator('.composer textarea').fill('see you at nine')
      await page.locator('.composer textarea').blur()
      for (const name of ['IMG_0001.png', 'IMG_0002.png', 'image.png', 'notes.txt']) await page.getByRole('button', { name: `Remove ${name}` }).tap()
      await plus(page).tap()
      await bar(page).getByRole('button', { name: 'Schedule' }).tap()
      const when = page.locator('.sheet-layer.phone .sheet')
      await when.getByText('Schedule message').waitFor()
      expect(await when.getByRole('menuitem').allInnerTexts().then((all) => all.map((s) => s.split('\n')[0]))).toEqual(['Send now', 'In 1 hour', 'Tomorrow', 'Next week', 'Pick a time'])
      expect(await sheet(page).count()).toBe(0)
      await page.keyboard.press('Escape')
      await when.waitFor({ state: 'detached' })
      await page.locator('.composer textarea').fill('')

      // Voice: the recording starts locked on, as from the desktop menu, and the sheet is gone.
      await plus(page).tap()
      await bar(page).getByRole('button', { name: 'Voice' }).tap()
      await page.locator('.recording-label').waitFor()
      expect(await sheet(page).count()).toBe(0)
      await page.getByRole('button', { name: 'Discard voice message' }).tap()
      await page.locator('.recording-label').waitFor({ state: 'detached' })
    } finally { await context.close() }
  }, 90_000)

  test.skipIf(!ready)(`the iPhone app at ${at}: a grid of recent photos; a tap ticks one, and they go up at Send`, async () => {
    const id = await thread(`Grid ${viewport.width}`)
    const context = await phone(viewport, true)
    const page = await open(context, id, `Grid ${viewport.width}`)
    try {
      const box = await rect(page, '.composer-box')
      const tiles = page.locator('.attach-grid > li > .attach-tile')
      const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
      const thumbs = page.locator('.footer > .upload-row > .upload-thumb')
      await plus(page).tap()
      await expect.poll(() => photos.count()).toBe(60)
      await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.attach-grid img')].slice(0, 12).every((i) => i.complete && i.naturalWidth > 0))
      await still(page, `sheet-${at}-grid`)

      // In the keyboard's place: as tall as a keyboard, down to the bottom of the screen, 10pt under the box.
      const [panel, boxUp] = [await rect(page, '.attach-sheet'), await rect(page, '.composer-box')]
      expect([panel.x, panel.w, panel.h, panel.bottom, Math.round(panel.y - boxUp.bottom), boxUp.h]).toEqual([0, viewport.width, 336, viewport.height, 10, box.h])
      // Discord's grid: 32pt down and 12pt in, four columns 4pt apart, square, 16pt corners, the picture cropped to fill.
      const [cam, first, second, fifth] = [await rect(page, '.attach-tile', 0), await rect(page, '.attach-tile', 1), await rect(page, '.attach-tile', 2), await rect(page, '.attach-tile', 4)]
      const side = (viewport.width - 24 - 12) / 4
      expect([cam.x, cam.y - panel.y, cam.w, cam.h, first.x - cam.right, fifth.y - cam.bottom, fifth.x].map((v) => Math.round(v * 10) / 10)).toEqual([12, 32, side, side, 4, 4, 12])
      expect(Math.round(viewport.width - (await rect(page, '.attach-tile', 3)).right)).toBe(12)
      expect(await tiles.nth(1).evaluate((el) => [getComputedStyle(el).borderRadius, getComputedStyle(el.querySelector('img')!).objectFit, new URL(el.querySelector('img')!.src).pathname + new URL(el.querySelector('img')!.src).search])).toEqual(['16px', 'cover', '/app/photos/thumb/P000-L0-001?w=312'])
      // The camera first; then the newest photo. Every ninth is a video, with its length.
      expect(await tiles.nth(0).evaluate((el) => [el.classList.contains('camera'), el.getAttribute('aria-label'), el.querySelector('svg') !== null])).toEqual([true, 'Camera', true])
      expect(await tiles.nth(1).getAttribute('aria-label')).toMatch(/^Photo, /)
      expect([await tiles.nth(5).getAttribute('aria-label'), await tiles.nth(5).locator('.attach-length').innerText()]).toEqual([expect.stringMatching(/^Video, /), '0:11'])
      // The bar floats over the grid: Photos, Files, Schedule, Voice. No Camera in it: that is the first tile.
      expect(await bar(page).getByRole('button').allInnerTexts()).toEqual(['Photos', 'Files', 'Schedule', 'Voice'])
      const tools = await rect(page, '.attach-bar')
      expect([tools.h, tools.w, Math.round(tools.x + tools.w / 2), await bar(page).evaluate((el) => getComputedStyle(el).position)]).toEqual([68, 4 * 68 + 14, viewport.width / 2, 'absolute'])
      expect(tools.bottom).toBeLessThanOrEqual(viewport.height - 16)
      expect(second.y).toBeLessThan(tools.y)
      // The camera tile is the system's camera, through a file input.
      const chooser = page.waitForEvent('filechooser')
      await tiles.nth(0).tap()
      await (await chooser).setFiles([])

      // A tap ticks a photo: a 24pt disc 6pt inside its corner, and its thumbnail above the box.
      // Nothing is uploaded: the photo is not in the page, only its id and the library's thumbnail.
      const uploads: string[] = []
      page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/client/uploads')) uploads.push(r.url()) })
      const marks = () => photos.evaluateAll((all) => all.slice(0, 6).map((el) => (el.getAttribute('aria-pressed') === 'true' ? el.querySelector('.attach-tick')!.textContent || 'tick' : '')))
      await photos.nth(2).tap()
      await expect.poll(marks).toEqual(['', '', 'tick', '', '', ''])
      // A white disc, the tick in the theme's accent, as Discord's.
      expect(await page.locator('.attach-tile.on .attach-tick').first().evaluate((el) => {
        const probe = document.body.appendChild(document.createElement('i')); probe.style.color = 'var(--accent)'
        const accent = getComputedStyle(probe).color; probe.remove()
        return [getComputedStyle(el).backgroundColor, getComputedStyle(el).color === accent, getComputedStyle(el.querySelector('path')!).stroke === accent]
      })).toEqual(['rgb(255, 255, 255)', true, true])
      await photos.nth(4).tap()
      await photos.nth(0).tap()
      await expect.poll(() => thumbs.count()).toBe(3)
      // Alone it is a tick; with others, each shows its place in the order they go.
      expect(await marks()).toEqual(['3', '', '1', '', '2', ''])
      await photos.nth(2).tap()
      await expect.poll(marks).toEqual(['2', '', '', '', '1', ''])
      await photos.nth(4).tap()
      await expect.poll(marks).toEqual(['tick', '', '', '', '', ''])
      await photos.nth(2).tap()
      await photos.nth(4).tap()
      await expect.poll(() => thumbs.count()).toBe(3)
      expect(await photos.evaluateAll((all) => all.slice(0, 6).map((el) => el.getAttribute('aria-pressed')))).toEqual(['true', 'false', 'true', 'false', 'true', 'false'])
      // The tick pops in, as Discord's does, and goes the same way; with reduced
      // motion it is simply there or not. Only an unticked photo's tick is hidden.
      const tickMotion = (sel: string) => page.locator(sel).first().evaluate((el) => { const c = getComputedStyle(el); return [c.transitionDuration, c.opacity] })
      expect(await tickMotion('.attach-tile.on .attach-tick')).toEqual(['0s', '1'])
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await expect.poll(() => tickMotion('.attach-tile.on .attach-tick')).toEqual(['0.12s, 0.12s', '1'])
      expect(await tickMotion('.attach-tile:not(.on):not(.camera):not(.more) .attach-tick')).toEqual(['0.12s, 0.12s', '0'])
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const [tile, tick] = [await rect(page, '.attach-tile.on'), await rect(page, '.attach-tile.on .attach-tick')]
      expect([tick.w, tick.h, Math.round(tick.y - tile.y), Math.round(tile.right - tick.right)]).toEqual([24, 24, 6, 6])
      expect(await page.locator('.attach-tile.on .attach-tick .num').first().evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el.parentElement!).backgroundColor])).toEqual(['rgb(17, 17, 17)', 'rgb(255, 255, 255)'])
      expect(await thumbs.evaluateAll((all) => all.map((el) => [el.getAttribute('aria-label'), new URL(el.querySelector('img')!.src).pathname, el.classList.contains('busy')]))).toEqual([['IMG_4150.jpg', '/app/photos/thumb/P000-L0-001', false], ['IMG_4148.jpg', '/app/photos/thumb/P002-L0-001', false], ['IMG_4146.mov', '/app/photos/thumb/P004-L0-001', false]])
      const [strip, a] = [await rect(page, '.upload-row'), await rect(page, '.upload-thumb')]
      expect([a.w, a.h, a.x, Math.round((await rect(page, '.composer-box')).y - a.bottom)]).toEqual([60, 60, 20, 12])
      expect(strip.y).toBeGreaterThan(0)
      await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.upload-row img')].every((i) => i.complete && i.naturalWidth > 0))
      await still(page, `sheet-${at}-ticked`)
      // Send is there with a ticked photo alone.
      expect(await page.locator('.composer .send').count()).toBe(1)
      // Unticked in the grid, its thumbnail goes; removed by its mark above the box, its tick goes.
      await photos.nth(2).tap()
      await expect.poll(() => thumbs.count()).toBe(2)
      await page.getByRole('button', { name: 'Remove IMG_4146.mov' }).tap()
      await expect.poll(() => photos.nth(4).getAttribute('aria-pressed')).toBe('false')
      await photos.nth(1).tap()
      await expect.poll(() => thumbs.count()).toBe(2)
      expect([uploads, await shellState(page, (s) => s.uploads.length)]).toEqual([[], 0])

      // Scrolled, the grid asks for the photos before the oldest it has: 60 at a time, to all 150.
      const grid = page.locator('.attach-photos')
      for (const count of [120, 150]) {
        await grid.evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
        await expect.poll(() => photos.count()).toBe(count)
      }
      // (At half a finger does not scroll the photos, it draws the drawer up: the last row clearing
      // the bar is checked where they scroll, drawn up to full, below.)
      await grid.evaluate((el) => el.scrollTo({ top: 0 }))

      // The X closes the sheet: the keyboard's turn, and the thumbnails are still there.
      await plus(page).tap()
      await sheet(page).waitFor({ state: 'detached' })
      expect([await focused(page), await thumbs.count()]).toEqual([true, 2])
      // A name and a description before Send only change what it goes up as.
      await page.locator('.composer textarea').blur()
      await thumbs.nth(1).locator('.upload-thumb-open').tap()
      await page.locator('.sheet-layer.phone .sheet').getByRole('menuitem', { name: 'Image Description' }).tap()
      await page.getByLabel('File name').focus()
      await page.getByLabel('File name').fill('harbour.jpg')
      await page.getByPlaceholder('Add a description').fill('the harbour at dusk')
      await page.getByRole('button', { name: 'Save', exact: true }).tap()
      await expect.poll(() => thumbs.nth(1).getAttribute('aria-label')).toBe('harbour.jpg')
      expect(await shellState(page, (s) => s.uploads.length)).toBe(0)
      // Open again: the list is fresh, and what is in the message is still ticked.
      await page.locator('.composer textarea').blur()
      const listed = await shellState(page, (s) => s.listed)
      await plus(page).tap()
      await expect.poll(() => photos.count()).toBe(60)
      // The cached first page can be visible before the refresh has started.
      await expect.poll(() => shellState(page, (s) => s.listed)).toBe(listed + 1)
      expect(await photos.evaluateAll((all) => all.slice(0, 3).map((el) => el.getAttribute('aria-pressed')))).toEqual(['true', 'true', 'false'])

      // Send: the message is in the chat and the box is free; both go up from the app, their progress on
      // its tiles and its line, and the hub has it when both are there.
      await page.evaluate(() => { window.__shell.held = true })
      await page.locator('.composer textarea').fill('two from today')
      await sheet(page).waitFor({ state: 'detached' })
      await page.locator('.composer .send').tap()
      await expect.poll(() => rings(page)).toEqual(['50', '50'])
      expect(await goingUp(page).locator('.upload-line-text').innerText()).toBe('Uploading 0 of 2 files')
      expect(await goingUp(page).locator('.media-cell img').evaluateAll((all) => all.map((el) => new URL((el as HTMLImageElement).src).pathname))).toEqual(['/app/photos/thumb/P000-L0-001', '/app/photos/thumb/P001-L0-001'])
      expect([await thumbs.count(), await page.locator('.composer textarea').inputValue()]).toEqual([0, ''])
      await still(page, `sheet-${at}-sending`)
      expect(await owner.json(`/client/channels/${id}/messages?limit=1`).then((r: { messages: Array<{ content: string }> }) => r.messages[0]!.content)).not.toBe('two from today')
      await page.evaluate(() => window.__shell.release())
      await expect.poll(() => goingUp(page).count()).toBe(0)
      await expect.poll(async () => ((await owner.json(`/client/channels/${id}/messages?limit=1`)) as { messages: Array<{ content: string }> }).messages[0]!.content).toBe('two from today')
      const { messages } = (await owner.json(`/client/channels/${id}/messages?limit=1`)) as { messages: Array<{ content: string; attachments: Array<{ filename: string; description?: string; content_type?: string }> }> }
      expect([messages[0]!.content, messages[0]!.attachments.map((x) => [x.filename, x.description])]).toEqual(['two from today', [['IMG_4150.jpg', undefined], ['harbour.jpg', 'the harbour at dusk']]])
      expect(await shellState(page, (s) => s.uploads.map((u) => [u.id, u.filename, u.state]))).toEqual([['P000-L0-001', 'IMG_4150.jpg', 'done'], ['P001-L0-001', 'harbour.jpg', 'done']])
      // Two uploads in all, both the shell's.
      expect(uploads.length).toBe(2)
    } finally { await context.close() }
  }, 120_000)
}

test.skipIf(!ready)('the iPhone app: the drawer has two heights, as Discord\'s: drawn or flicked up to full, down to half, and further down it goes', async () => {
  const id = await thread('Drawer')
  const context = await phone({ width: 402, height: 874 }, true)
  const page = await open(context, id, 'Drawer')
  try {
    const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
    const height = () => sheet(page).getAttribute('data-height')
    // At rest: nothing on the sheet runs, and it stands where it stood a frame before.
    const settled = async () => {
      for (;;) {
        const still = await page.evaluate(() => new Promise<boolean>((done) => {
          const el = document.querySelector('.attach-sheet')
          if (!el) return done(true)
          const before = el.getBoundingClientRect()
          requestAnimationFrame(() => requestAnimationFrame(() => {
            const now = el.getBoundingClientRect()
            done(el.isConnected && !el.getAnimations().some((a) => a.playState === 'running') && now.top === before.top && now.height === before.height)
          }))
        }))
        if (still) return
      }
    }
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    await settled()
    const half = await rect(page, '.attach-sheet'), header = await rect(page, '.chat-header'), box = await rect(page, '.composer-box')
    const bar0 = await rect(page, '.attach-bar')
    // Laid out once at its full height: the drawer's own box never changes while it is moved.
    const laid = () => page.locator('.attach-sheet').evaluate((el) => [(el as HTMLElement).offsetHeight, document.querySelector<HTMLElement>('.attach-photos')!.clientHeight, document.querySelector<HTMLElement>('.attach-grid')!.offsetHeight].join(' '))
    const laidOut = await laid()
    const first = await rect(page, '.attach-tile', 1)
    expect(await height()).toBe('half')
    // A tap on a photo is the photo's, near the handle too.
    await page.touchscreen.tap(first.x + first.w / 2, half.y + 40)
    await expect.poll(() => photos.first().getAttribute('aria-pressed')).toBe('true')
    // Drawn up from half by its handle, it follows the finger 1:1 while held.
    // (Stamped 16ms apart, as a finger moves; held still 300ms before it lifts, so no flick.)
    const t0 = await page.evaluate(([x, y]) => {
      const target = document.elementFromPoint(x!, y!)!, touch = (cy: number) => new Touch({ identifier: 1, target, clientX: x!, clientY: cy })
      const t0 = performance.now()
      const send = (type: string, cy: number, t: number) => { const e = new TouchEvent(type, { bubbles: true, cancelable: true, touches: [touch(cy)], changedTouches: [touch(cy)] }); Object.defineProperty(e, 'timeStamp', { value: t }); target.dispatchEvent(e) }
      send('touchstart', y!, t0)
      ;[y! - 10, y! - 160, y! - 310].forEach((cy, i) => send('touchmove', cy, t0 + 16 * (i + 1)))
      return t0
    }, [half.x + half.w / 2, half.y + 12])
    await expect.poll(async () => Math.round((await rect(page, '.attach-sheet')).y)).toBe(Math.round(half.y) - 310)
    // Held 310pt up, including the first move, the drawer and photos are the size they were.
    expect(await laid()).toBe(laidOut)
    expect(Math.round((await rect(page, '.attach-bar')).bottom)).toBe(Math.round(bar0.bottom))
    // The box and the chat stay where they are: the drawer lies over them.
    expect((await rect(page, '.composer-box')).y).toBe(box.y)
    await page.evaluate(([x, y, t]) => {
      const target = document.elementFromPoint(x!, y!)!, touch = new Touch({ identifier: 1, target, clientX: x!, clientY: y! })
      const e = new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], changedTouches: [touch] })
      Object.defineProperty(e, 'timeStamp', { value: t! + 48 + 300 })
      target.dispatchEvent(e)
    }, [half.x + half.w / 2, half.y - 298, t0])
    // Let go past halfway up, held still: it settles at full, its top on the header's bottom.
    await expect.poll(height).toBe('full')
    await settled()
    expect(await laid()).toBe(laidOut)
    if (shots) await page.screenshot({ path: path.join(shots, 'drawer-full.png') })
    expect(Math.round((await rect(page, '.attach-sheet')).y)).toBe(Math.round(header.bottom))
    expect(Math.round((await rect(page, '.attach-sheet')).bottom)).toBe(874)
    expect(await photos.count()).toBeGreaterThanOrEqual(60)
    // The bar is at the foot of the screen at either height, and the last row scrolls clear of it.
    expect(Math.round((await rect(page, '.attach-bar')).bottom)).toBe(Math.round(bar0.bottom))
    // (Scrolling to the end brings older photos in: to the end of those too.)
    await expect.poll(async () => {
      await page.locator('.attach-photos').evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
      return (await rect(page, '.attach-grid > li >> nth=-1')).bottom <= (await rect(page, '.attach-bar')).y
    }).toBe(true)
    await page.locator('.attach-photos').evaluate((el) => el.scrollTo({ top: 0 }))
    // Full: a finger up on the photos scrolls them; scrolled, down scrolls them back.
    const mid = await rect(page, '.attach-tile', 9)
    expect(await pull(page, [mid.x + mid.w / 2, mid.y + 20], -150, true)).toBe(true)
    expect(await height()).toBe('full')
    await page.locator('.attach-photos').evaluate((el) => el.scrollTo({ top: 300 }))
    expect(await pull(page, [mid.x + mid.w / 2, mid.y + 20], 150, true)).toBe(true)
    expect(await height()).toBe('full')
    // At the photos' top, a pull down moves the drawer: a short one settles back at full...
    await page.locator('.attach-photos').evaluate((el) => el.scrollTo({ top: 0 }))
    expect(await pull(page, [mid.x + mid.w / 2, mid.y + 20], 60, true)).toBe(false)
    await settled()
    expect(await height()).toBe('full')
    // ...a long slow one settles at half, nearer...
    expect(await pull(page, [mid.x + mid.w / 2, mid.y + 20], 380, true)).toBe(false)
    await settled()
    expect(await height()).toBe('half')
    expect(Math.round((await rect(page, '.attach-sheet')).y)).toBe(Math.round(half.y))
    // ...a flick up from half goes to full, a flick down from full to half, a flick down from half closes.
    const grab = async () => { const r = await rect(page, '.attach-sheet'); return [r.x + r.w / 2, r.y + 12] as [number, number] }
    expect(await pull(page, await grab(), -100)).toBe(false)
    await expect.poll(height).toBe('full')
    await settled()
    expect(await pull(page, await grab(), 100)).toBe(false)
    await expect.poll(height).toBe('half')
    await settled()
    expect(await pull(page, await grab(), 100)).toBe(false)
    await sheet(page).waitFor({ state: 'detached' })
    // Full, Back and a touch on the header put it away too.
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    await settled()
    expect(await pull(page, await grab(), -100)).toBe(false)
    await expect.poll(height).toBe('full')
    await settled()
    await page.goBack()
    await sheet(page).waitFor({ state: 'detached' })
  } finally { await context.close() }
}, 90_000)

test.skipIf(!ready)('every control in the sheet, the thumbnails\' remove marks and the file options are 44pt touch targets', async () => {
  const id = await thread('Targets')
  const context = await phone({ width: 390, height: 844 }, true)
  const page = await open(context, id, 'Targets')
  try {
    const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    for (const n of [0, 1, 2]) await photos.nth(n).tap()
    // Every button in the sheet, and the + itself, is at least 44pt each way. (Not the handle: the
    // sheet's whole width, 32pt down to the photos.)
    const small = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.attach-sheet button:not(.attach-grab), .composer .attach')].map((b) => [b.getAttribute('aria-label') ?? b.textContent, b.getBoundingClientRect()] as const).filter(([, r]) => r.width < 44 || r.height < 44).map(([n]) => n))
    expect(small).toEqual([])
    // A remove mark is a 20pt disc that answers over 44pt each way, reaching up (the scroller does
    // not cut it) rather than down over the picture, and inward over its own thumbnail's corner
    // rather than past it: the thumbnail's middle stays the thumbnail's.
    const marks = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.upload-thumb-remove')].map((b) => {
      const r = b.getBoundingClientRect(), cx = r.x + r.width / 2, top = r.y - 17, bottom = r.bottom + 5
      const t = b.closest('.upload-thumb')!.getBoundingClientRect()
      return [r.width, ...[[cx - 31, top], [cx + 11, top], [cx - 31, bottom], [cx + 11, bottom], [cx, top], [cx, bottom]].map(([x, y]) => document.elementFromPoint(x!, y!)?.closest('.upload-thumb-remove') === b), Math.round(bottom - (t.y + t.height / 2)) < -6]
    }))
    expect(marks).toEqual([[20, true, true, true, true, true, true, true], [20, true, true, true, true, true, true, true], [20, true, true, true, true, true, true, true]])
    // The row takes touches in its own space too: a finger there scrolls it.
    const row = await rect(page, '.upload-row')
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('.upload-row') !== null, [row.right - 20, row.y + 30])).toBe(true)
    // The file options are 44pt rows or taller; the button under them is drawn 40 and answers over 44.
    await plus(page).tap()
    await sheet(page).waitFor({ state: 'detached' })
    await page.locator('.composer textarea').blur()
    await page.locator('.upload-thumb-open').first().tap()
    const options = page.locator('.sheet-layer.phone .sheet')
    await options.waitFor()
    expect(await options.locator('.sheet-wide').evaluate((b: HTMLElement) => [b.offsetHeight, b.offsetHeight - 2 * parseFloat(getComputedStyle(b, '::before').top)])).toEqual([40, 44])
    expect(await options.locator('button:not(.sheet-wide)').evaluateAll((all) => all.map((b) => Math.min(b.getBoundingClientRect().width, b.getBoundingClientRect().height)).every((d) => d >= 44))).toBe(true)
    // The empty states' button is one as everywhere, 32 tall.
    await page.keyboard.press('Escape')
    await page.evaluate(() => { window.__shell.access = 'denied' })
    await plus(page).tap()
    await page.getByText('Vocorum cannot see your photos.').waitFor()
    expect(await sheet(page).getByRole('button', { name: 'Settings' }).evaluate((b) => b.getBoundingClientRect().height)).toBe(32)
  } finally { await context.close() }
}, 90_000)

test.skipIf(!ready)('a phone on its side: the sheet leaves the chat room above the box, shows whole rows, and keeps clear of the notch and the home indicator', async () => {
  const id = await thread('Side')
  const context = await phone({ width: 667, height: 375 }, true)
  const page = await open(context, id, 'Side')
  try {
    // The notch on the left and the home indicator below, as a phone on its side has them.
    const cdp = await context.newCDPSession(page)
    const insets = await cdp.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { top: 0, left: 47, bottom: 21, right: 47 } } as never).then(() => true, () => false)
    const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    // So short a screen leaves the photos little room above the bar: ticked here as by a tap.
    for (const n of [0, 1]) await photos.nth(n).dispatchEvent('click')
    await expect.poll(() => page.locator('.upload-thumb').count()).toBe(2)
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.attach-grid img')].slice(0, 8).every((i) => i.complete))
    await still(page, 'sheet-667x375-side')
    const [panel, box, head, msgs, first, tools] = [await rect(page, '.attach-sheet'), await rect(page, '.composer-box'), await rect(page, '.chat-header'), await rect(page, '.messages'), await rect(page, '.attach-tile', 0), await rect(page, '.attach-bar')]
    // The whole box shows under the header, with the chat still there between.
    expect(box.y).toBeGreaterThan(head.bottom)
    expect(msgs.h).toBeGreaterThanOrEqual(1)
    expect(panel.h).toBeLessThanOrEqual(Math.round(375 * 0.55))
    // Nothing goes past the bottom of the screen, the row of files included.
    expect(panel.bottom).toBeLessThanOrEqual(375)
    // More than four columns, each about the upright size.
    const columns = await page.locator('.attach-grid').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)
    expect(columns).toBeGreaterThan(4)
    expect(first.h).toBeLessThan(120)
    if (insets) {
      // Clear of the notch on either side, once: the app keeps clear of it, and the photos sit
      // their 12pt in from there, as upright. The bar clear of the home indicator.
      expect(Math.round(first.x)).toBe(47 + 12)
      const last = await page.locator('.attach-grid > li').nth(columns - 1).evaluate((el) => el.getBoundingClientRect().right)
      expect(Math.round(last)).toBe(667 - 47 - 12)
      expect(tools.bottom).toBeLessThanOrEqual(375 - 12)
    }
  } finally { await context.close() }
}, 90_000)

test.skipIf(!ready)('the app says whether it has the photo library: then there is no probe; an older app is asked once', async () => {
  const id = await thread('Features')
  for (const [features, grid, probed] of [[['upload-pieces', 'photos'], true, 0], [['upload-pieces'], false, 0], [undefined, true, 1]] as const) {
    const context = await phone({ width: 390, height: 844 }, true, features as string[] | undefined)
    const page = await open(context, id, 'Features')
    try {
      // Before the sheet opens: the only status call is an older app's probe.
      await page.waitForTimeout(300)
      expect(await shellState(page, (s) => s.statused ?? 0)).toBe(probed)
      await plus(page).tap()
      await bar(page).waitFor()
      await page.waitForTimeout(400)
      await still(page, `features-${(features ?? ['none']).join('-')}`)
      if (grid) await page.locator('.attach-grid').waitFor()
      else { await page.waitForTimeout(300); expect(await page.locator('.attach-grid, .attach-photos').count()).toBe(0) }
      expect(await bar(page).getByRole('button').first().innerText()).toBe('Photos')
    } finally { await context.close() }
  }
}, 90_000)

test.skipIf(!ready)('an iPad window narrower than the desktop layout (Slide Over, Split View): the sheet and its bar fit, the photos stay near the upright size', async () => {
  const id = await thread('Pad')
  for (const [width, app] of [[320, false], [320, true], [507, true], [694, true]] as const) {
    const context = await phone({ width, height: 1024 }, app)
    const page = await open(context, id, 'Pad')
    try {
      await plus(page).tap()
      await bar(page).waitFor()
      if (app) await expect.poll(() => page.locator('.attach-grid > li').count()).toBeGreaterThan(30)
      await page.waitForTimeout(300)
      await still(page, `sheet-ipad-${width}${app ? '-app' : ''}`)
      // Every action shows whole, inside the window, at least 44pt wide.
      const tools = await page.locator('.attach-bar button').evaluateAll((all) => all.map((b) => { const r = b.getBoundingClientRect(); return [r.left, r.right, r.width] }))
      for (const [left, right, w] of tools) { expect(left).toBeGreaterThanOrEqual(0); expect(right).toBeLessThanOrEqual(width); expect(w).toBeGreaterThanOrEqual(44) }
      const outer = await page.locator('.attach-bar').evaluate((el) => [el.scrollWidth <= el.clientWidth, el.getBoundingClientRect().left >= 0, el.getBoundingClientRect().right <= innerWidth])
      expect(outer).toEqual([true, true, true])
      expect(await page.evaluate(() => document.scrollingElement!.scrollWidth <= innerWidth)).toBe(true)
      if (app) {
        const tile = await rect(page, '.attach-tile', 1)
        expect(tile.w).toBeGreaterThanOrEqual(68)
        expect(tile.w).toBeLessThanOrEqual(124)
      }
    } finally { await context.close() }
  }
}, 120_000)

test.skipIf(!ready)('the iPhone app: Photos opens iOS\'s own picker; 173 picked come back at once as thumbnails, go up two at a time at Send, and a cancel adds nothing', async () => {
  const id = await thread('Pick')
  const context = await phone({ width: 390, height: 844 }, true, ['photos', 'photos-pick'])
  const page = await open(context, id, 'Pick')
  try {
    const thumbs = page.locator('.footer > .upload-row > .upload-thumb')
    // What iOS's picker hands back: most with library ids, some only for this run of the app.
    const chosen = await page.evaluate(() => Array.from({ length: 173 }, (_, i) => (i % 10 === 3 || i >= 150 ? { id: `pick-${i}-a1b2`, kind: 'image', width: 0, height: 0, created: 0, name: `IMG_${9000 + i}.jpg` } : { id: 'P' + String(i).padStart(3, '0') + '-L0-001', kind: 'image', width: 3024, height: 4032, created: Date.UTC(2026, 10, 30, 12) - i * 600000, name: 'IMG_' + (4150 - i) + '.jpg' })))
    // Cancelled: nothing is added, and no file input was used.
    const inputs: string[] = []
    page.on('filechooser', () => inputs.push('file input'))
    await plus(page).tap()
    await bar(page).getByRole('button', { name: 'Photos' }).tap()
    await expect.poll(() => shellState(page, (s) => s.picked)).toBe(1)
    await page.waitForTimeout(200)
    expect(await thumbs.count()).toBe(0)
    // 173 picked: back at once as thumbnails above the box, nothing read or uploaded yet.
    await page.evaluate((items) => { window.__shell.pickSome = items }, chosen)
    await bar(page).getByRole('button', { name: 'Photos' }).tap()
    await expect.poll(() => thumbs.count(), { timeout: 5000 }).toBe(173)
    expect(inputs).toEqual([])
    expect(await shellState(page, (s) => s.uploads.length)).toBe(0)
    expect(await thumbs.nth(3).evaluate((el) => [el.getAttribute('aria-label'), new URL(el.querySelector('img')!.src).pathname])).toEqual(['IMG_9003.jpg', '/app/photos/thumb/pick-3-a1b2'])
    // Those also in the grid show their tick there.
    await expect.poll(() => page.locator('.attach-grid .attach-tile.on').count()).toBeGreaterThanOrEqual(50)
    if (shots) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); await page.screenshot({ path: path.join(shots, 'pick-173.png') }) }
    // A relaunch: the pick-only ones are gone quietly; the library ones come back.
    await page.reload()
    await page.getByRole('textbox', { name: /^Message "?Pick/ }).waitFor()
    const kept = chosen.filter((c) => !c.id.startsWith('pick-')).length
    await expect.poll(() => thumbs.count(), { timeout: 10_000 }).toBe(kept)
    expect(await page.getByText('could not be restored', { exact: false }).count()).toBe(0)
    // Send: every one goes up, two at a time, and the message carries them all.
    await page.locator('.composer .send').tap()
    await expect.poll(() => thumbs.count()).toBe(0)
    await expect.poll(async () => ((await owner.json(`/client/channels/${id}/messages?limit=1`)) as { messages: Array<{ attachments: unknown[] }> }).messages[0]!.attachments.length, { timeout: 60_000 }).toBe(kept)
    expect(await shellState(page, (s) => [s.uploads.filter((u) => u.state === 'done').length, s.most])).toEqual([kept, 2])
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('the iPhone app: the system asks once; limited access offers more photos; denied points to Settings', async () => {
  const viewport = { width: 390, height: 844 }
  const id = await thread('Access')
  const context = await phone(viewport, true)
  // Not asked yet: the first opening asks, and the person allows a few photos only.
  await context.addInitScript(() => { const s = window.__shell; s.access = 'undetermined'; s.answer = 'limited' })
  const page = await open(context, id, 'Access')
  try {
    const tiles = page.locator('.attach-grid > li > .attach-tile')
    await plus(page).tap()
    await expect.poll(() => tiles.count()).toBe(7)
    expect(await shellState(page, (s) => [s.asked, s.access])).toEqual([1, 'limited'])
    // Limited: after the camera, a tile for the system's sheet to share more; the list is read again after it.
    expect(await tiles.evaluateAll((all) => all.slice(0, 3).map((el) => el.classList.contains('camera') ? 'camera' : el.classList.contains('more') ? el.textContent : 'photo'))).toEqual(['camera', 'Select more photos', 'photo'])
    await still(page, 'sheet-390x844-limited')
    await tiles.nth(1).tap()
    await expect.poll(() => tiles.count()).toBe(10)
    expect(await shellState(page, (s) => [s.managed, s.asked])).toEqual([1, 1])
    // Back from another app with all photos allowed: the list is read again, and the tile is gone.
    await page.evaluate(() => { window.__shell.access = 'granted'; document.dispatchEvent(new Event('visibilitychange')) })
    await expect.poll(() => tiles.count()).toBe(61)
    expect(await page.locator('.attach-tile.more').count()).toBe(0)
    // Denied: no photos, the camera tile alone, a quiet line and the way to Settings. The bar is still there.
    await plus(page).tap()
    await page.evaluate(() => { window.__shell.access = 'denied' })
    await page.locator('.composer textarea').blur()
    await plus(page).tap()
    await page.getByText('Vocorum cannot see your photos.').waitFor()
    expect([await tiles.count(), await tiles.first().getAttribute('aria-label'), await bar(page).getByRole('button').allInnerTexts()]).toEqual([1, 'Camera', ['Photos', 'Files', 'Schedule', 'Voice']])
    await still(page, 'sheet-390x844-denied')
    await sheet(page).getByRole('button', { name: 'Settings' }).tap()
    await expect.poll(() => shellState(page, (s) => [s.settings, s.asked])).toEqual([1, 1])
  } finally { await context.close() }
}, 90_000)

test.skipIf(!ready)('the iPhone app: a photo held in the grid opens its sheet, as Discord\'s: the picture, Edit Image, and a green Add file', async () => {
  const viewport = { width: 390, height: 844 }
  const id = await thread('Peek')
  const context = await phone(viewport, true, ['photos', 'photos-edit', 'keyboard', 'keyboard-overlay'])
  const page = await open(context, id, 'Peek')
  try {
    await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
    const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    const cdp = await context.newCDPSession(page)
    const held = page.locator('.sheet-layer .sheet:has(.sheet-preview)')
    const hold = async () => {
      const tile = (await photos.first().boundingBox())!
      const at = { x: tile.x + tile.width / 2, y: tile.y + tile.height / 2 }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
      await held.waitFor()
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    await hold()
    await held.waitFor()
    const geometry = async () => {
      await held.locator('img').evaluate((image: HTMLImageElement) => image.decode())
      return Promise.all(['.sheet-layer.phone .sheet', '.sheet-preview img', '.sheet-wide', '.attach-sheet'].map((s) => rect(page, s)))
    }
    const gridPreview = await geometry()
    expect(await held.locator('.sheet-title').isVisible()).toBe(false)
    // Opening a preview is not a selection. An action on it may add the file.
    expect(await photos.first().getAttribute('aria-pressed')).toBe('false')
    expect(await held.getByRole('menuitem').allInnerTexts().then((all) => all.map((s) => s.trim()))).toEqual(['Image Description', 'Edit Image', 'Add file'])
    await held.getByRole('menuitemcheckbox', { name: 'Mark as spoiler' }).waitFor()
    expect(await held.locator('.sheet-wide').evaluate((el) => el.classList.contains('success'))).toBe(true)
    await still(page, 'sheet-390x844-held')
    await held.getByRole('menuitem', { name: 'Add file' }).tap()
    await expect.poll(() => photos.first().getAttribute('aria-pressed')).toBe('true')
    await page.locator('.upload-thumb-open').first().tap()
    await held.waitFor()
    expect(await geometry()).toEqual(gridPreview)
    expect(await held.locator('.sheet-title').isVisible()).toBe(false)
    await held.getByRole('menuitemcheckbox', { name: 'Mark as spoiler' }).tap()
    await held.waitFor({ state: 'detached' })
    // Held again, now in the message: Remove file, red.
    await hold()
    await held.waitFor()
    expect(await held.locator('.sheet-wide').innerText()).toBe('Remove file')
    expect(await held.getByRole('menuitemcheckbox').getAttribute('aria-checked')).toBe('true')
    // Edit Image: the editor opens on it as the sheet showed it, and it lies still once the app has made the one to edit.
    const { promise: made, resolve: give } = Promise.withResolvers<void>()
    await context.route('**/app/photos/thumb/*?edit=1*', async (route) => { await made; await route.fallback() })
    await held.getByRole('menuitem', { name: 'Edit Image' }).tap()
    await page.getByRole('dialog', { name: 'Edit image' }).waitFor()
    const stands = page.locator('.image-editor-picture > img'), lies = () => rect(page, '.image-editor canvas')
    await stands.waitFor()
    expect(new URL(await stands.evaluate((img: HTMLImageElement) => img.src)).searchParams.get('w')).toBe('512')
    const first = await lies()
    give()
    await stands.waitFor({ state: 'detached' })
    expect(await lies()).toEqual(first)
  } finally { await context.close() }
}, 90_000)

for (const theme of ['vocorum', 'dark'] as const) test.skipIf(!ready || !shots)(`app: preview comparison in ${theme}`, async () => {
  const context = await phone({ width: 440, height: 956 }, true, ['photos', 'photos-edit', 'keyboard', 'keyboard-overlay'])
  try {
    await context.addInitScript((name) => localStorage.setItem('theme', name), theme)
    const page = await open(context, await thread('Preview'), 'Preview')
    await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
    expect(await page.evaluate(() => document.documentElement.dataset['theme'] ?? 'vocorum')).toBe(theme)
    await plus(page).tap()
    const tile = page.locator('.attach-tile:not(.camera):not(.more)').first()
    await tile.tap()
    const thumb = page.locator('.upload-thumb-open').first()
    await thumb.waitFor()
    const panel = page.locator('.sheet-layer.phone .sheet:has(.sheet-preview)')
    const cdp = await context.newCDPSession(page)
    for (const path of ['grid', 'draft']) {
      if (path === 'grid') {
        await tile.tap({ trial: true })
        const r = (await tile.boundingBox())!
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }] })
        await panel.waitFor()
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      } else await thumb.tap()
      await panel.locator('.sheet-preview img').evaluate((el: HTMLImageElement) => el.decode())
      await still(page, `attachment-${theme}-${path}`)
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
    }
  } finally { await context.close() }
}, 45_000)

// The open drawer reaches far below the screen: whatever asks to see a photo there (a screen reader, a script) moves its
// list, and moved the whole app too, its header off the screen, with nothing to bring it back.
test.skipIf(!ready)('app: a photo below the screen asked into view leaves the app in its place', async () => {
  const context = await phone({ width: 440, height: 956 }, true, ['photos', 'photos-edit', 'keyboard', 'keyboard-overlay'])
  try {
    const page = await open(context, await thread('Attachment reach'), 'Attachment reach')
    await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
    await plus(page).tap()
    await page.locator('.attach-tile:not(.camera):not(.more)').first().waitFor()
    await page.locator('.attach-tile').last().evaluate((el) => el.scrollIntoView({ block: 'center' }))
    const place = () => page.evaluate(() => ({ app: document.querySelector('.app')!.getBoundingClientRect().top, frame: document.getElementById('root')!.scrollTop }))
    await expect.poll(place).toEqual({ app: 0, frame: 0 })
  } finally { await context.close() }
}, 45_000)

test.skipIf(!ready)('app: the preview starts at the pressed thumbnail and the drawer stays still behind it', async () => {
  const context = await phone({ width: 440, height: 956 }, true, ['photos', 'photos-edit', 'keyboard', 'keyboard-overlay'])
  try {
    const page = await open(context, await thread('Attachment motion'), 'Attachment motion')
    await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await plus(page).tap()
    const tile = page.locator('.attach-tile:not(.camera):not(.more)').first()
    await tile.tap()
    const thumbnail = page.locator('.upload-thumb-open').first()
    await thumbnail.waitFor()
    await page.waitForFunction(() => document.querySelector('.chat-foot')!.getAnimations({ subtree: true }).every(a => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity))
    const from = (await thumbnail.boundingBox())!
    const drawer = await rect(page, '.attach-sheet')
    // Read the actual opening frames even on a machine too busy to sample
    // the first frame via a Playwright round trip.
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const panel = document.querySelector<HTMLElement>('.sheet-layer.phone .sheet:has(.sheet-preview)')
        if (!panel) return
        observer.disconnect()
        const animations = panel.getAnimations()
        for (const a of animations) { a.pause(); a.currentTime = 0 }
      })
      observer.observe(document.body, { childList: true, subtree: true })
    })
    await page.touchscreen.tap(from.x + from.width / 2, from.y + from.height / 2)
    const panel = page.locator('.sheet-layer.phone .sheet')
    await panel.waitFor()
    const start = await rect(page, '.sheet-preview img')
    expect(Math.abs(start.x + start.w / 2 - from.x - from.width / 2)).toBeLessThan(1)
    expect(Math.abs(start.y + start.h / 2 - from.y - from.height / 2)).toBeLessThan(1)
    await panel.evaluate((el) => el.getAnimations().forEach((a) => a.finish()))
    expect((await rect(page, '.sheet-preview img')).h).toBeGreaterThan(start.h)
    expect(await rect(page, '.attach-sheet')).toEqual(drawer)
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'detached' })
    expect(await rect(page, '.attach-sheet')).toEqual(drawer)
    expect(await tile.getAttribute('aria-pressed')).toBe('true')
  } finally { await context.close() }
}, 45_000)

test.skipIf(!ready)('app: grid and attached video both play muted with scrubbing, leaving the drawer and upload queue alone', async () => {
  const context = await phone({ width: 390, height: 844 }, true, ['photos', 'photos-video', 'keyboard', 'keyboard-overlay'])
  try {
    const page = await open(context, await thread('Video preview'), 'Video preview')
    await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
    // The app serves a silent, seekable MP4. Some Chromium builds lack H.264;
    // use a seekable WebM there to exercise the identical media controls.
    const mp4 = await page.evaluate(() => !!document.createElement('video').canPlayType('video/mp4; codecs="avc1.42E01E"'))
    const format = mp4 ? 'mp4' : 'webm'
    const file = path.join(t.paths.root, `test-preview.${format}`)
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=144x192:rate=10', '-t', '4', '-an', '-pix_fmt', 'yuv420p', '-c:v', mp4 ? 'libx264' : 'libvpx', '-threads', '1', ...(mp4 ? ['-movflags', '+faststart'] : []), file], { timeout: 30_000 })
    const clip = fs.readFileSync(file)
    const visible = (shown: boolean) => page.evaluate(shown => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: !shown })
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: shown ? 'visible' : 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    }, shown)
    let interrupt = false
    await context.route('**/app/photos/video/**', async (r) => {
      if (interrupt) {
        interrupt = false
        await visible(false)
        return r.fulfill({ status: 503, headers: { 'retry-after': '1', 'cache-control': 'no-store' }, body: '' })
      }
      const range = /^bytes=(\d+)-(\d*)$/.exec(r.request().headers()['range'] ?? '')
      const start = Number(range?.[1] ?? 0), end = Math.min(Number(range?.[2] || clip.length - 1), clip.length - 1, start + 4 * 1024 * 1024 - 1)
      if (start > end) return r.fulfill({ status: 416, headers: { 'content-range': `bytes */${clip.length}` } })
      const partial = range || end < clip.length - 1
      const headers = { 'accept-ranges': 'bytes', ...(partial && { 'content-range': `bytes ${start}-${end}/${clip.length}` }) }
      return r.fulfill({ status: partial ? 206 : 200, headers, body: clip.subarray(start, end + 1), contentType: `video/${format}` })
    })
    await plus(page).tap()
    const tile = page.locator('.attach-tile:has(.attach-length)').first()
    await tile.waitFor()
    const box = (await tile.boundingBox())!
    const cdp = await context.newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] })
    const video = page.locator('.sheet-preview video')
    await video.waitFor({ timeout: 3000 })
    expect(await video.getAttribute('src')).toBe('/app/photos/video/P004-L0-001')
    expect(await video.getAttribute('poster')).toBe('/app/photos/thumb/P004-L0-001?w=512')
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    for (const action of ['Add file', 'Remove file']) {
      if (action === 'Remove file') {
        // iOS cancels an unfinished preparation on backgrounding. The same
        // preview must recover on return without another tap or upload.
        interrupt = true
        await page.evaluate(() => document.addEventListener('error', e => {
          if (e.target instanceof HTMLVideoElement) document.body.dataset['interrupted'] = 'yes'
        }, true))
        await page.locator('.upload-thumb-open').first().tap()
        await page.waitForFunction(() => document.body.dataset['interrupted'] === 'yes')
        await visible(true)
        await video.waitFor({ timeout: 3000 })
      }
      await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.muted && el.playsInline && el.controls && el.currentTime > 0)).toBe(true)
      await video.evaluate((el: HTMLVideoElement) => { el.pause(); el.currentTime = 1.5 })
      await expect.poll(() => video.evaluate((el: HTMLVideoElement) => !el.seeking && Math.abs(el.currentTime - 1.5) < 0.1)).toBe(true)
      await page.getByRole('menuitem', { name: action, exact: true }).tap()
      await video.waitFor({ state: 'detached' })
      await sheet(page).waitFor()
      expect(await shellState(page, (s) => s.uploads.length)).toBe(0)
    }
    await expect.poll(() => page.locator('.upload-thumb').count()).toBe(0)
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('app: an unavailable local video leaves the poster and actions usable without an upload', async () => {
  const context = await phone({ width: 390, height: 844 }, true, ['photos', 'photos-video', 'keyboard', 'keyboard-overlay'])
  try {
    let requests = 0
    await context.route('**/app/photos/video/**', (r) => { requests++; return r.fulfill({ status: 404, body: '' }) })
    const page = await open(context, await thread('Video offline'), 'Video offline')
    await page.waitForFunction(() => 'kbOverlay' in document.documentElement.dataset)
    await plus(page).tap()
    await page.locator('.attach-tile:has(.attach-length)').first().tap()
    await page.locator('.upload-thumb-open').first().tap()
    const preview = page.locator('.sheet-preview')
    await preview.getByText('Video preview unavailable').waitFor({ timeout: 4000 })
    await preview.locator('img').evaluate((el: HTMLImageElement) => el.decode())
    expect(await preview.locator('video').count()).toBe(0)
    await page.getByRole('menuitem', { name: 'Remove file', exact: true }).tap()
    await expect.poll(() => page.locator('.upload-thumb').count()).toBe(0)
    expect(requests).toBe(1)
    expect(await shellState(page, (s) => s.uploads.length)).toBe(0)
  } finally { await context.close() }
}, 45_000)

test.skipIf(!ready)('the iPhone app with photos-edit: a library photo in the row opens in Edit Image, and once edited it goes up from the page as a file', async () => {
  const viewport = { width: 390, height: 844 }
  const id = await thread('Edit photo')
  const context = await phone(viewport, true, ['photos', 'photos-edit'])
  const page = await open(context, id, 'Edit photo')
  try {
    const photos = page.locator('.attach-grid > li > .attach-tile:not(.camera):not(.more)')
    await plus(page).tap()
    await expect.poll(() => photos.count()).toBe(60)
    await photos.first().tap()
    const thumb = page.locator('.footer > .upload-row > .upload-thumb').first()
    await thumb.waitFor()
    await plus(page).tap()
    await thumb.locator('.upload-thumb-open').tap()
    const options = page.locator('.sheet-layer.phone .sheet')
    await options.getByRole('menuitem', { name: 'Edit Image' }).tap()
    const editor = page.getByRole('dialog', { name: 'Edit image' })
    await page.locator('.image-editor canvas').waitFor()
    // Made of the one at the editing size, not of the 512 thumbnail that stands there first.
    await expect.poll(() => page.evaluate(() => performance.getEntriesByType('resource').filter((e) => e.name.includes('edit=1')).length)).toBe(1)
    await editor.getByRole('radio', { name: 'Square' }).tap()
    await editor.getByRole('button', { name: 'Done' }).tap()
    await editor.waitFor({ state: 'detached' })
    // Now a picture in the page: its preview is ours (a blob), and it goes up as a file.
    await expect.poll(() => thumb.locator('img').getAttribute('src')).toMatch(/^blob:/)
    expect(await thumb.getAttribute('aria-label')).toMatch(/\.jpg$/)
    await page.locator('.composer .send').tap()
    await expect.poll(() => page.locator('.upload-thumb').count()).toBe(0)
    await expect.poll(async () => ((await owner.json(`/client/channels/${id}/messages?limit=1`)) as { messages: Array<{ attachments: Array<{ filename: string; width?: number; height?: number }> }> }).messages[0]?.attachments.length ?? 0).toBe(1)
    // The app was not asked to send the original.
    expect(await shellState(page, (s) => s.uploads.length)).toBe(0)
  } finally { await context.close() }
}, 90_000)

test.skipIf(!ready)('words in the box: the + sheet offers them As file, as Discord\'s Upload message as file', async () => {
  const viewport = { width: 390, height: 844 }
  const id = await thread('As file')
  const context = await phone(viewport, false)
  const page = await open(context, id, 'As file')
  try {
    await plus(page).tap()
    await bar(page).waitFor()
    expect(await bar(page).getByRole('button', { name: 'As file' }).count()).toBe(0)
    await plus(page).tap()
    await page.locator('.composer textarea').fill('A long note that should go up as a file')
    await plus(page).tap()
    await bar(page).getByRole('button', { name: 'As file' }).tap()
    await page.locator('.upload-row > .upload-thumb[aria-label="message.txt"]').waitFor()
    expect(await page.locator('.composer textarea').inputValue()).toBe('')
  } finally { await context.close() }
}, 60_000)

test.skipIf(!ready)('desktop: + is still the menu', async () => {
  const id = await thread('Desk')
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await context.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await open(context, id, 'Desk')
  try {
    await plus(page).click()
    expect(await page.getByRole('menu').getByRole('menuitem').allInnerTexts()).toEqual(['Upload a file', 'Schedule message', 'Record voice message'])
    expect(await page.locator('.attach-sheet').count()).toBe(0)
    expect(await plus(page).evaluate((el) => [el.classList.contains('on'), getComputedStyle(el.querySelector('svg')!).transform])).toEqual([false, 'none'])
  } finally { await context.close() }
}, 60_000)
