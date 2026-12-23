// A chat with no message box: Reply and Mention did nothing there, by menu, toolbar, key or swipe, and the Workspace
// offered to write into the box that is not there. Each now asks one rule (web/src/takes-message.ts), which says why.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold, thread: string, message: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Nightly log' })
  thread = t.id
  message = (await t.send('The build is green.')).id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const NO_WRITING = String(P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY)
const STATES = {
  'an output feed': [{ output: true }, 'Output only'],
  'a locked thread': [{ permissions: NO_WRITING, thread_metadata: { archived: false, locked: true, auto_archive_duration: 1440, archive_timestamp: new Date(0).toISOString() } }, 'This thread is locked'],
  'a thread he may only read': [{ permissions: NO_WRITING }, 'You can’t send messages here'],
  'a chat whose machine takes none': [{ note: 'This agent takes no messages here' }, 'This agent takes no messages here'],
} as const

const open = async (size: 'desktop' | 'phone', patch: object) => {
  const p = await f.page(size, {}, size === 'phone' ? { ios: true } : {})
  await rewriteState(p, (state) => ({ ...state, threads: state.threads.map((t) => t.id === thread ? { ...t, ...patch } : t) }))
  await f.go(p, `#/c/${thread}`)
  await p.locator(`#m-${message}`).waitFor()
  expect(await p.locator('.composer textarea').count()).toBe(0)
  return p
}
const menu = async (p: Page) => {
  await p.locator(`#m-${message}`).dispatchEvent('contextmenu', { clientX: 300, clientY: 400 })
  await p.locator('.sheet .sheet-item').first().waitFor()
  return p.locator('.sheet .sheet-item')
}

for (const [name, [patch, why]] of Object.entries(STATES)) for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`${size}, ${name}: Reply says why it cannot, and nothing else offers to write`, async () => {
    const p = await open(size, patch)
    try {
      const rows = await menu(p), reply = rows.filter({ hasText: /^Reply/ })
      expect(await reply.isDisabled()).toBe(true)
      expect((await reply.innerText()).replace(/\s+/g, ' ').trim()).toBe(`Reply ${why}`)
      expect(await rows.filter({ hasText: /^Mention$/ }).count()).toBe(0)
      if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/${size}-${name.replace(/\W+/g, '-')}.png` })
      await p.keyboard.press('Escape')
      await p.locator('.sheet').waitFor({ state: 'detached' })
      const row = p.locator(`#m-${message}`)
      expect(await row.getAttribute('data-reply'), 'a swipe').toBeNull()
      if (size === 'phone') return
      await row.hover()
      await row.locator('.message-actions').getByRole('button', { name: 'More', exact: true }).waitFor()
      expect(await row.locator('.message-actions').getByRole('button', { name: 'Reply' }).count()).toBe(0)
      for (const key of ['r', 'q']) {
        await row.focus()
        await row.press(key)
        await p.locator('.snackbar', { hasText: why }).first().waitFor()
      }
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!behaviour)('a stopped site in a thread he may only read: it says so, and offers nothing it cannot do', async () => {
  const p = await f.page('desktop')
  try {
    const site = { id: 'docs', kind: 'site', title: 'Docs site', v: 1, machine: 'kimaki', updated_at: new Date().toISOString(), seen_v: 1, versions: [], site: { status: 'stopped', port: 4321, path: '/', url: 'http://127.0.0.1:49152/' } }
    await rewriteState(p, (state) => ({ ...state, threads: state.threads.map((t) => t.id === thread ? { ...t, permissions: NO_WRITING } : t) }))
    await p.route(`**/client/threads/${thread}/workspace`, (r) => r.fulfill({ json: { thread_id: thread, items: [site] } }))
    await f.go(p, `#/c/${thread}?w=docs`)
    const pop = p.locator('.workspace-pop')
    await pop.getByText('The site has stopped.').waitFor()
    expect(await pop.getByRole('button', { name: 'Ask to restart' }).count()).toBe(0)
    expect(await pop.innerText()).toContain('You can’t send messages here.')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a chat that takes no message is no place to forward to; an output feed is', async () => {
  for (const [patch, there] of [[{ note: 'This agent takes no messages here' }, false], [{ output: true }, true]] as const) {
    const p = await f.page('desktop')
    try {
      await rewriteState(p, (state) => ({ ...state, threads: state.threads.map((t) => t.id === thread ? { ...t, ...patch } : t) }))
      await f.go(p, `#/c/${f.demo.website.id}`)
      const row = p.locator('.chat-history .message').first()
      await row.waitFor()
      await row.hover()
      await row.locator('.message-actions').getByRole('button', { name: 'Forward' }).click()
      const dialog = p.getByRole('dialog', { name: /Forward/ })
      await dialog.getByRole('textbox').first().fill('Nightly log')
      if (there) await dialog.getByText('Nightly log').first().waitFor()
      else { await p.waitForTimeout(300); expect(await dialog.getByText('Nightly log').count()).toBe(0) }
    } finally { await p.context().close() }
  }
}, 60_000)
