// Keys that belong to one owner. An IME composition in the message box owns every key until it
// ends, including the app's navigation and history chords; a menu owns navigation keys; on a phone
// the software Return stays a new line through a switch and while editing, and hardware Enter sends or saves.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { appKeyboard, behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold, topic: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  const t = await f.demo.kimaki.threads.create({ name: 'Key owners' })
  await t.send('A message to act on')
  topic = t.id
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const draft = 'Draft in progress'
const frames = (p: Page) => p.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
type Chord = { altKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean }
const composing = (field: Locator, key: string, init: Chord = {}) => field.evaluate((el, a) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, isComposing: true, keyCode: 229, ...a })), { key, ...init })

async function open(p: Page) {
  const posts: string[] = []
  p.on('request', r => { if (r.method() === 'POST' && /\/client\/channels\/\d+\/messages$/.test(new URL(r.url()).pathname)) posts.push(r.url()) })
  await f.go(p, `#/c/${topic}`)
  const box = p.locator('.app > .chat .composer textarea').first()
  await box.click()
  await box.fill(draft)
  return { box, posts }
}
const view = (p: Page) => p.evaluate(() => ({
  hash: location.hash,
  panel: document.querySelector('.side-panel')?.className.match(/inbox|pins|members/)?.[0] ?? null,
  switcher: Boolean(document.querySelector('.switcher')),
  active: document.activeElement?.matches('.composer textarea') ? 'box' : document.activeElement?.tagName ?? null,
}))

const chords: Array<[string, Chord]> = [
  ['ArrowDown', { altKey: true }],
  ['ArrowUp', { altKey: true }],
  ['ArrowDown', { ctrlKey: true, altKey: true }],
  ['[', { ctrlKey: true }],
  ['PageUp', { shiftKey: true }],
  ['p', { ctrlKey: true }],
  ['u', { ctrlKey: true }],
  ['/', { ctrlKey: true }],
]
for (const [key, init] of chords) {
  const name = `${init.ctrlKey ? 'Ctrl+' : ''}${init.altKey ? 'Alt+' : ''}${init.shiftKey ? 'Shift+' : ''}${key}`
  test.skipIf(!behaviour)(`a composition owns ${name}`, async () => {
    const p = await f.page('desktop', {}, { windows: true })
    try {
      const { box, posts } = await open(p)
      const before = await view(p)
      await box.evaluate(el => { el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' })) })
      await composing(box, key, init)
      await frames(p)
      await p.waitForTimeout(150)
      const after = await view(p)
      console.log('measure', engine, name, JSON.stringify(before), JSON.stringify(after))
      expect.soft(after).toEqual(before)
      await box.evaluate(el => { el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' })) })
      expect(await box.inputValue()).toBe(draft)
      expect(posts).toEqual([])
    } finally { await p.context().close() }
  })
}

test.skipIf(!behaviour)('a message menu owns navigation and history keys, one at a time', async () => {
  const p = await f.page('desktop', {}, { windows: true })
  try {
    const { box, posts } = await open(p)
    const row = p.locator('.messages .message', { hasText: 'A message to act on' }).first()
    await row.click({ button: 'right', position: { x: 300, y: 8 } })
    const menu = p.locator('.sheet').first()
    await menu.waitFor()
    const before = (await view(p)).hash
    for (const k of ['Alt+ArrowDown', 'Control+Alt+ArrowDown', 'Control+p', 'Shift+PageUp']) {
      await p.keyboard.press(k)
      await frames(p)
      expect.soft((await view(p)).hash, k).toBe(before)
      expect.soft(await menu.count(), k).toBe(1)
      expect.soft((await view(p)).panel, k).toBe(null)
    }
    await p.keyboard.press('Control+[')
    await menu.waitFor({ state: 'detached' })
    await frames(p)
    expect((await view(p)).hash).toBe(before)
    expect(await box.inputValue()).toBe(draft)
    expect(posts).toEqual([])
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('phone app: software Return is a new line through dismissal and a switch, hardware Enter sends', async () => {
  const p = await f.page('phone', {}, { ios: true, touch: true })
  try {
    const { box, posts } = await open(p)
    await appKeyboard(p, 320)
    await p.keyboard.press('Enter')
    await p.keyboard.insertText('second')
    expect(await box.inputValue()).toBe(`${draft}\nsecond`)
    // Rapid switch with the keyboard still up: Return there is a new line too.
    await p.evaluate(id => { location.hash = `#/c/${id}` }, f.demo.website.id)
    await expect.poll(() => box.inputValue()).toBe('')
    await box.click()
    await box.fill('Other')
    await appKeyboard(p, 320)
    await p.keyboard.press('Enter')
    expect(await box.inputValue()).toBe('Other\n')
    expect(posts).toEqual([])
    // Dismissed: a hardware keyboard's Enter sends, Shift+Enter stays a new line.
    await appKeyboard(p, 0)
    await box.fill('Sent by hardware')
    await p.keyboard.press('Shift+Enter')
    expect(await box.inputValue()).toBe('Sent by hardware\n')
    await p.keyboard.press('Enter')
    await expect.poll(() => posts.length).toBe(1)
    await p.evaluate(id => { location.hash = `#/c/${id}` }, topic)
    await expect.poll(() => box.inputValue()).toBe(`${draft}\nsecond`)
    expect(posts).toHaveLength(1)
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('phone app: editing a message, software Return is a new line and saves nothing; hardware Enter saves', async () => {
  const p = await f.page('phone', {}, { ios: true, touch: true })
  const saves: string[] = []
  p.on('request', r => { if (r.method() === 'PATCH' && /\/messages\/\d+$/.test(new URL(r.url()).pathname)) saves.push(String((r.postDataJSON() as { content: string }).content)) })
  try {
    const { box } = await open(p)
    const { id } = await p.evaluate((channel) => fetch(`/client/channels/${channel}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'First line' }) }).then(r => r.json() as Promise<{ id: string }>), topic)
    const row = p.locator(`#m-${id}`), edit = p.locator('.composer[data-edit] textarea')
    await row.waitFor()
    await box.fill('')
    await box.press('ArrowUp')
    await edit.waitFor()
    await appKeyboard(p, 320)
    await edit.press('End')
    await edit.press('Enter')
    await edit.pressSequentially('second line')
    expect(await edit.inputValue()).toBe('First line\nsecond line')
    expect(saves).toEqual([])
    // Dismissed: a hardware keyboard's Enter saves.
    await appKeyboard(p, 0)
    await edit.press('Enter')
    await edit.waitFor({ state: 'detached' })
    expect(saves).toEqual(['First line\nsecond line'])
  } finally { await p.context().close() }
})
