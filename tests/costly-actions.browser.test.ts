// What a key may press in a menu or a question (Sheet.tsx, own-press.ts). Two rules, each with its keyboard case here:
// 1. The key that opened a sheet never presses what the sheet holds: a held Enter on the button that opens a
//    menu is not a press on the menu's first item, and the Enter that asks a question is not its answer.
// 2. A sheet with a costly action (it spends money, or acts on a machine or an account in a way this app
//    cannot take back) never opens with the keyboard on that action: it starts on its own card, and the
//    action is pressed only once the keyboard was moved onto it.
// A question whose answer stays inside the app (Delete message?) still takes a second Enter, as Discord's.
import path from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, shots, startFold, type Fold } from './fold-kit.ts'
import { seedUsage } from './usage-fixture.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await seedUsage(f)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// Where the keyboard is: on a sheet's own card, or on one of its items (by its words).
const focus = (p: Page) => p.evaluate(() => {
  const at = document.activeElement
  return { card: Boolean(at?.classList.contains('sheet')), item: at?.classList.contains('sheet-item') ? (at.querySelector('.sheet-item-text')?.firstChild?.textContent ?? '') : null }
})
// Enter pressed again, then held (the repeats a held key sends), then let go.
async function enterAgainAndHeld(p: Page) {
  await p.keyboard.press('Enter')
  await held(p)
  await p.keyboard.up('Enter')
}
// Enter held: its first down is the press, the rest are repeats.
async function held(p: Page) {
  await p.keyboard.down('Enter')
  await p.keyboard.down('Enter')
  await p.keyboard.down('Enter')
  await p.waitForTimeout(300)
}
// The keyboard moved down to the item with these words.
async function down(p: Page, words: string) {
  for (let i = 0; i < 24 && (await focus(p)).item !== words; i++) await p.keyboard.press('ArrowDown')
  expect((await focus(p)).item).toBe(words)
}
const question = (p: Page, title: string | RegExp): Locator => p.locator('.sheet-layer', { has: p.locator('.sheet-title', { hasText: title }) })

test.skipIf(!ready)('Usage: a held Enter on More presses nothing in its menu, and Sign out never opens under the keyboard', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    const asked: string[] = []
    await p.route('**/client/usage/plans/**', async (r) => {
      const body = r.request().postDataJSON() as { machines: string[] }
      asked.push(`${r.request().method()} ${decodeURIComponent(new URL(r.request().url()).pathname)} ${body.machines.join(',')}`)
      await r.fulfill({ json: { results: body.machines.map((machine) => ({ machine, ok: true })) } })
    })
    await f.go(p, '#/overview')
    await p.locator('.machines-button').first().click()
    await p.getByRole('tab', { name: 'Usage' }).click()
    // A Claude login active on alpha and only saved on beta: its menu starts with "Make active on beta".
    const card = p.locator('.machines-panel .db-acct', { has: p.locator('.db-acct-kind', { hasText: 'Claude Ultra login' }) }).filter({ hasText: 'blake@example.test' })
    const more = card.getByRole('button', { name: /^More for / })
    await more.waitFor()
    await more.focus()
    // Enter held on More: the menu opens on its first item, and the repeats do not press it.
    await p.keyboard.down('Enter')
    await expect.poll(() => focus(p)).toEqual({ card: false, item: 'Make active on beta' })
    await held(p)
    await p.keyboard.up('Enter')
    expect(asked).toEqual([])
    expect(await focus(p)).toEqual({ card: false, item: 'Make active on beta' })

    // Sign out asks first. Its answers are costly: the question starts on its card.
    await down(p, 'Sign out')
    await p.keyboard.press('Enter')
    const q = question(p, 'Sign out of blake@example.test?')
    await q.waitFor()
    await expect.poll(() => focus(p)).toEqual({ card: true, item: null })
    await enterAgainAndHeld(p)
    expect(asked).toEqual([])
    await q.waitFor()
    // Moved onto an answer and pressed there, it is the answer.
    await down(p, 'Sign out on all 2 machines')
    await p.keyboard.press('Enter')
    await expect.poll(() => asked).toEqual(['DELETE /client/usage/plans/claude:blake alpha,beta'])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('a service: Restart asks, and its answer never opens under the keyboard', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    const service = { unit: 'sample.service', kind: 'service', status: 'running', sub: 'running', description: 'A sample service', threads: [], since: new Date().toISOString(), restarts: 0, enabled: true, transient: false }
    const asked: string[] = []
    await p.route('**/client/services', (r) => r.fulfill({ json: { available: true, services: [service] } }))
    await p.route('**/client/services/*/events', (r) => r.fulfill({ json: { events: [] } }))
    await p.route((url) => /\/client\/services\/[^/]+\/(start|stop|restart)$/.test(url.pathname), async (r) => {
      asked.push(`${r.request().method()} ${new URL(r.request().url()).pathname}`)
      await r.fulfill({ json: { services: [service] } })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.machines-button').first().click()
    const panel = p.locator('.machines-panel')
    await panel.getByRole('tab', { name: 'Services', exact: true }).click()
    await panel.locator('.service-row').first().click()
    const restart = p.locator('.service-actions').getByRole('button', { name: 'Restart', exact: true })
    await restart.waitFor()
    // Its history is in, so the buttons stay where they are.
    await p.locator('.service-detail').getByText('Nothing recorded yet.').waitFor()
    await restart.focus()
    await p.keyboard.press('Enter')
    const q = question(p, /^Restart sample/)
    await q.waitFor()
    await expect.poll(() => focus(p)).toEqual({ card: true, item: null })
    // Asked by a key (no pointer, so no position of a click), the question sits by its button, not in the window's corner.
    if (shots) await p.screenshot({ path: path.join(shots, 'service-question-by-key.png') })
    const [from, card] = [await restart.boundingBox(), await q.locator('.sheet').boundingBox()]
    const apart = Math.max(card!.y - (from!.y + from!.height), from!.y - (card!.y + card!.height))
    expect({ under: apart >= 0 && apart <= 16, inLine: Math.abs(card!.x - from!.x) <= 16 }).toEqual({ under: true, inLine: true })
    await enterAgainAndHeld(p)
    expect(asked).toEqual([])
    await q.waitFor()
    await down(p, 'Restart')
    await p.keyboard.press('Enter')
    await expect.poll(() => asked).toEqual(['POST /client/services/sample.service/restart'])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('an iPad with a keyboard: a job\'s menu never opens under the keyboard on Cancel Job', async () => {
  const t = await f.demo.kimaki.threads.create({ name: 'Cancel by keyboard' })
  const message = await t.send('Review files')
  const reported = await fetch(`${f.origin}/hub/jobs/${t.id}/review`, {
    method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' },
    body: JSON.stringify({ label: 'Review files', message_id: message.id, run_id: `review_${message.id}`, at: 1, value: 7, max: 16, cancellable: true }),
  })
  expect(reported.status).toBe(200)
  const p = await f.page({ width: 1024, height: 768 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    const asked: string[] = []
    p.on('request', (r) => { if (r.url().endsWith(`/client/threads/${t.id}/jobs/review/cancel`)) asked.push(r.method()) })
    await f.go(p, `#/c/${t.id}`)
    await p.locator('.strip-count').click()
    const list = p.locator('.waiting-jobs')
    await list.locator('.job-row').first().waitFor()
    // The row's menu by the keyboard: its one action is Cancel Job, and the menu starts on its card.
    const actions = list.getByRole('button', { name: 'Actions for Review files' })
    await actions.focus()
    await p.keyboard.press('Enter')
    await p.locator('.sheet[role=menu]').getByRole('menuitem', { name: 'Cancel Job', exact: true }).waitFor()
    await expect.poll(() => focus(p)).toEqual({ card: true, item: null })
    await enterAgainAndHeld(p)
    expect(asked).toEqual([])
    await down(p, 'Cancel Job')
    await p.keyboard.press('Enter')
    // A cancelled job is gone for good, so it asks first: the Enter that picked it answers nothing, and the question
    // starts on its card too.
    await question(p, 'Cancel this job?').waitFor()
    await expect.poll(() => focus(p)).toEqual({ card: true, item: null })
    await enterAgainAndHeld(p)
    expect(asked).toEqual([])
    await down(p, 'Cancel Job')
    await p.keyboard.press('Enter')
    await expect.poll(() => asked).toEqual(['POST'])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('Delete message: the Enter that picks it does not answer the question, and a second Enter does', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.evaluate((id) => fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'zz-held-enter' }) }), f.demo.thread.id)
    // Exact text: the demo bot answers with "Got it: zz-held-enter".
    const msg = p.locator('.message').filter({ has: p.getByText('zz-held-enter', { exact: true }) })
    await msg.waitFor()
    await msg.click({ button: 'right' })
    await p.locator('.sheet[role=menu] .sheet-item').first().waitFor()
    await down(p, 'Delete Message')
    // Enter held on Delete Message: the question opens with the keyboard on Delete, and the repeats do not press it.
    await p.keyboard.down('Enter')
    const q = question(p, 'Delete message?')
    await q.waitFor()
    await expect.poll(() => focus(p)).toEqual({ card: false, item: 'Delete' })
    await held(p)
    await p.keyboard.up('Enter')
    await q.waitFor()
    expect(await msg.count()).toBe(1)
    // A second press of Enter answers it, as on Discord.
    await p.keyboard.press('Enter')
    await msg.waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 90_000)
