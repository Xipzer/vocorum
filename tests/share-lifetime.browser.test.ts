// Incoming shares on the phone. Populate the isolated browser cache directly;
// a route intercepts every upload and post before either can reach the hub.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'
import { holdRow } from './hold-in-view.ts'
import { wholeState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

async function incoming(p: Page, id: string, parts: string[], show = true, legacy = false) {
  await p.evaluate(async ({ id, parts, show, legacy }) => {
    const c = await caches.open('vocorum-share')
    for (const [i, bytes] of parts.entries()) {
      await c.put(legacy ? `/share/file/${i}` : `/share/file/${id}/${i}`, new Response(bytes, { headers: { 'x-name': 'notes.txt', 'content-type': 'text/plain' } }))
    }
    await c.put('/share/meta', Response.json({ id: legacy ? undefined : id, text: id, files: parts.length }))
    if (show) location.hash = '#/share'
  }, { id, parts, show, legacy })
  if (show) await expect.poll(() => p.locator('.share-message textarea').inputValue()).toBe(id)
}

const frame = (p: Page) => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
const meta = (p: Page) => p.evaluate(async () => (await (await caches.open('vocorum-share')).match('/share/meta'))?.json())

async function fixture(theme: string, hold?: 'upload' | 'post', statuses: number[] = []) {
  const p = await f.page({ width: 360, height: 740 }, { theme, chatFont: '24' }, { touch: true, ios: true })
  if (engine === 'webkit') await pairedEvents(f, p)
  const uploads: string[] = [], posts: { target: string; content: string; bytes: string[]; nonce: string; enforce: boolean }[] = []
  const release = Promise.withResolvers<void>()
  await p.route('**/client/uploads', async route => {
    const request = route.request()
    expect(await request.headerValue('x-filename')).toBe('notes.txt')
    const id = uploads.push(request.postDataBuffer()!.toString())
    if (id === 1 && hold === 'upload') await release.promise
    await route.fulfill({ json: { id: String(id) } })
  })
  await p.route('**/client/channels/*/messages', async route => {
    const r = route.request()
    if (r.method() !== 'POST') return route.fallback()
    const body = r.postDataJSON()
    posts.push({ target: new URL(r.url()).pathname.split('/')[3]!, content: body.content, bytes: body.attachmentIds.map((id: string) => uploads[Number(id) - 1]), nonce: body.nonce, enforce: body.enforce_nonce })
    if (posts.length === 1 && hold === 'post') await release.promise
    const status = statuses.shift() ?? 200
    await route.fulfill({ status, json: status === 200 ? { id: '1234' } : { error: 'Synthetic response' } })
  })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  const dialog = p.locator('.modal.share'), rows = dialog.locator('.share-file')
  const choose = (name: string) => dialog.getByRole('option', { name: new RegExp(`^${name}\\b`) }).first().tap()
  const send = () => dialog.getByRole('button', { name: 'Send', exact: true }).tap()
  const cancel = async () => {
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).tap()
    await dialog.waitFor({ state: 'detached' })
  }
  // A phone's Remove is in the menu a hold on the attachment opens.
  const menu = p.locator('.sheet[role=menu]')
  const remove = async (i: number) => {
    await holdRow(rows.nth(i).locator('.hold-row'))
    const item = menu.getByRole('menuitem', { name: 'Remove Attachment', exact: true })
    await item.waitFor()
    return item
  }
  const finish = async () => {
    const response = p.waitForResponse(hold === 'post' ? '**/client/channels/*/messages' : '**/client/uploads')
    release.resolve()
    await (await response).finished()
    await frame(p)
  }
  const close = async () => {
    release.resolve()
    await p.unrouteAll({ behavior: 'wait' })
    await p.context().close()
  }
  return { p, dialog, rows, menu, uploads, posts, choose, send, cancel, remove, finish, close }
}

for (const theme of ['vocorum', 'dark']) {
  for (const change of ['cancel', 'replace', 'cache', 'viewer'] as const) {
    test.skipIf(!behaviour)(`Share: a late first upload cannot continue after ${change}, ${theme}`, async () => {
      const x = await fixture(theme, 'upload'), { p } = x
      try {
        await incoming(p, 'first', ['first-A', 'first-B'])
        await x.choose('website')
        await x.send()
        await expect.poll(() => x.uploads).toEqual(['first-A'])
        if (change === 'cancel') await x.cancel()
        else if (change === 'viewer') {
          await p.route('**/client/state', async route => {
            const response = await wholeState(route), s = await response.json()
            if (!s.me || !s.users) return route.fulfill({ response })
            const person = s.users.find((u: { id: string }) => u.id === s.me.id)
            s.me.id = '909'
            s.hub_owner = false
            Object.assign(person, { id: '909', global_name: 'Second reader' })
            await route.fulfill({ json: s })
          })
          f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.thread.guildId })
          await f.hub.events.flush()
          await x.dialog.waitFor({ state: 'detached' })
        } else await incoming(p, 'second', ['second-A'], change === 'replace')
        const url = p.url()
        await x.finish()
        expect.soft(x.uploads).toEqual(['first-A'])
        expect.soft(x.posts).toEqual([])
        expect(p.url()).toBe(url)
        if (change === 'replace' || change === 'cache') {
          expect((await meta(p)).id).toBe('second')
          if (change === 'cache') {
            await x.dialog.locator('.share-error').waitFor()
            await p.evaluate(() => { location.hash = '#/share' })
          }
          await expect.poll(() => x.dialog.locator('textarea').inputValue()).toBe('second')
          await x.choose('kimaki')
          await x.send()
          await x.dialog.waitFor({ state: 'detached' })
          expect(x.posts).toMatchObject([{ target: f.demo.kimaki.id, content: 'second', bytes: ['second-A'], enforce: true }])
        }
      } finally { await x.close() }
    }, 35_000)
  }

  test.skipIf(!behaviour)(`Share: a late post result cannot navigate a replacement, ${theme}`, async () => {
    const x = await fixture(theme, 'post'), { p } = x
    try {
      await incoming(p, 'first', ['red', 'blue'])
      await (await x.remove(0)).tap()
      await x.choose('website')
      await x.send()
      await expect.poll(() => x.posts.length).toBe(1)
      await incoming(p, 'second', ['green'])
      const url = p.url()
      await x.finish()
      expect(p.url()).toBe(url)
      expect(await x.dialog.locator('textarea').inputValue()).toBe('second')
      expect(x.posts).toMatchObject([{ target: f.demo.website.id, bytes: ['blue'], content: 'first' }])
      expect((await meta(p)).id).toBe('second')
    } finally { await x.close() }
  }, 30_000)

  test.skipIf(!behaviour)(`Share: two older unnumbered shares cannot inherit files or a destination, ${theme}`, async () => {
    const x = await fixture(theme), { p } = x
    try {
      await incoming(p, 'first', ['first-A', 'first-B'], true, true)
      await x.choose('website')
      await (await x.remove(0)).tap()
      await incoming(p, 'second', ['second-A', 'second-B'], true, true)
      expect(await x.dialog.getByRole('button', { name: 'Send', exact: true }).isDisabled()).toBe(true)
      await x.choose('kimaki')
      await (await x.remove(1)).tap()
      await x.send()
      await x.dialog.waitFor({ state: 'detached' })
      expect(x.posts).toMatchObject([{ target: f.demo.kimaki.id, bytes: ['second-A'], content: 'second' }])
    } finally { await x.close() }
  }, 30_000)

  test.skipIf(!behaviour)(`Share: same-name subset, frozen retry, explicit refusal and fresh destination, ${theme}`, async () => {
    const x = await fixture(theme, undefined, [503, 403, 200]), { p } = x
    try {
      await incoming(p, 'first', ['red', 'green', 'blue'])
      await (await x.remove(1)).tap()
      await x.choose('website')
      await x.send()
      await x.dialog.locator('.share-error').waitFor()
      // Said as every other error: our words, the raw reason only as its title, Retry where it can work.
      const error = x.dialog.locator('.share-error.error-note')
      expect.soft(await error.locator('.error-note-text').innerText()).toBe('Message not sent.')
      expect.soft(await error.getAttribute('title')).toBe('Synthetic response')
      expect.soft(await error.getByRole('button', { name: 'Retry' }).count()).toBe(1)
      expect.soft(Math.min(...await x.dialog.locator('.share-list [role=option]').evaluateAll(rows => rows.map(r => r.getBoundingClientRect().height)))).toBeGreaterThanOrEqual(44)
      if (process.env['FOLD_OUT']) await p.screenshot({ path: `${process.env['FOLD_OUT']}/share-error-${theme}.png` })
      const saved = (await meta(p)).attempt
      expect(saved.indices).toEqual([0, 2])
      expect(await x.rows.getByRole('button', { name: /^Actions for/ }).count()).toBe(0)
      expect(await x.rows.locator('.hold-row[data-hold]').count()).toBe(0)
      expect(await x.dialog.locator('textarea').evaluate((el: HTMLTextAreaElement) => el.readOnly)).toBe(true)
      // A private WebKit context can drop its memory-only Cache Storage when
      // the last document goes away. Keep an inert origin document during
      // reload, without copying, editing or repopulating the saved attempt.
      if (engine === 'webkit') {
        const keeper = await p.context().newPage()
        await keeper.route('**/share-cache-owner', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Cache</title>' }))
        await keeper.goto(`${f.origin}/share-cache-owner`)
        await keeper.evaluate(async () => { Object.assign(window, { retained: await caches.open('vocorum-share') }) })
        await p.bringToFront()
      }
      await p.reload()
      await x.dialog.waitFor()
      expect(await x.rows.count()).toBe(2)
      await x.send()
      await x.dialog.locator('.share-error').waitFor()
      expect.soft(await x.dialog.locator('.share-error').getByRole('button', { name: 'Retry' }).count(), 'refused for good').toBe(0)
      expect(x.posts[0]).toMatchObject({ target: f.demo.website.id, content: 'first', bytes: ['red', 'blue'], nonce: saved.nonce, enforce: true })
      expect(x.posts[1]).toEqual(x.posts[0])
      await (await x.remove(0)).tap()
      await x.choose('kimaki')
      await x.dialog.locator('textarea').fill('Changed')
      await x.send()
      await x.dialog.waitFor({ state: 'detached' })
      expect(x.posts).toHaveLength(3)
      expect(x.posts[2]).toMatchObject({ target: f.demo.kimaki.id, content: 'Changed', bytes: ['blue'], enforce: true })
      expect(x.posts[2]!.nonce).not.toBe(saved.nonce)
    } finally { await x.close() }
  }, 35_000)

  test.skipIf(!behaviour)(`Share: a frozen retry cannot claim another share, ${theme}`, async () => {
    const x = await fixture(theme, undefined, [503, 200]), { p } = x
    try {
      await incoming(p, 'first', ['red', 'blue'])
      await (await x.remove(1)).tap()
      await x.choose('website')
      await x.send()
      await x.dialog.locator('.share-error').waitFor()
      await incoming(p, 'second', ['fresh'], false)
      await x.send()
      await x.dialog.getByText('This share has been replaced.').waitFor()
      expect(x.uploads).toEqual(['red'])
      expect((await meta(p)).attempt).toBeUndefined()
      await x.cancel()
      await p.evaluate(() => { location.hash = '#/share' })
      await expect.poll(() => x.dialog.locator('textarea').inputValue()).toBe('second')
      await x.choose('kimaki')
      await x.send()
      await x.dialog.waitFor({ state: 'detached' })
      expect(x.posts).toMatchObject([{ target: f.demo.website.id, bytes: ['red'] }, { target: f.demo.kimaki.id, bytes: ['fresh'] }])
      expect(x.posts[0]!.nonce).not.toBe(x.posts[1]!.nonce)
    } finally { await x.close() }
  }, 30_000)

  for (const change of ['file', 'share']) test.skipIf(!behaviour)(`Share: held Remove cannot cross into a new same-name ${change}, ${theme}`, async () => {
    const x = await fixture(theme), { p } = x
    try {
      await incoming(p, 'first', ['red', 'blue'])
      const remove = await x.remove(0)
      const b = (await remove.boundingBox())!, point = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
      const c = engine === 'chromium' ? await p.context().newCDPSession(p) : null
      if (c) await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
      else { await p.mouse.move(point.x, point.y); await p.mouse.down() }
      if (change === 'file') {
        await remove.focus()
        await p.keyboard.press('Enter')
        await expect.poll(() => x.rows.count()).toBe(1)
      } else await incoming(p, 'second', ['new-A', 'new-B'])
      if (c) {
        await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await c.detach()
      } else await p.mouse.up()
      await frame(p)
      expect(await x.rows.count()).toBe(change === 'file' ? 1 : 2)
      expect(await x.menu.count()).toBe(0)
      expect(x.uploads).toEqual([])
      await x.choose('website')
      await x.send()
      await x.dialog.waitFor({ state: 'detached' })
      expect(x.posts).toMatchObject([{ target: f.demo.website.id, bytes: change === 'file' ? ['blue'] : ['new-A', 'new-B'], content: change === 'file' ? 'first' : 'second' }])
    } finally { await x.close() }
  }, 30_000)
}
