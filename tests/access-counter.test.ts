// accessVersion goes up whenever the answer to a question asked before is no longer to be trusted: a change of rights, but
// also a lost line, the greeting after it and a chat that was deleted, so several times in one restart of the hub, which
// every update brings. What was open, held or under way and hung on it was closed or thrown away by each of them. That hangs
// on the rights instead, as every menu does: useGrant() while it is drawn, grantGuard() for later (store.ts), and
// known() for a list (known.ts). Who still reads the counter is here, with what it does at a change: none of it is seen.

import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript-ast'
import { expect, test } from 'vitest'

/** A place, and what is inside it: the file, and the functions and names from the outermost in. */
const READERS: Array<[why: string, places: string[]]> = [
  ['a list that is read again, and the answer asked for before is left; what it showed stands meanwhile', [
    'Panels.tsx: useMentions > access',
    'Panels.tsx: useMentions > current',
    'Panels.tsx: useMentions > readOn > current',
    'Finds.tsx: useFinds',
    'pin-news.ts: usePins',
    'store.ts: loadOverview',
    'store.ts: readFavourites',
    'store.ts: loadLinks',
    'store.ts: askMentions',
  ]],
  ['a question about one thing, asked again where the answer is still wanted', [
    'App.tsx: Main > lookupAccess',
    'Chat.tsx: Chat > seek',
    'Chat.tsx: Chat > jump',
    'models.ts: selectedModel',
    'models.ts: askedUnder',
    'new-thread-model.ts: channelModel',
    'store.ts: openById',
    'store.ts: recheckHistoryRow',
  ]],
  ['pages of a chat: one asked for before is not put beside newer ones', [
    'store.ts: beginHistory',
    'store.ts: readMessages',
    'store.ts: windowAhead',
    'store.ts: loadJumpWindow',
  ]],
  ['an answer of the hub that is older than what the page has been told since', [
    'store.ts: toggleFavourite',
    'store.ts: reorderFavourites',
    'store.ts: visibleThread',
    'store.ts: editPreview',
    'store.ts: editSavedRow',
    'store.ts: applyEvent',
  ]],
  ['what a page that is opened again shows first, before it is read: only what is of a chat outlasts a lost line', [
    'known.ts: stands',
    'known.ts: known > set',
  ]],
  ['an alert that stands on the device is asked about anew, quietly: no screen, press or answer of his waits for it', [
    'notify.ts: overWithGone',
    'notify.ts: useAlertsOver',
    'store.ts: chatGone',
  ]],
  ['the counter itself', [
    'store.ts: set',
    'store.ts: loadState',
    'store.ts: setOnline',
    'store.ts: resync',
    'store.ts: stands',
    'store.ts: askAccess',
  ]],
]

const dir = path.resolve(import.meta.dirname, '../web/src')

/** Every place that reads the counter, by the names around it. */
function readers(file: string, source: string): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const found = new Set<string>(), names: string[] = []
  const visit = (n: ts.Node) => {
    if (ts.isTypeNode(n)) return
    const named = (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isVariableDeclaration(n) || ts.isPropertyDeclaration(n)) && n.name && ts.isIdentifier(n.name) ? n.name.text : undefined
    if (named) names.push(named)
    if (ts.isIdentifier(n) && n.text === 'accessVersion') found.add(`${file}: ${names.join(' > ')}`)
    ts.forEachChild(n, visit)
    if (named) names.pop()
  }
  visit(tree)
  return [...found]
}

test('nothing he sees or does hangs on the counter of answers to be asked for again', () => {
  const allowed = READERS.flatMap(([, places]) => places), used = new Set<string>(), loose: string[] = []
  for (const file of fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f)).sort()) {
    const source = fs.readFileSync(path.join(dir, file), 'utf8')
    if (!source.includes('accessVersion')) continue
    for (const place of readers(file, source)) {
      const by = allowed.find((a) => place === a || place.startsWith(`${a} > `))
      if (by) used.add(by)
      else loose.push(place)
    }
  }
  expect(loose, 'reads accessVersion, which every restart of the hub raises: use useGrant() or grantGuard(), or name it above with its reason').toEqual([])
  expect(allowed.filter((a) => !used.has(a)), 'no longer reads it: take it off the list').toEqual([])
})

test('a reader is found in each way it can be written, by its place', () => {
  expect(readers('a.tsx', `
    type Data = { accessVersion?: number }
    const card = () => useStore((d) => d.accessVersion)
    function Page() {
      const { accessVersion } = store.data
      const later = () => { const access = store.data.accessVersion; return access }
      return <Row at={store.data.accessVersion} />
    }
    class Store { resync() { this.set({ accessVersion: 1 }) } }
  `)).toEqual(['a.tsx: card', 'a.tsx: Page', 'a.tsx: Page > later > access', 'a.tsx: Store.resync'].map((x) => x.replace('Store.', '')))
})
