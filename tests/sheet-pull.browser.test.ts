// The shared sheet (Sheet.tsx) pulled where earlier matrices did not reach: a message sheet at half
// height from an action, a selector's list mid-way, a sheet opened over a sheet, a native field in a
// sheet, and a confirmation over a sheet. Synthetic chats on a test hub; the phone opened as the app.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { CDPSession, Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let note: string, select: string
const proof = process.env['ENTRY_PROOF']
beforeAll(async () => {
  if (!behaviour || engine !== 'chromium') return
  f = await startFold()
  for (let i = 0; i < 6; i++) await f.demo.website.send(`Seed ${i}`)
  note = (await f.demo.website.send('Hold this message')).id
  const options = Array.from({ length: 25 }, (_, i) => ({ label: `Project ${i + 1}`, value: `project-${i}` }))
  select = (await f.demo.website.send({ content: 'Choose a project', components: [{ type: 1, components: [{ type: 3, custom_id: 'project', placeholder: 'Choose a project', options }] }] })).id
  await f.hub.events.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const frame = (p: Page) => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
const settled = (p: Page) => p.evaluate(() => Promise.all(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime ?? 0)).map(a => a.finished.catch(() => {}))).then(() => true))
// Every sheet on the screen, bottom first: where its card stands and whether it is still there.
const sheets = (p: Page) => p.evaluate(() => [...document.querySelectorAll<HTMLElement>('.sheet-layer > .sheet')].map(s => Math.round(s.getBoundingClientRect().top)))

type Case = 'select-hold' | 'pull-select' | 'action-down' | 'action-up' | 'action-cancel' | 'picker-mid' | 'over-pull' | 'over-backdrop' | 'over-cancel' | 'field' | 'confirm-pull'
const CASES: Case[] = ['action-down', 'action-up', 'action-cancel', 'picker-mid', 'over-pull', 'over-backdrop', 'over-cancel', 'field', 'confirm-pull', 'select-hold', 'pull-select']

async function hold(cdp: CDPSession, p: Page, x: number, y: number) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await p.waitForTimeout(650)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function run(theme: string, c: Case) {
  const p = await f.page('phone', { theme }, { touch: true, ios: true })
  const posts: string[] = []
  p.on('request', r => { if (r.method() !== 'GET' && !r.url().endsWith('/client/telemetry')) posts.push(`${r.method()} ${new URL(r.url()).pathname}`) })
  const cdp = await p.context().newCDPSession(p)
  try {
    p.setDefaultTimeout(4000)
    await p.emulateMedia({ reducedMotion: theme === 'dark' ? 'no-preference' : 'reduce' })
    const chat = c.startsWith('over') || c.includes('select') ? f.demo.kimaki.id : f.demo.website.id
    await f.go(p, `#/c/${chat}`)
    // Open what the case pulls, and choose where the finger starts.
    let start: { x: number; y: number }
    // The drawer's own place, before a sheet is opened over it (the over-* cases).
    let rest: number | null = null
    if (c.startsWith('action') || c === 'confirm-pull') {
      const row = p.locator(`#m-${note} .content, #m-${note}`).first()
      await row.waitFor()
      const b = (await row.boundingBox())!
      await hold(cdp, p, b.x + 40, b.y + b.height / 2)
      await p.locator('.sheet-layer .sheet-item').first().waitFor()
      await settled(p)
      if (c === 'confirm-pull') {
        await p.locator('.sheet-layer .sheet-item', { hasText: /^Delete Message$/ }).tap().catch(async () => { await p.locator('.sheet-layer .sheet-item', { hasText: 'Delete' }).first().tap() })
        await p.locator('.sheet.confirm').waitFor()
        await settled(p)
        const btn = (await p.locator('.sheet.confirm .sheet-item, .sheet.confirm button').first().boundingBox())!
        start = { x: Math.round(btn.x + btn.width / 2), y: Math.round(btn.y + btn.height / 2) }
      } else {
        const item = p.locator('.sheet-layer .sheet-item').nth(2)
        const b2 = (await item.boundingBox())!
        start = { x: Math.round(b2.x + b2.width / 2), y: Math.round(b2.y + b2.height / 2) }
      }
    } else if (c === 'picker-mid') {
      await p.locator(`#m-${select} .select-trigger`).tap()
      const sheet = p.getByRole('dialog', { name: 'Choose a project' })
      await sheet.waitFor(); await settled(p)
      // Drawn up to its whole height, then its list scrolled part way.
      const box = (await sheet.boundingBox())!
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 160, y: box.y + 200 }] })
      for (let i = 1; i <= 9; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 160, y: box.y + 200 - 60 * i }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await settled(p); await p.waitForTimeout(300)
      await sheet.getByRole('listbox').evaluate(el => { el.scrollTop = 160 })
      await frame(p)
      const lb = (await sheet.getByRole('listbox').boundingBox())!
      start = { x: Math.round(lb.x + lb.width / 2), y: Math.round(lb.y + lb.height / 2) }
    } else if (c.startsWith('over') || c.includes('select')) {
      await p.locator('.chat-title').tap()
      await p.locator('.sheet-layer [role=tab]').first().waitFor()
      await settled(p)
      rest = (await sheets(p))[0]!
      // A member's profile over the channel page's drawer: a sheet over a sheet.
      await p.locator('.sheet-layer .member').first().tap()
      await p.locator('.sheet.profile-sheet').waitFor()
      await settled(p); await p.waitForTimeout(300)
      if (c === 'over-backdrop') {
        // Above the top sheet, over the drawer beneath: what the finger would otherwise press there.
        const top = Math.round((await p.locator('.sheet.profile-sheet').boundingBox())!.y)
        start = { x: 195, y: Math.round(top / 2) }
      } else {
        // A selection case starts on the profile's words; the others on its last control.
        const b = c.includes('select')
          ? await p.locator('.sheet.profile-sheet').evaluate((el) => {
            const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent?.trim().length ?? 0) > 3 && !(n.parentElement?.closest('button')) ? 1 : 3 })
            const node = walk.nextNode()!, r = document.createRange()
            r.selectNodeContents(node)
            ;(window as unknown as { words: Range }).words = r
            const box = r.getBoundingClientRect()
            return { x: box.x, y: box.y, width: box.width, height: box.height }
          })
          : (await p.locator('.sheet.profile-sheet button').last().boundingBox())!
        start = { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }
      }
    } else {
      const row = p.locator(`#m-${note}`)
      await row.waitFor()
      const rb = (await row.boundingBox())!
      await hold(cdp, p, rb.x + 40, rb.y + rb.height / 2)
      await p.locator('.sheet-layer [aria-label="Add reaction"], .sheet-layer [aria-label="Add Reaction"]').first().tap()
      const field = p.locator('input[aria-label="Search emoji"]').first()
      await field.waitFor(); await settled(p)
      const b = (await field.boundingBox())!
      start = { x: Math.round(b.x + 30), y: Math.round(b.y + b.height / 2) }
    }
    await p.evaluate(() => {
      const w = window as unknown as { seen: string[] }
      w.seen = []
      for (const type of ['click', 'contextmenu', 'change']) document.addEventListener(type, (e) => {
        const t = e.target as Element
        w.seen.push(`${type}:${(t.className || t.tagName).toString().slice(0, 40)}`)
      }, true)
    })
    const before = posts.length
    const list = c === 'picker-mid' ? p.getByRole('listbox') : null
    const state = async () => ({ sheets: await sheets(p), scroll: list && await list.count() ? await list.evaluate(el => Math.round(el.scrollTop), null, { timeout: 500 }).catch(() => null) : null })
    const initial = await state()
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', dy: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x: start.x, y: start.y + dy }] })
    // What a long press on words does natively: a selection of them, while the finger is down.
    const choose = async () => { await p.evaluate(() => { const s = getSelection()!; s.removeAllRanges(); s.addRange((window as unknown as { words: Range }).words) }); await frame(p) }
    const track: Array<{ dy: number } & Awaited<ReturnType<typeof state>>> = []
    const glide = async (to: number[]) => { for (const dy of to) { await touch('touchMove', dy); await frame(p); track.push({ dy, ...await state() }) } }
    const down = [8, 17, 24, 40, 80, 140, 200, 260, 320]
    await touch('touchStart', 0)
    if (c === 'over-backdrop') { await p.waitForTimeout(60); await touch('touchEnd', 0) }
    else {
      if (c === 'action-up') await glide([-8, -17, -40, -80, -160, -240])
      else if (c === 'picker-mid') await glide([...down, 200, 120])
      else if (c === 'select-hold') { await choose(); await glide(down) }
      else if (c === 'pull-select') { await glide(down.slice(0, 4)); await choose(); await glide(down.slice(4)) }
      else await glide(down)
      await touch(c.endsWith('cancel') || c === 'picker-mid' ? 'touchCancel' : 'touchEnd', 0)
    }
    await frame(p); await settled(p); await p.waitForTimeout(350)
    const after = await state()
    const seen = await p.evaluate(() => (window as unknown as { seen: string[] }).seen)
    const focused = await p.evaluate(() => document.activeElement?.tagName ?? null)
    const selection = await p.evaluate(() => getSelection()?.type ?? null)
    const result = { theme, case: c, start, initial, track, after, seen, posts: posts.slice(before), focused, selection }
    console.log('SHEET ' + JSON.stringify({ ...result, track: track.map(t => [t.dy, t.sheets.join('/'), t.scroll]) }))
    if (proof) fs.writeFileSync(path.join(proof, `${theme}-${c}.json`), JSON.stringify(result, null, 1) + '\n')
    // Nothing the finger started on, or lay beneath, is pressed, chosen or sent.
    expect(seen).toEqual([])
    expect(result.posts).toEqual([])
    const first = initial.sheets, top = (t: { sheets: number[] }) => t.sheets.at(-1)
    const at = (dy: number) => track.filter(t => t.dy === dy).map(t => [top(t)! - first.at(-1)!, t.scroll])
    if (c === 'action-down' || c === 'confirm-pull') {
      expect(at(320)[0]![0]).toBe(320)
      expect(after.sheets).toEqual([])
    } else if (c === 'action-up') {
      // Drawn up from an action at half height: the sheet rises, and stays up; the action is not taken.
      expect(top(after)!).toBeLessThan(first.at(-1)! - 200)
    } else if (c === 'action-cancel' || c === 'over-cancel') expect(after.sheets).toEqual(first)
    else if (c === 'picker-mid') {
      expect(at(200)[0]).toEqual([0, 0])
      expect(at(260)[0]).toEqual([100, 0])
      expect(at(120).at(-1)).toEqual([0, 40])
    } else if (c === 'over-pull' || c === 'pull-select') {
      // Only the top sheet follows; the one beneath stays where it stood (stepped back under it, as
      // iOS stacks them), and comes forward to its own place as the top one goes.
      expect(track.every(t => t.sheets[0] === first[0])).toBe(true)
      expect(at(320)[0]![0]).toBe(320)
      expect(after.sheets).toEqual([rest])
      if (c === 'pull-select') expect(result.selection).toBe('None')
    } else if (c === 'over-backdrop') expect(after.sheets).toEqual([rest])
    else if (c === 'field' || c === 'select-hold') {
      // A native field, and words being selected, keep the touch: the sheet does not move.
      expect(track.every(t => t.sheets.join() === first.join())).toBe(true)
      if (c === 'select-hold') expect(result.selection).toBe('Range')
    }
    return result
  } finally { await cdp.detach().catch(() => {}); await p.context().close() }
}

const themes = (process.env['SHEET_THEMES'] ?? 'vocorum').split(',')
const cases = (process.env['SHEET_CASES']?.split(',') ?? CASES) as Case[]
for (const theme of themes) for (const c of cases)
  test.skipIf(!behaviour || engine !== 'chromium')(`${theme} ${c}`, async () => { await run(theme, c) }, 40_000)
