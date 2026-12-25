// Renaming a thread in the chat header, when the hub refuses the name or cannot be reached: the
// name he typed is not lost. The field comes back holding it, the reason is shown, and the thread
// keeps its old name until a save succeeds. When he has gone to another chat meanwhile, the failure
// names the thread and the name waits for him there, in memory only, for his account only, until it is
// saved or cancelled. Both engines (FOLD_ENGINE=webkit).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { snowflake } from '../src/config.ts'
import { behaviour, startFold, type Fold, type Size } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (behaviour) f = await startFold()
}, 60_000)
afterAll(async () => {
  await f?.stop()
})

const named = async (id: string) => (await f.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id } })).name

const why = { refused: 'You cannot rename this thread.', unreachable: 'Couldn’t connect to the hub.' }
type Failure = keyof typeof why
// What the hub refuses is sent once; what gets no answer goes once more by itself, and is given up when that fails too.
const tries = { refused: 1, unreachable: 2 }

for (const failure of ['refused', 'unreachable'] as const) {
  test.skipIf(!behaviour)(`header rename: a ${failure} save gives the typed name back`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `Name before ${failure}` })
    await f.hub.events.flush()
    const p = await f.page('desktop')
    const id = thread.id
    const before = await named(id)
    const name = `Renamed while ${failure}`
    const sent: string[] = []
    let fail = true
    try {
      await p.route(`**/client/channels/${id}`, (r) => {
        if (r.request().method() !== 'PATCH') return r.fallback()
        sent.push(r.request().postDataJSON().name)
        if (!fail) return r.fallback()
        return failure === 'refused' ? r.fulfill({ status: 403, json: { error: 'You cannot rename this thread.' } }) : r.abort()
      })
      await f.go(p, `#/c/${id}`)
      await p.locator('.chat-header').getByRole('button', { name: 'More' }).first().click()
      await p.getByRole('menuitem', { name: 'Rename' }).click()
      const field = p.locator('.chat-titles input.rename')
      await expect.poll(() => field.inputValue()).toBe(before)
      await field.fill(name)
      await field.press('Enter')
      await p.getByText(`Thread not renamed. ${why[failure]}`, { exact: true }).waitFor()
      const failed = Array(tries[failure]).fill(name)
      expect(sent).toEqual(failed)
      // Not saved: the field is back with what he typed, and the thread is as it was.
      await field.waitFor()
      expect(await field.inputValue()).toBe(name)
      expect(await named(id)).toBe(before)

      // Saving again once the hub takes it renames the thread and closes the field.
      fail = false
      await field.press('Enter')
      await expect.poll(() => sent).toEqual([...failed, name])
      await expect.poll(() => named(id)).toBe(name)
      await field.waitFor({ state: 'detached' })
      expect(await p.locator('.chat-titles input.rename').count()).toBe(0)
    } finally {
      await p.context().close()
    }
  }, 60_000)
}

// A thread whose first rename is held until `settle`, then fails; later ones reach the hub.
async function held(size: Size, failure: Failure, label: string) {
  const thread = await f.demo.kimaki.threads.create({ name: `Old name ${label}` })
  await f.hub.events.flush()
  const id = thread.id, before = (await named(id))!, typed = `Typed name ${label}`
  const p = await f.page(size)
  const gate = Promise.withResolvers<void>()
  const sent: string[] = []
  await p.route(`**/client/channels/${id}`, async (r) => {
    if (r.request().method() !== 'PATCH') return r.fallback()
    if (sent.push(r.request().postDataJSON().name) > tries[failure]) return r.fallback()
    await gate.promise
    return failure === 'refused' ? r.fulfill({ status: 403, json: { error: why.refused } }) : r.abort()
  })
  const field = p.locator('.chat-titles input.rename')
  // Within the page, as a tap on a row: never a reload.
  const to = async (chat: string, name: string) => {
    await p.evaluate((hash) => { location.hash = hash }, `#/c/${chat}`)
    await p.locator(`.composer textarea[aria-label*="${name}"], .composer textarea[placeholder*="${name}"]`).first().waitFor()
  }
  const choose = async () => {
    if (size === 'phone') {
      await p.locator('.chat-header .chat-title').tap()
      await p.getByRole('button', { name: 'More options' }).tap()
      await p.getByRole('menuitem', { name: 'Rename' }).tap()
    } else {
      await p.locator('.chat-header').getByRole('button', { name: 'More' }).first().click()
      await p.getByRole('menuitem', { name: 'Rename' }).click()
    }
  }
  const rename = async () => {
    await f.go(p, `#/c/${id}`)
    await choose()
    await expect.poll(() => field.inputValue()).toBe(before)
    expect(await focused(p)).toBe(true)
    await field.fill(typed)
    await field.press('Enter')
    await expect.poll(() => sent).toEqual([typed])
  }
  return { p, id, before, typed, sent, field, choose, rename, settle: gate.resolve, away: () => to(f.demo.website.id, 'website'), back: () => to(id, 'Old name') }
}
const focused = (p: Page) => p.evaluate(() => document.activeElement?.matches('input.rename') ?? false)
const kept = (p: Page) => p.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))

for (const size of ['desktop', 'phone'] as const) for (const failure of ['refused', 'unreachable'] as const) {
  test.skipIf(!behaviour)(`header rename, ${size}: ${failure} after he left the chat, the name waits for him there`, async () => {
    const s = await held(size, failure, `${size} ${failure}`)
    try {
      await s.rename()
      await s.away()
      s.settle()
      await s.p.getByText(`“${s.before}” not renamed. ${why[failure]}`, { exact: true }).waitFor()
      expect(await s.field.count()).toBe(0)
      // Read and put away: it stands over the head of a window.
      await s.p.locator('.snackbar').getByRole('button', { name: 'Dismiss' }).click()

      // Back in the chat, the name is in the field, which does not take what he types next.
      await s.back()
      await expect.poll(() => s.field.inputValue()).toBe(s.typed)
      expect(await focused(s.p)).toBe(false)
      // That once. After it the thread shows its name as ever, and his waits for him to choose Rename.
      await s.away()
      await s.back()
      await s.p.locator('.chat-title', { hasText: s.before }).waitFor()
      expect(await s.field.count()).toBe(0)
      await s.choose()
      await expect.poll(() => s.field.inputValue()).toBe(s.typed)
      expect(await focused(s.p)).toBe(true)
      expect(await kept(s.p)).not.toContain(s.typed)
      const failed = Array(tries[failure]).fill(s.typed)
      expect(s.sent).toEqual(failed)
      expect(await named(s.id)).toBe(s.before)

      // Saved: it is not offered again.
      await s.field.click()
      await s.field.press('Enter')
      await expect.poll(() => named(s.id)).toBe(s.typed)
      await s.away()
      await s.p.evaluate((hash) => { location.hash = hash }, `#/c/${s.id}`)
      await s.p.locator('.chat-title', { hasText: s.typed }).waitFor()
      expect(await s.field.count()).toBe(0)
      expect(s.sent).toEqual([...failed, s.typed])
    } finally {
      s.settle()
      await s.p.context().close()
    }
  }, 60_000)
}

test.skipIf(!behaviour)('a name given back keeps his edits, and Escape cancels it for good', async () => {
  const s = await held('desktop', 'refused', 'cancelled')
  try {
    await s.rename()
    await s.away()
    s.settle()
    // The way back the failure offers.
    await s.p.getByRole('button', { name: 'Open', exact: true }).click()
    await expect.poll(() => s.field.inputValue()).toBe(s.typed)
    await s.field.fill(`${s.typed}, edited`)
    await s.p.evaluate(() => { location.hash = '#/' })
    await s.away()
    await s.back()
    await s.choose()
    await expect.poll(() => s.field.inputValue()).toBe(`${s.typed}, edited`)
    await s.field.press('Escape')
    await s.field.waitFor({ state: 'detached' })
    await s.away()
    await s.back()
    await s.p.locator('.chat-title', { hasText: s.before }).waitFor()
    expect(await s.field.count()).toBe(0)
    expect(s.sent).toEqual([s.typed])
  } finally {
    s.settle()
    await s.p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('a name given back is his account’s only, and a reload, as signing out does, forgets it', async () => {
  const s = await held('desktop', 'refused', 'accounts')
  const other = snowflake()
  let account: 'his' | 'other' = 'his'
  const change = async (to: typeof account) => {
    account = to
    const reply = s.p.waitForResponse('**/client/state')
    f.hub.events.send('GUILD_CREATE', { id: f.demo.website.guildId })
    await (await reply).finished()
    await expect.poll(() => s.p.locator('.user-panel-me small').innerText()).toBe(to)
    // The app leaves the chat with the account.
    await s.back()
  }
  try {
    await rewriteState(s.p, (state) => {
      if (account === 'other') {
        state.users.push({ ...state.users.find((u) => u.id === state.me.id)!, id: other, global_name: 'Other viewer' })
        state.me.id = other
      }
      return { ...state, device: { id: 'shared-id', name: account } }
    })
    await s.rename()
    await change('other')
    const reply = s.p.waitForEvent('requestfinished', (r) => r.method() === 'PATCH')
    s.settle()
    await reply
    await s.p.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    expect(await s.p.getByText(/not renamed/).count()).toBe(0)
    expect(await s.field.count()).toBe(0)
    await change('his')
    await expect.poll(() => s.field.inputValue()).toBe(s.typed)
    await change('other')
    expect(await s.field.count()).toBe(0)
    // Offered once: this time it waits for him to choose Rename.
    await change('his')
    await s.choose()
    await expect.poll(() => s.field.inputValue()).toBe(s.typed)
    await s.p.reload()
    await s.p.locator('.chat-title', { hasText: s.before }).waitFor()
    expect(await s.field.count()).toBe(0)
    expect(s.sent).toEqual([s.typed])
  } finally {
    s.settle()
    await s.p.context().close()
  }
}, 60_000)
