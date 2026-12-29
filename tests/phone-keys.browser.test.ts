// The phone's own keyboard in our fields. What each of its acts sends to the page is WebKit's own order (WKContentViewInteraction.mm,
// WebPageIOS.mm): a corrected word is typed over the one it replaces, and so is each guess of a dictation.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const box = (p: Page) => p.locator('.composer textarea').first()
const words = (p: Page) => box(p).inputValue()
/** `text` in place of the `over` letters before the caret, as a key, a correction or a guess puts it there. */
const puts = async (p: Page, text: string, over = 0) => {
  if (over) await p.evaluate((over) => { const el = document.activeElement as HTMLTextAreaElement; el.setSelectionRange(el.selectionStart - over, el.selectionStart) }, over)
  await p.keyboard.type(text)
}
const open = async (size: 'phone' | { width: number; height: number } = 'phone') => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Written on a phone' })
  await thread.send('Ready.')
  const p = await f.page(size, {}, { touch: true, ios: true })
  await f.go(p, `#/c/${thread.id}`)
  await box(p).click()
  return { p, thread }
}

for (const [where, before, after] of [
  ['a command', '/run git log ', ''], ['a line of code', 'Please run `git log ', '`'], ['a block of code', 'This:\n```sh\ngit log ', ' ```'],
] as const) test.skipIf(!behaviour)(`what the keyboard makes prettier in ${where} is what he typed`, async () => {
  const { p } = await open()
  try {
    await box(p).fill(before)
    // The second hyphen takes the first one's place as a dash; a quote is curly as it comes.
    await puts(p, '-')
    await puts(p, '\u2014', 1)
    await puts(p, 'author=')
    for (const key of ['\u201c', 'a b', '\u201d', ' ', '\u2018', 'x', '\u2019']) await puts(p, key)
    const meant = `${before}--author="a b" 'x'`
    expect(await words(p)).toBe(meant)
    // A word it corrects.
    await puts(p, ' dont')
    await puts(p, 'don\u2019t', 4)
    expect(await words(p)).toBe(`${meant} don't`)
    // Pasted signs stay as they are (with no field in use the page itself puts them into the box).
    await p.evaluate(() => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', ' \u201cas it was\u201d');
      (document.activeElement as HTMLElement).blur()
      document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    })
    expect(await words(p)).toBe(`${meant} don't \u201cas it was\u201d`)
    if (after) {
      // Behind it he writes a sentence again.
      await puts(p, after)
      await puts(p, ' \u201cnice\u201d \u2014 ')
      expect(await words(p)).toBe(`${meant} don't \u201cas it was\u201d${after} \u201cnice\u201d \u2014 `)
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('in a sentence, and in one that only begins with a slash, the keyboard keeps its nice signs', async () => {
  const { p } = await open()
  try {
    for (const before of ['He said ', '/usr/bin is where ', 'The `code` is ']) {
      await box(p).fill(before)
      await puts(p, '\u201cyes\u201d \u2014 don\u2019t')
      expect(await words(p)).toBe(`${before}\u201cyes\u201d \u2014 don\u2019t`)
    }
  } finally { await p.context().close() }
}, 60_000)

// The other engine here has no keyboard that composes.
const composes = async (p: Page, text: string) => {
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
}
test.skipIf(!behaviour || engine !== 'chromium')('Send takes the word that is still under way along, and the keyboard stays', async () => {
  const { p, thread } = await open()
  try {
    const seen: string[] = []
    for (const [before, under] of [['Bitte ', '\u3053\u3093\u306b\u3061\u306f'], ['', '\u4f60\u597d']] as const) {
      if (before) await puts(p, before)
      await composes(p, under)
      await p.getByRole('button', { name: 'Send', exact: true }).tap()
      seen.push(before + under)
      await expect.poll(async () => [...(await thread.messages.fetch({ limit: 5 })).values()].filter((m) => m.content !== 'Ready.').map((m) => m.content).reverse(), { timeout: 8000 }).toEqual(seen)
      expect(await words(p)).toBe('')
      expect(await box(p).evaluate((el) => el === document.activeElement)).toBe(true)
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what looks for something takes the words as they are, and Search on the Return key lets the keyboard go', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, '#/channels')
    const find = p.getByLabel('Search sessions')
    await find.waitFor()
    expect(await find.evaluate((el: HTMLInputElement) => [el.autocapitalize, el.getAttribute('autocorrect'), el.spellcheck, el.getAttribute('enterkeyhint')])).toEqual(['none', 'off', false, 'search'])
    await find.focus()
    await p.evaluate(() => {
      const root = document.documentElement
      root.style.setProperty('--kb-height', '336px')
      root.dataset['kb'] = 'open'
    })
    await p.keyboard.type('zzzz')
    await p.keyboard.press('Enter')
    await expect.poll(() => p.evaluate(() => document.activeElement === document.body)).toBe(true)
    expect(await find.inputValue()).toBe('zzzz')
  } finally { await p.context().close() }
}, 60_000)
