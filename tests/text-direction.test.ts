// The app is English and its pages run from left to right. The names and words in it are anybody's: Arabic and
// Hebrew run from right to left, and the marks over a Thai or a Vietnamese letter stand higher than a line of Latin.
// These rules keep them whole and in order, wherever they stand:
// - an element that cuts somebody's words (an ellipsis, a number of lines) takes its direction from them: `dir="auto"` on
//   the element itself, or it loses their first letters. After the app's own words on one line: <Led>. In a sentence of the
//   app: inSentence(). Several beside each other: sideBySide() (web/src/direction.ts);
// - a line is cut at its end alone: `overflow: clip visible`, never `hidden`, which takes the marks above and below it too;
// - a box cut after some lines gives the marks over its first one their room (--marks);
// - a name that is not cut has its own direction too: `dir="auto"` on its element, <bdi> where words of the app stand beside it;
// - only a message (and an email, and what a voice note says) begins at the side it is read from. Everywhere else a name stays
//   at its icon: `left`.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import ts from 'typescript-ast'
import { asNamed, inSentence, sideBySide } from '../web/src/direction.ts'

const dir = path.resolve(import.meta.dirname, '../web/src')
const files = fs.readdirSync(dir, { recursive: true }).map(String).sort()
/** Every innermost block of the stylesheets, also one nested in a rule. */
const rules = files.filter((f) => f.endsWith('.css')).flatMap((file) => [...fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[^]*?\*\//g, '').matchAll(/([^{};]*)\{([^{}]*)/g)].map((m) => {
  const says = new Map(m[2]!.split(';').flatMap((one) => { const at = one.indexOf(':'); return at < 0 ? [] : [[one.slice(0, at).trim(), one.slice(at + 1).trim()] as const] }))
  return { name: `${file}: ${m[1]!.trim().replace(/\s+/g, ' ')}`, selector: m[1]!.trim(), says }
}))
const ellipsis = rules.filter((r) => r.says.get('text-overflow') === 'ellipsis')
const clamped = rules.filter((r) => /^\d+$/.test(r.says.get('-webkit-line-clamp') ?? ''))

test('a name is set apart in a line of the app, and a copy of the line has none of the signs that do it', () => {
  expect(`${inSentence('Sam')} in ${inSentence('#harbour')} · ${sideBySide(['Home', false, 'Studio'])}`).toBe('Sam in #harbour · Home · Studio')
  const line = `${inSentence('שרה')} in ${inSentence('#تقرير')}`
  expect(line).toBe('\u200e\u2067שרה\u2069 in \u200e#\u2067تقرير\u2069')
  expect(asNamed(line)).toBe('שרה in #تقرير')
  expect(asNamed(sideBySide(['شبكة', 'Harbour', 'تقرير']))).toBe('شبكة · Harbour · تقرير')
})

test('one line is cut at its end and nowhere else', () => {
  // What is typed or shown in a field scrolls in it.
  const cut = ellipsis.filter((r) => !/(input|textarea)(::placeholder)?$/.test(r.selector))
  expect(cut.length).toBeGreaterThan(150)
  expect(cut.filter((r) => !/^clip/.test(r.says.get('overflow') ?? r.says.get('overflow-x') ?? '')).map((r) => r.name)).toEqual([])
})

/** The app's own words, in plain letters. */
const OWN_LINES = ['composer.css: .upload-error > span', 'composer.css: .upload-error > .upload-reason', 'resume.css: .resume-error-text', 'resume.css: .resume-wait-error .resume-error-text']
test('a box cut after some lines leaves room for the marks over the first', () => {
  const bare = clamped.filter((r) => !/var\(--marks\)/.test(r.says.get('padding-top') ?? '') && !/^\d/.test(r.says.get('padding-top') ?? '') && r.says.size > 1).map((r) => r.name)
  expect(bare.filter((name) => !OWN_LINES.includes(name) && !/\.search-panel \.snippet$/.test(name))).toEqual([])
})

test('only a message begins at the side it is read from', () => {
  const turned = rules.filter((r) => /^(start|end)$/.test(r.says.get('text-align') ?? '')).map((r) => r.name)
  expect(turned.filter((name) => !/\.markdown|\.embed-|\.md-|\.wsm-text|\.voice-transcript|\.dock-text|\.slash-backdrop| \.notif-quote$| \.pass-words$/.test(name))).toEqual([])
})

/** The classes a rule cuts: the last of its selector. */
const CUT = new Set([...ellipsis, ...clamped].flatMap((r) => r.selector.split(/,(?![^(]*\))/).flatMap((one) => [...(one.replace(/:(not|has|nth-[\w-]+)\((?:[^()]|\([^()]*\))*\)|::?[\w-]+$|\[[^\]]*\]/g, '').trim().split(/[\s>+~]+/).pop() ?? '').matchAll(/\.([\w-]+)/g)].map((m) => m[1]!))))
/** Cut, but never by somebody: numbers and times (`num`) are left out by themselves. */
const OWN = new Set(Object.entries({
  'the app\'s own words, a name in them by inSentence()': ['App.tsx: .channel-name', 'Forum.tsx: .forum-tag-name', 'MoveFromDiscord.tsx: .settings-item-note', 'NeedCard.tsx: .ov-line',
    'Settings.tsx: .settings-item-note', 'SettingsKit.tsx: .settings-item-note', 'SettingsPeople.tsx: .settings-item-note', 'TerminalPage.tsx: .chat-sub', 'TerminalPage.tsx: .tm-left', 'TerminalPage.tsx: .title-text',
    'ThreadCard.tsx: .thread-peek-when', 'Unheard.tsx: .pearl-words', 'Voice.tsx: .chat-sub', 'WorkspaceList.tsx: .sheet-item-text', 'usage/plans-view.tsx: .pl-kind', 'usage/plans-view.tsx: .pl-label', 'vocorum-commands.tsx: .vcard-title'],
  'what a program answered, in English': ['Composer.tsx: .upload-reason', 'Resume.tsx: .resume-error-text', 'Resume.tsx: .what'],
  'a name in plain letters: a computer, a service, a model, an address': ['Finds.tsx: .find-sub', 'Logs.tsx: .log-source', 'Running.tsx: .run-on', 'NewThreadModel.tsx: .model-pill-name', 'NewThreadModel.tsx: .new-thread-model-note',
    'TerminalPage.tsx: .tm-record-machine', 'ThreadCard.tsx: .thread-peek-model-name', 'vocorum-commands.tsx: .vcard-name'],
  'its parts have a direction each': ['NeedCard.tsx: .ov-where', 'Overview.tsx: .ov-where', 'Panels.tsx: .ov-where', 'SearchPage.tsx: .result-where', 'dock/DockList.tsx: .dm-last'],
}).flatMap(([, list]) => list))
test('what cuts a name takes its direction from it', () => {
  const open = new Set<string>()
  for (const file of files.filter((f) => f.endsWith('.tsx') && !f.endsWith('Outlines.tsx'))) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8'), source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    /** An expression that can give more than words written here. */
    const given = (node: ts.Node): boolean => ts.isStringLiteralLike(node) || node.kind === ts.SyntaxKind.NullKeyword || node.kind === ts.SyntaxKind.FalseKeyword ? false
      : ts.isParenthesizedExpression(node) ? given(node.expression) : ts.isConditionalExpression(node) ? given(node.whenTrue) || given(node.whenFalse)
        : ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? given(node.right) : !ts.isJsxElement(node) && !ts.isJsxFragment(node) && !ts.isJsxSelfClosingElement(node)
    const visit = (node: ts.Node) => {
      if (ts.isJsxElement(node)) {
        const has = (name: string) => node.openingElement.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText(source) === name) as ts.JsxAttribute | undefined
        const classes = has('className')?.initializer?.getText(source).match(/[\w-]+/g)?.filter((one) => one === 'num' || CUT.has(one)) ?? []
        const inside = node.children.filter((c) => !(ts.isJsxText(c) && !c.text.trim())), one = inside.length === 1 ? inside[0]! : undefined
        const words = one && ts.isJsxElement(one) && one.openingElement.tagName.getText(source) === 'E' ? one.children.find((c) => ts.isJsxExpression(c)) : one
        if (classes.length && !classes.includes('num') && !has('dir') && words && ts.isJsxExpression(words) && words.expression && given(words.expression)) open.add(`${file}: .${classes[0]}`)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  expect([...open].filter((one) => !OWN.has(one))).toEqual([])
  expect([...OWN].filter((one) => !open.has(one)), 'no longer there').toEqual([])
})

/** By itself, and not somebody's. */
const PLAIN = new Set(Object.entries({
  'a name in Help, whose words are all the app\'s own': ['help/HelpPage.tsx: t.name', 'help/Words.tsx: p.name'],
  'a name the app gave: of an emoji group, a colour, a list, a page of settings, a tool': ['Accounts.tsx: name', 'App.tsx: c.name', 'App.tsx: i.name', 'Chat.tsx: t.name', 'Dashboard.tsx: detail', 'EmojiPicker.tsx: g.name', 'Media.tsx: a.poll_media.emoji.name',
    'Profile.tsx: i.name', 'RenameThread.tsx: suggester.name', 'Settings.tsx: i.name', 'WaitSection.tsx: name', 'usage/speed.tsx: name', 'vocorum-commands.tsx: command.description'],
  'a name in plain letters: a computer, a service, a model, a command, a username': ['Logs.tsx: name', 'MachineServices.tsx: name', 'NewThreadModel.tsx: name', 'SendWay.tsx: name', 'Services.tsx: name',
    'SlashCommand.tsx: c.name', 'SlashCommand.tsx: command.name', 'SlashCommand.tsx: form.name', 'SlashCommand.tsx: o.name', 'SlashCommand.tsx: s.option.name', 'TerminalPage.tsx: name', 'usage/timeline.tsx: open.name', 'vocorum-commands.tsx: command.name'],
  'the element it is given to has it': ['AgentCards.tsx: l.name', 'Chat.tsx: name', 'Media.tsx: e.author.name', 'Share.tsx: name', 'first/First.tsx: name', 'friends/FriendLine.tsx: name'],
}).flatMap(([, list]) => list))
test('a name that stands by itself is read from its own first letter', () => {
  const HIS = /(^|[.!])(name|nick|global_name|username|topic|filename|description|detail|custom\.text)$/, bare = new Set<string>()
  for (const file of files.filter((f) => f.endsWith('.tsx') && !f.endsWith('Outlines.tsx'))) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8'), source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const names = (node: ts.Expression): string[] => ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) ? names(node.expression) : ts.isConditionalExpression(node) ? [...names(node.whenTrue), ...names(node.whenFalse)]
      : ts.isBinaryExpression(node) ? [...(node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? [] : names(node.left)), ...names(node.right)] : ts.isCallExpression(node) && /^(plain|initials|displayText)$/.test(node.expression.getText(source)) ? names(node.arguments[0]!)
        : HIS.test(node.getText(source)) ? [node.getText(source)] : []
    const visit = (node: ts.Node) => {
      const found = ts.isJsxExpression(node) && node.expression && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)) ? names(node.expression) : []
      let up: ts.Node | undefined = found.length ? node.parent : undefined
      for (; up && !ts.isFunctionLike(up); up = up.parent) if (ts.isJsxElement(up) && (/^(bdi|code|option|Led)$/.test(up.openingElement.tagName.getText(source)) || up.openingElement.attributes.properties.some((p) => ts.isJsxAttribute(p) && /^(dir|hidden)$/.test(p.name.getText(source))))) break
      if (up === undefined || ts.isFunctionLike(up)) for (const one of found) bare.add(`${file}: ${one}`)
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  expect([...bare].filter((one) => !PLAIN.has(one))).toEqual([])
  expect([...PLAIN].filter((one) => !bare.has(one)), 'no longer there').toEqual([])
})

/** Lists put together of names that need nothing around them. */
const LISTED = new Set(Object.entries({
  'in plain letters: a computer, a plan and who sells it, a permission': ['Accounts.tsx: silent', 'App.tsx: down', 'Overview.tsx: cut', 'SettingsPeople.tsx: names', 'dock/DockPage.tsx: Copied', 'plans.ts: new', 'plans.ts: past', 'plans.ts: names', 'usage/speed.tsx: few'],
  'set apart before': ['Composer.tsx: heldTarget', 'channel-agent.ts: names'],
  'never on the page: copied, looked for, or noted': ['Services.tsx: names', 'copy-selection.ts: button', 'copy-words.ts: emoji', 'layers.ts: at', 'telemetry.ts: document'],
}).flatMap(([, list]) => list))
test('the names in a list keep their order', () => {
  const bare = new Set<string>()
  for (const file of files.filter((f) => /\.tsx?$/.test(f))) {
    const source = ts.createSourceFile(file, fs.readFileSync(path.join(dir, file), 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const visit = (node: ts.Node) => {
      const by = ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'join' ? node.arguments[0] : undefined
      if (by && ts.isStringLiteralLike(by) && by.text.includes(' ')) {
        const list = ((node as ts.CallExpression).expression as ts.PropertyAccessExpression).expression.getText(source)
        if (/\b(names?|title|global_name|nameOf\w*)\b/.test(list) && !/inSentence|sideBySide/.test(list)) bare.add(`${file}: ${/\w+/.exec(list)?.[0]}`)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  expect([...bare].filter((one) => !LISTED.has(one))).toEqual([])
  expect([...LISTED].filter((one) => !bare.has(one)), 'no longer there').toEqual([])
})
