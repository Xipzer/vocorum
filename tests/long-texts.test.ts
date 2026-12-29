// No paragraph explains how something works: a control and its state say it, a head names what stands under it. So a text of
// the app has 16 words at most, what a page takes from src/ too. A longer one gets in by its name below, under its reason;
// one that is gone or became shorter leaves the list. It is found by its first words.

import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript-ast'
import { expect, test } from 'vitest'

const MOST = 16
const root = path.resolve(import.meta.dirname, '..')

const LONGER: Array<[why: string, texts: string[]]> = [
  ['no text to read: words of a language, of a stylesheet, or a page around another', [
    'web/src/Tooltip.tsx: .icon-button:not([data-tip-off]), .user-audio button, .panel-head button:is([title],',
    'web/src/highlight.tsx: const let var function return',
    'web/src/highlight.tsx: def class return if elif',
    'web/src/highlight.tsx: if then else elif fi',
    'web/src/highlight.tsx: fn let mut pub struct',
    'web/src/highlight.tsx: func package import var const',
    'web/src/kit-viewer.ts: .vk-viewer { position: fixed; inset:',
    'src/briefing.ts: <!doctype html> <html lang="en"> <head>',
  ]],
  ['the words Settings finds a page by, never shown', [
    'web/src/settings-words.ts: add a device current device',
    'web/src/settings-words.ts: hub setup health status not on yet doctor',
    'web/src/settings-words.ts: last backup every night nightly',
    'web/src/settings-words.ts: default themes colour themes same',
    'web/src/settings-words.ts: haptics vibration touch text readability',
    'web/src/settings-words.ts: send unsent messages when the',
    'web/src/settings-words.ts: voice calls mute microphone deafen',
    'web/src/Settings.tsx: how you use the app',
    'src/finder.ts: a an the my me',
  ]],
  ['said to an agent, not to the person', [
    'web/src/FirstSteps.tsx: On the computer running my',
    'web/src/FirstSteps.tsx: Move my Discord history into',
    'web/src/Replicas.tsx: The live copy of the hub',
    'src/briefing.ts: … names a file ("path"):',
  ]],
  ['a message to somebody who does not have the page before them, sent with what it is about', [
    'web/src/friends/Connect.tsx: Copy this whole message on your',
  ]],
  ['a warning that has to say its danger and what to do, with no control beside it that says either', [
    'web/src/NativeLogin.tsx: Something else may be answering.',
    'web/src/friends/FullAccess.tsx: Whoever gives orders to your',
    'web/src/HubUnreachable.tsx: If you moved the hub or',
  ]],
]

/** The app's own files, and those of src/ that they take something from. */
function sources() {
  const files = fs.readdirSync(path.join(root, 'web/src'), { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f)).map((f) => `web/src/${f}`)
  const seen = new Set(files)
  for (const file of files) {
    for (const [line, from] of fs.readFileSync(path.join(root, file), 'utf8').matchAll(/^(?:import|export) .*from '(\.[^']+\.tsx?)'/gm)) {
      const to = path.relative(root, path.resolve(root, path.dirname(file), from!))
      if (line.startsWith('import type') || seen.has(to) || !to.startsWith('src/')) continue
      seen.add(to)
      files.push(to)
    }
  }
  return files
}

const INLINE = /^(b|i|em|strong|span|a|code|small|kbd)$/
/** What is read as one text: words in bold in the middle of a sentence are part of it, another control ends it. */
function said(n: ts.Node): string {
  if (ts.isJsxText(n)) return n.text
  if (ts.isJsxExpression(n)) return !n.expression ? '' : ts.isStringLiteralLike(n.expression) ? n.expression.text : ' … '
  if (ts.isJsxElement(n) && INLINE.test(n.openingElement.tagName.getText())) return n.children.map(said).join('')
  return '\0'
}

function longTexts(file: string, source: string): string[] {
  const found: string[] = []
  const add = (raw: string) => {
    const text = raw.replace(/\s+/g, ' ').trim()
    // The path of an icon has letters, and no two words side by side.
    if (/[a-z]{2} [a-z]/i.test(text) && text.split(' ').filter((w) => /[a-z]/i.test(w)).length > MOST) found.push(text)
  }
  const visit = (n: ts.Node) => {
    if ((ts.isJsxElement(n) || ts.isJsxFragment(n)) && n.children.some((c) => ts.isJsxText(c) && c.text.trim())) n.children.map(said).join('').split('\0').forEach(add)
    else if (ts.isStringLiteralLike(n)) add(n.text)
    else if (ts.isTemplateExpression(n)) add(n.head.text + n.templateSpans.map((s) => `…${s.literal.text}`).join(''))
    ts.forEachChild(n, visit)
  }
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS))
  return found
}

test('a text is found whole, however it is written', () => {
  const words = (n: number) => Array.from({ length: n }, () => 'word').join(' ')
  const of = (source: string) => longTexts('x.tsx', source).length
  expect(of(`<p>${words(16)}</p>`)).toBe(0)
  expect(of(`<p>${words(17)}</p>`)).toBe(1)
  expect(of(`<p>${words(9)} <b>${words(8)}</b></p>`)).toBe(1)
  expect(of(`<p>${words(9)}<button>${words(9)}</button></p>`)).toBe(0)
  expect(of(`<Row note="${words(17)}" />`)).toBe(1)
  expect(of(`const NOTE = \`${words(9)} \${n} ${words(8)}\``)).toBe(1)
})

test('no text of the app is longer than 16 words, but for those named here with a reason', () => {
  const named = LONGER.flatMap(([, texts]) => texts), used = new Set<string>()
  const long = sources().flatMap((file) => longTexts(file, fs.readFileSync(path.join(root, file), 'utf8')).map((text) => `${file}: ${text}`))
  const others = long.filter((text) => { const name = named.find((n) => text.startsWith(n)); if (name) used.add(name); return !name })
  expect(others, 'say it in 16 words, or let the control say it').toEqual([])
  expect(named.filter((n) => !used.has(n)), 'gone or short now: take it off the list').toEqual([])
})
