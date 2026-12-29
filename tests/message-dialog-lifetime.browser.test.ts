// What the message menu opens belongs to the message as the reader saw it. An edit, a removal or
// another account retires a confirmation, a picker or a dialog that would act on it; an unrelated
// arrival leaves it alone. Every write is intercepted and recorded, nothing reaches the hub.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })
const settle = (p: Page) => p.evaluate(async () => {
  await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  await Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished))
})

async function setup(phone: boolean, channel = false) {
  // A thread cannot hold another thread: Create Thread is tried in a channel.
  const thread = channel ? f.demo.website as unknown as Awaited<ReturnType<typeof f.demo.kimaki.threads.create>> : await f.demo.kimaki.threads.create({ name: 'Message lifetime' })
  const other = await thread.send('Original words')
  const p = await f.page(phone ? 'phone' : 'desktop', { theme: phone ? 'dark' : 'vocorum' }, phone ? { ios: true, touch: true } : {})
  const writes: string[] = []
  await p.route('**/client/**', r => {
    const req = r.request()
    if (req.method() === 'GET') return r.fallback()
    writes.push(`${req.method()} ${new URL(req.url()).pathname.replace(/\d{6,}/g, n => n === other.id ? 'TARGET' : n === thread.id ? 'THREAD' : 'ID')}`)
    return r.fulfill({ json: { id: '1', channel_id: thread.id } })
  })
  await f.go(p, `#/c/${thread.id}`)
  const row = p.locator(`#m-${other.id}`)
  await row.waitFor()
  const item = (name: string) => p.getByRole('menuitem', { name, exact: true })
  const menu = async () => {
    await row.locator('.markdown').first().click({ button: 'right', position: { x: 9, y: 9 } })
    await item('Forward').waitFor()
  }
  const close = async () => {
    try { expect.soft(await p.locator('.reply-ping').count()).toBe(0) } finally {
      await p.context().route('**/*', r => r.abort().catch(() => {}))
      await p.unrouteAll({ behavior: 'wait' })
      await p.context().close()
    }
  }
  return { p, thread, other, row, item, menu, writes, close }
}
type S = Awaited<ReturnType<typeof setup>>

async function hold(s: S, button: Locator, phone: boolean) {
  if (phone) {
    const el = (await button.elementHandle())!
    const pointer = { bubbles: true, pointerType: 'touch', pointerId: 15, isPrimary: true }
    await el.dispatchEvent('pointerdown', pointer)
    return async () => {
      await el.dispatchEvent('pointerup', pointer)
      await el.dispatchEvent('click', { bubbles: true, cancelable: true, detail: 1 })
    }
  }
  await button.hover()
  await s.p.mouse.down()
  return () => s.p.mouse.up()
}
const edited = 'Words he did not see'
async function change(s: S, kind: 'edit' | 'delete' | 'arrival') {
  if (kind === 'edit') {
    await s.other.edit(edited)
    await s.row.getByText(edited).first().waitFor()
  } else if (kind === 'delete') {
    await s.other.delete()
    await s.row.waitFor({ state: 'detached' })
  } else {
    const next = await s.thread.send('An unrelated arrival')
    await s.p.locator(`#m-${next.id}`).waitFor()
  }
  await settle(s.p)
}

async function forward(s: S) {
  await s.menu()
  await s.item('Forward').click()
  const dialog = s.p.getByRole('dialog', { name: 'Forward To' })
  await dialog.waitFor()
  await dialog.getByRole('option').first().click()
  const send = dialog.getByRole('button', { name: 'Send' })
  await expect.poll(() => send.isEnabled()).toBe(true)
  return { dialog, send }
}
async function startThread(s: S) {
  await s.menu()
  await s.item('Create Thread').click()
  const dialog = s.p.getByRole('dialog', { name: 'Create Thread' })
  await dialog.waitFor()
  await dialog.getByRole('textbox', { name: 'Thread Name' }).fill('Picked name')
  return { dialog, send: dialog.getByRole('button', { name: 'Create Thread' }) }
}
const forwards = (s: S) => s.writes.filter(w => w.startsWith('POST') && w.endsWith('/messages') && !w.includes('TARGET'))
const threads = (s: S) => s.writes.filter(w => w.endsWith('/TARGET/threads'))

for (const phone of [false, true]) {
  const size = phone ? 'phone' : 'desktop'
  for (const [name, open, sent] of [['Forward', forward, forwards], ['Create Thread', startThread, threads]] as const) {
    for (const input of ['after', 'held'] as const) {
      test.skipIf(!behaviour)(`lifetime ${size} ${name} retires on edit (${input})`, async () => {
        const s = await setup(phone, name === 'Create Thread')
        try {
          const { dialog, send } = await open(s)
          const lift = input === 'held' ? await hold(s, send, phone) : null
          await change(s, 'edit')
          await lift?.()
          if (!lift && await send.isVisible()) await send.click({ timeout: 1000 }).catch(() => {})
          await settle(s.p)
          expect(sent(s)).toEqual([])
          expect(await dialog.count()).toBe(0)
          expect(await s.p.evaluate(() => document.activeElement === document.body)).toBe(false)
        } finally { await s.close() }
      }, 30_000)
    }
    test.skipIf(!behaviour)(`lifetime ${size} ${name} goes with a removed message`, async () => {
      const s = await setup(phone, name === 'Create Thread')
      try {
        const { dialog } = await open(s)
        await change(s, 'delete')
        expect(await dialog.count()).toBe(0)
        expect(sent(s)).toEqual([])
      } finally { await s.close() }
    }, 30_000)
    test.skipIf(!behaviour)(`lifetime ${size} ${name} stays through an unrelated arrival and sends once`, async () => {
      const s = await setup(phone, name === 'Create Thread')
      try {
        const { dialog, send } = await open(s)
        await change(s, 'arrival')
        expect(await dialog.count()).toBe(1)
        await send.click()
        await expect.poll(() => sent(s).length).toBe(1)
        await expect.poll(() => dialog.count()).toBe(0)
      } finally { await s.close() }
    }, 30_000)
  }
  for (const kind of ['edit', 'delete'] as const) {
    test.skipIf(!behaviour)(`lifetime ${size} held Delete Message across ${kind}`, async () => {
      const s = await setup(phone)
      try {
        await s.menu()
        const lift = await hold(s, s.item('Delete Message'), phone)
        await change(s, kind)
        await lift()
        await settle(s.p)
        const question = s.p.locator('.sheet.confirm'), answer = question.getByRole('button', { name: phone ? 'Yes' : 'Delete', exact: true })
        if (kind === 'delete') expect(await question.count()).toBe(0)
        else {
          // The menu stays as the writer changes the message (menu-follows), and the question has the words that would go.
          await question.getByText(edited).first().waitFor()
          const press = await hold(s, answer, phone)
          await s.other.edit('Changed once more, as he answers')
          await s.row.getByText('Changed once more').first().waitFor()
          await press()
          await question.waitFor({ state: 'detached' })
        }
        expect(s.writes.filter(w => w.startsWith('DELETE'))).toEqual([])
      } finally { await s.close() }
    }, 30_000)
    test.skipIf(!behaviour)(`lifetime ${size} reaction picker across ${kind}`, async () => {
      const s = await setup(phone)
      try {
        await s.menu()
        if (phone) await s.p.locator('.sheet-quick.add').tap()
        else await s.item('Add Reaction').click()
        const picker = s.p.locator('.emoji-picker')
        await picker.waitFor()
        await change(s, kind)
        expect(await picker.count()).toBe(0)
        expect(s.writes.filter(w => w.includes('/reactions/'))).toEqual([])
      } finally { await s.close() }
    }, 30_000)
  }
  test.skipIf(!behaviour)(`lifetime ${size} the question has the words of now, also where they change as the menu goes`, async () => {
    const s = await setup(phone)
    try {
      await s.menu()
      // The change is drawn between the press and the question.
      await s.p.evaluate((id) => {
        const w = window as unknown as { asked: string[] }
        w.asked = []
        new MutationObserver(() => {
          const card = document.querySelector('.sheet.confirm')
          if (card) w.asked.push(`${card.textContent!.includes('Words he did not see')} ${document.getElementById(id)!.textContent!.includes('Words he did not see')}`)
        }).observe(document.body, { childList: true, subtree: true, characterData: true })
      }, `m-${s.other.id}`)
      await Promise.all([s.other.edit(edited), s.item('Delete Message').evaluate((el) => (el as HTMLElement).click())])
      await s.row.getByText(edited).first().waitFor()
      await settle(s.p)
      expect((await s.p.evaluate(() => (window as unknown as { asked: string[] }).asked)).filter((seen) => seen === 'false true')).toEqual([])
      expect(s.writes.filter(w => w.startsWith('DELETE'))).toEqual([])
    } finally { await s.close() }
  }, 30_000)
  test.skipIf(!behaviour)(`lifetime ${size} reaction picker stays as the message is written on`, async () => {
    const s = await setup(phone)
    try {
      const words = (await s.row.locator('.markdown').first().innerText()).trim()
      await s.menu()
      if (phone) await s.p.locator('.sheet-quick.add').tap()
      else await s.item('Add Reaction').click()
      const picker = s.p.locator('.emoji-picker')
      await picker.waitFor()
      await s.other.edit(`${words} and more of it`)
      await s.row.getByText('and more of it').first().waitFor()
      await settle(s.p)
      expect(await picker.count()).toBe(1)
    } finally { await s.close() }
  }, 30_000)
}
