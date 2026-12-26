// A phone edits a sent message in the message box's place, as Discord's app does: a bar over the words says so, the row
// stays as it is, and the draft and its files come back when the edit is over. A computer and an iPad edit in the row.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const PHONE = { touch: true, ios: true }
const post = (p: Page, channel: string, content: string) => p.evaluate(async ([id, content]) =>
  (await (await fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }) })).json() as { id: string }).id, [channel, content] as const)
const edit = async (p: Page, id: string) => {
  await p.locator(`#m-${id} .markdown`).first().dispatchEvent('contextmenu', { button: 2, clientX: 200, clientY: 400 })
  await p.locator('.sheet-layer .sheet-item').filter({ hasText: /^Edit Message$/ }).tap()
  await p.locator('.sheet-layer').waitFor({ state: 'detached' })
}
const open = async (name: string, words: string[]) => {
  const p = await f.page('phone', {}, PHONE), thread = await f.demo.kimaki.threads.create({ name }), { id } = thread
  await f.go(p, `#/c/${id}`)
  const ids: string[] = []
  for (const w of words) ids.push(await post(p, id, w))
  await p.locator(`#m-${ids.at(-1)}`).waitFor()
  return { p, thread, ids, draft: p.locator('.composer:not([data-edit]) textarea').first(), field: p.locator('.composer[data-edit] textarea'), save: p.getByRole('button', { name: 'Save', exact: true }) }
}
const focused = (p: Page) => p.evaluate(() => { const e = document.activeElement!; return e.matches('.composer[data-edit] textarea') ? 'edit' : e.matches('.composer textarea') ? 'draft' : e.tagName })

test.skipIf(!behaviour)('a phone edits in the message box, the row stays, and the draft comes back', async () => {
  const { p, ids: [mine], draft, field, save } = await open('In the box', ['The gate opens at six'])
  try {
    await draft.fill('Half a thought')
    const row = p.locator(`#m-${mine}`), tall = await row.evaluate((e) => (e as HTMLElement).offsetHeight)
    await edit(p, mine!)
    await field.waitFor()
    expect(await field.inputValue()).toBe('The gate opens at six')
    expect(await focused(p), 'what is typed into').toBe('edit')
    expect(await p.locator('.edit-box').count(), 'a field in the row').toBe(0)
    expect(await draft.isVisible(), 'the draft waits behind').toBe(false)
    await p.getByText('Editing message', { exact: true }).waitFor()
    expect(await row.locator('.markdown').first().innerText().then((t) => t.trim())).toBe('The gate opens at six')
    expect(await row.evaluate((e) => (e as HTMLElement).offsetHeight), 'the row').toBe(tall)
    expect(await row.evaluate((e) => e.classList.contains('replying')), 'the message it is about is lit').toBe(true)
    await field.fill('The gate opens at seven')
    await save.tap()
    await row.getByText('The gate opens at seven').waitFor()
    await field.waitFor({ state: 'detached' })
    expect(await draft.inputValue()).toBe('Half a thought')
    expect(await draft.isVisible()).toBe(true)
    expect(await focused(p), 'the keyboard stays, for the draft').toBe('draft')
    expect(await row.evaluate((e) => e.classList.contains('replying'))).toBe(false)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the bar\'s button leaves the edit and the message as it was', async () => {
  const { p, ids: [mine], draft, field } = await open('Left', ['As it was'])
  try {
    await edit(p, mine!)
    await field.fill('Not this')
    await p.getByRole('button', { name: 'Cancel edit' }).tap()
    await field.waitFor({ state: 'detached' })
    expect(await p.locator(`#m-${mine} .markdown`).first().innerText().then((t) => t.trim())).toBe('As it was')
    expect(await p.locator(`#m-${mine}`).getByText('Review edit').count()).toBe(0)
    expect(await draft.isVisible()).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a second message takes the box, and what was typed for the first is kept', async () => {
  const { p, ids: [one, two], field } = await open('One at a time', ['First message', 'Second message'])
  try {
    await edit(p, one!)
    await field.fill('First, changed')
    await edit(p, two!)
    await expect.poll(() => field.inputValue()).toBe('Second message')
    expect(await field.count()).toBe(1)
    expect(await focused(p)).toBe('edit')
    expect(await p.locator('.message.replying').evaluateAll((all) => all.map((e) => e.id))).toEqual([`m-${two}`])
    await edit(p, one!)
    await expect.poll(() => field.inputValue()).toBe('First, changed')
  } finally { await p.context().close() }
}, 60_000)

const reach = (button: Locator) => button.evaluate(async (e) => {
  // The bar is as tall as it gets once it has come in.
  await Promise.all(document.querySelector('.footer')!.getAnimations({ subtree: true }).filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})))
  const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2
  const far = (dx: number, dy: number) => { let n = 0; while (n < 60) { const at = document.elementFromPoint(x + dx * n, y + dy * n); if (at !== e && !e.contains(at)) break; n++ } return n }
  return [far(1, 0) + far(-1, 0) - 1, far(0, 1) + far(0, -1) - 1]
})

test.skipIf(!behaviour)('a finger finds the bar\'s button and Save, and files wait out of sight', async () => {
  const { p, ids: [mine], field, save } = await open('Fingers', ['Some words'])
  try {
    await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('plan') })
    await p.locator('.upload-row').waitFor()
    await edit(p, mine!)
    await field.waitFor()
    expect(await p.locator('.upload-row').isVisible()).toBe(false)
    // Nor is their room there: the line that says who works stands on the box, not in it.
    const [line, bar] = [await p.locator('.footer > .status-line').boundingBox(), await p.locator('.composer-box').boundingBox()]
    expect(line!.y + line!.height).toBeLessThanOrEqual(bar!.y + 1)
    for (const button of [save, p.getByRole('button', { name: 'Cancel edit' })]) {
      const size = await reach(button)
      expect(Math.min(...size), `${await button.getAttribute('aria-label')} ${size}`).toBeGreaterThanOrEqual(40)
    }
    await p.getByRole('button', { name: 'Cancel edit' }).tap()
    await expect.poll(() => p.locator('.upload-row').isVisible()).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the bar of a reply has the same reach for a finger', async () => {
  const { p, thread } = await open('Reply bar', ['Mine'])
  try {
    const sent = await thread.send('From the agent')
    const words = p.locator(`#m-${sent.id} .markdown`).first()
    await words.waitFor()
    await words.dispatchEvent('contextmenu', { button: 2, clientX: 200, clientY: 400 })
    await p.locator('.sheet-layer .sheet-item').filter({ hasText: /^Reply$/ }).tap()
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })
    for (const button of [p.locator('.reply-ping'), p.getByRole('button', { name: 'Cancel reply' })]) {
      const size = await reach(button)
      expect(Math.min(...size), `${await button.getAttribute('class')} ${size}`).toBeGreaterThanOrEqual(40)
    }
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: the edit itself, heard of before its answer, is not called a change by somebody else`, async () => {
  const p = await f.page(size, {}, size === 'phone' ? PHONE : {}), { id } = await f.demo.kimaki.threads.create({ name: 'Heard first' })
  try {
    await f.go(p, `#/c/${id}`)
    const mine = await post(p, id, 'Before'), row = p.locator(`#m-${mine}`)
    await row.waitFor()
    let answer!: () => void
    const held = new Promise<void>((r) => { answer = r })
    await p.route(`**/messages/${mine}`, async (r) => {
      if (r.request().method() !== 'PATCH') return r.continue()
      const response = await r.fetch()
      await held
      await r.fulfill({ response })
    })
    if (size === 'phone') await edit(p, mine)
    else await p.locator('.composer textarea').first().press('ArrowUp')
    const field = p.locator('.composer[data-edit] textarea, .edit-box textarea')
    await field.fill('After')
    await p.evaluate(() => { new MutationObserver(() => { if (document.body.textContent!.includes('Message changed')) document.body.dataset['said'] = '' }).observe(document.body, { childList: true, subtree: true, characterData: true }) })
    if (size === 'phone') await p.getByRole('button', { name: 'Save', exact: true }).tap()
    else await field.press('Enter')
    await expect.poll(async () => (await f.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: mine } })).content).toBe('After')
    await p.waitForTimeout(500)
    expect(await p.evaluate(() => 'said' in document.body.dataset), 'called a change by somebody else').toBe(false)
    answer()
    await field.waitFor({ state: 'detached' })
    await row.getByText('After', { exact: true }).waitFor()
    expect(await p.evaluate(() => 'said' in document.body.dataset)).toBe(false)
  } finally { await p.context().close() }
}, 60_000)
