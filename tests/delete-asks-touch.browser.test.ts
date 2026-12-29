// Before a message is deleted on a phone and a tablet, Discord's own question in our drawer: its words, the message as the chat has
// it, Yes and No. Every other "Are you sure?" there has the grey word that leaves it under its answer; a computer's card has none.
import { afterAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { atRest, behaviour, startFold, type Fold } from './fold-kit.ts'

let made: Promise<Fold> | undefined
const fold = () => (made ??= startFold())
afterAll(async () => { await (await made)?.stop() })

const box = (...texts: string[]) => ({ type: 17, components: texts.map((content) => ({ type: 10, content })) })
const drawer = (p: Page) => p.locator('.sheet-layer.phone .sheet.confirm')
const menu = async (p: Page, id: string, item: string) => {
  await p.locator(`#m-${id}`).scrollIntoViewIfNeeded()
  await p.locator(`#m-${id} .message-body`).click({ button: 'right', position: { x: 60, y: 8 } })
  await p.getByRole('menuitem', { name: item, exact: true }).evaluate((el) => (el as HTMLElement).click())
  await drawer(p).waitFor()
  await atRest(p)
}

for (const [device, size] of [['phone', 'phone'], ['iPad', { width: 1032, height: 1376 }]] as const)
  test.skipIf(!behaviour)(`${device}: the question has the message in it, still and whole, and is answered with Yes or No`, async () => {
    const f = await fold(), at = f.demo.website, p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      const long = await at.send(`**Harbour desk:** ${'the later ferry has room for all of us. '.repeat(14)}`), short = await at.send('On the quay'), table = await at.send({ components: [box('## Berths', 'Heron: 4')], flags: 32768 } as never)
      await f.go(p, `#/c/${at.id}`)
      await p.locator(`#m-${table.id}`).waitFor()
      const asked = (id: string) => drawer(p).evaluate((el, id) => {
        const still = el.querySelector<HTMLElement>('.still-message')!, box = still.getBoundingClientRect(), face = still.querySelector('.avatar')!.getBoundingClientRect()
        const [yes, no] = [...el.querySelectorAll<HTMLElement>('.sheet-answers > button')].map((b) => ({ says: b.textContent, ...b.getBoundingClientRect().toJSON() as DOMRect, back: getComputedStyle(b).backgroundColor }))
        const accent = document.createElement('i'); accent.style.color = 'var(--accent)'; el.append(accent)
        const own = getComputedStyle(accent).color; accent.remove()
        return {
          title: el.querySelector('.sheet-title')!.textContent, line: el.querySelector('.sheet-sub')!.textContent, face: [Math.round(face.width), Math.round(face.left - box.left)], who: still.querySelector('.author')!.textContent,
          words: still.innerText.includes((document.querySelector(`#m-${id} .markdown`) as HTMLElement).innerText.slice(0, 20)), cut: still.hasAttribute('data-fades'), inert: still.inert, ids: still.querySelectorAll('[id]').length, tall: Math.round(box.height),
          answers: [yes!.says, no!.says], same: yes!.width === no!.width && yes!.height === no!.height && no!.top > yes!.bottom, accent: yes!.back === own, over: still.scrollWidth <= still.clientWidth,
        }
      }, id)
      const all = { title: 'Delete Message', line: 'Are you sure you want to delete this message?', face: [40, 8], who: 'Workstation', words: true, inert: true, ids: 0, answers: ['Yes', 'No'], same: true, accent: true, over: true }
      await menu(p, long.id, 'Delete Message')
      expect(await asked(long.id)).toEqual({ ...all, cut: true, tall: 160 })
      await p.getByRole('button', { name: 'No', exact: true }).tap()
      await drawer(p).waitFor({ state: 'detached' })
      await menu(p, table.id, 'Delete Message')
      expect(await asked(table.id)).toMatchObject({ ...all, cut: false })
      await p.goBack()
      await drawer(p).waitFor({ state: 'detached' })
      await menu(p, short.id, 'Delete Message')
      const small = await asked(short.id)
      expect(small).toMatchObject({ ...all, cut: false })
      expect(small.tall).toBeLessThan(60)
      expect(await p.locator(`#m-${short.id}, #m-${long.id}, #m-${table.id}`).count()).toBe(3)
      // Real keys: Enter answers, and it is gone once.
      await p.waitForTimeout(350)
      await p.keyboard.press('Enter')
      await p.locator(`#m-${short.id}`).waitFor({ state: 'detached' })
      await drawer(p).waitFor({ state: 'detached' })
      expect(await p.locator(`#m-${long.id}, #m-${table.id}`).count()).toBe(2)
      // Several picked: the same question without one in it.
      await p.locator(`#m-${long.id} .message-body`).click({ button: 'right', position: { x: 60, y: 8 } })
      await p.getByRole('menuitem', { name: 'Select Messages' }).evaluate((el) => (el as HTMLElement).click())
      await p.locator(`[data-pick-id="${table.id}"]`).tap()
      await p.locator('.selection-dock .pick-delete').tap()
      await drawer(p).waitFor()
      await atRest(p)
      expect((await drawer(p).locator('.sheet-head').innerText()).trim()).toMatch(/^Delete Messages\s+Are you sure you want to delete these 2 messages\?$/)
      expect(await drawer(p).locator('.still-message').count()).toBe(0)
      await p.getByRole('button', { name: 'Yes', exact: true }).tap()
      await p.locator(`#m-${long.id}, #m-${table.id}`).first().waitFor({ state: 'detached' })
    } finally { await p.context().close() }
  }, 90_000)

test.skipIf(!behaviour)('the word that leaves a question is under its answer on a phone, reached by the keys, and never the same as the answer’s', async () => {
  const f = await fold(), at = f.demo.website, p = await f.page('phone', { theme: 'dark' }, { touch: true, ios: true })
  try {
    const m = await at.send('Pin me to the mast')
    await f.go(p, `#/c/${at.id}`)
    await p.locator(`#m-${m.id}`).waitFor()
    await menu(p, m.id, 'Pin Message')
    const answers = drawer(p).locator('.sheet-answers > button')
    expect(await answers.allTextContents()).toEqual([expect.stringMatching(/^Pin/), 'Cancel'])
    await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowDown')
    expect(await p.evaluate(() => document.activeElement?.textContent)).toBe('Cancel')
    await p.keyboard.press('Enter')
    await drawer(p).waitFor({ state: 'detached' })
    expect(await at.messages.fetchPinned().then((all) => all.has(m.id))).toBe(false)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer asks as before: the words in one line, Delete in a row, no second button to see', async () => {
  const f = await fold(), at = f.demo.website, p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    const m = await at.send('Leave the lamp on')
    await f.go(p, `#/c/${at.id}`)
    await p.locator(`#m-${m.id}`).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Delete Message' }).click()
    const card = p.getByRole('alertdialog', { name: 'Delete message?' })
    await card.waitFor()
    expect((await card.innerText()).trim()).toMatch(/^Delete message\?\s+Leave the lamp on\s+Delete$/)
    expect(await card.locator('.sheet-no, .still-message').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
