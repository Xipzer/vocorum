// What a finger moves is on a layer of its own while it is moved. Without one it is drawn again at every step: slowly, and in
// WebKit a lone row of it could stay on the ground it left (web/src/pinch.ts, HAIR). So every place that writes a transform,
// translate or scale from script stands here, with what gives it its layer, or why it needs none. A new one is refused until it
// does.

import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const dir = path.resolve(import.meta.dirname, '../web/src')
const files = fs.readdirSync(dir, { recursive: true }).map((f) => String(f).split(path.sep).join('/'))
const read = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8')

/** Moved by a finger: the file and the words in it that put it on its layer. */
const LAYER: Record<string, [string, string]> = {
  'pinch.ts: el': ['pinch.ts', "el.style.willChange = 'transform'"],
  'App.tsx: chat': ['App.tsx', 'lift(chat'],
  'App.tsx: top': ['App.tsx', 'lift(top'],
  'Settings.tsx: page': ['Settings.tsx', 'lift(page, list)'],
  'Settings.tsx: list': ['Settings.tsx', 'lift(page, list)'],
  'sheet-move.ts: el': ['styles/13-sheets-menus.css', 'will-change: transform'],
  'Media.tsx: el': ['media.css', '.lightbox[data-drag] .lightbox-stage {\n    will-change: translate'],
  'Notice.tsx: style': ['Notice.tsx', "willChange: 'transform'"],
  'CallBubble.tsx: el': ['call-bubble.css', 'will-change: transform'],
  'rail-drag.ts: ghost.current': ['styles/02-rail-sidebar.css', 'will-change: transform'],
  'ServerRail.tsx: self.current': ['styles/02-rail-sidebar.css', 'will-change: transform'],
  'row-order.ts: ghost': ['settings.css', 'pointer-events: none;\n  will-change: transform'],
  'row-order.ts: line': ['settings.css', 'pointer-events: none;\n  will-change: transform'],
  'swipe-reply.ts: --reply-dx': ['styles/05-messages.css', '.message[data-reply-swipe] { will-change: translate; }'],
  'AttachSheet.tsx: --attach-down': ['attach-sheet.css', 'will-change: transform'],
  'show-touches.ts: dot': ['show-touches.ts', 'translate3d('],
}
/** Needs none of its own. */
const NONE: Record<string, string> = {
  'swipe-reply.ts: --reply-on': 'the arrow, on the layer of its row',
  'Sheet.tsx: --sheet-dy': 'stands still at the foot of a sheet, on its layer',
  'Media.tsx: style': 'a neighbour picture, on the layer of the stage',
  'TabPages.tsx: track': 'its edges are never seen: a box as wide as a page cuts it',
  'TabPages.tsx: --beam-x': 'the short line under a tab, over its own strip',
  'TabPages.tsx: --beam-w': 'the short line under a tab, over its own strip',
  'PanelTabs.tsx: --beam-x': 'the short line under a tab, by a transition',
  'PanelTabs.tsx: --beam-w': 'the short line under a tab, by a transition',
  'PanelTabs.tsx: --beam-y': 'the short line under a tab, by a transition',
  'Composer.tsx: lockPart.current': 'moved by whole px',
  'Composer.tsx: trash.current': 'grows in its place, nothing of it at its edge',
  'Composer.tsx: row.current': 'the wave by the clock, on a layer (composer.css)',
  'Sheet.tsx: --half-down': 'no finger: set at rest',
  'AttachSheet.tsx: --attach-cover': 'no finger: the keyboard',
  'AttachSheet.tsx: --attach-foot': 'no finger: set at rest',
  'AttachSheet.tsx: --attach-limit': 'no finger: set at rest',
  'keyboard.ts: --kb-over': 'no finger: the keyboard',
  'sheet-keys.ts: --kb-over': 'no finger: the keyboard',
  'keyboard.ts: --kb-lift': 'no finger: the keyboard',
  'keyboard.ts: --kb-list': 'no finger: the keyboard',
  'keyboard.ts: --kb-up': 'no finger: the keyboard',
  'first/moves.ts: --i': 'no finger: an animation',
  'Media.tsx: --tile-transform': 'no finger: an animation',
  'Talk.tsx: --circle': 'no finger: an animation',
  'nav-slide.ts: page': 'no finger: where a slide begins or ends',
  'unfold.ts: copy': 'no finger: an animation',
  'SlashCommand.tsx: box.firstElementChild': 'the words of a field, moved with its scroll and cut by it',
  'WorkspaceList.tsx: style': 'never moves',
  'WorkspaceSite.tsx: style': 'never moves',
}

test('whatever script moves is on a layer while a finger has it, or says why not', () => {
  const css = files.filter((f) => f.endsWith('.css')).map(read).join('\n')
  // A custom property counts where a rule moves something by it; a colour does not.
  const moves = (name: string) => new RegExp(`(?:^|[;{\\s])(?:transform|translate|scale):[^;}]*var\\(${name}[,)]`).test(css)
  const found = new Set<string>()
  for (const f of files.filter((f) => /\.tsx?$/.test(f))) {
    const text = read(f), add = (what: string) => found.add(`${f}: ${what.replace(/^\(+|[!?]/g, '')}`)
    // Not where it is cleared.
    for (const m of text.matchAll(/([\w.!?]+)\.style\.(?:transform|translate|scale)\s*=(?!\s*(?:''|[\w.]+\.style))/g)) add(m[1]!)
    for (const m of text.matchAll(/([\w.!?]+)(?: as [^)]+\))?\??\.style\.setProperty\('(?:transform|translate|scale)'/g)) add(m[1]!)
    if (/style=\{[^\n]*?\b(?:transform|translate|scale):/.test(text)) add('style')
    for (const m of text.matchAll(/(?:setProperty\(|passDown\([^\n]*?)'(--[\w-]+)'/g)) if (moves(m[1]!)) add(m[1]!)
  }
  expect([...found].sort()).toEqual([...Object.keys(LAYER), ...Object.keys(NONE)].sort())
  for (const [what, [file, words]] of Object.entries(LAYER)) expect(read(file).includes(words), `${what}: "${words}" in ${file}`).toBe(true)
})
