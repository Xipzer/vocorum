// How a label is written (web/src/menu-words.ts): what Discord has too as Discord writes it, a row of a menu with capitals like
// its neighbours, all else of ours with one. MENU-018: a menu item Discord also has takes its words from that one file, so the
// same item cannot read two ways in two menus.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript-ast'
import { expect, test } from 'vitest'
import { W } from '../web/src/menu-words.ts'

const SRC = path.resolve(import.meta.dirname, '../web/src')
/** What Discord has outside its menus, read on its own pages (computer and iPhone). Only our spelling of colour is our own. */
const DISCORDS = [
  // Its page for whoever makes a bot.
  'Reset Token',
  'Add Friends', 'Browse Channels', 'Invite Members', 'Create Invite', 'Direct Message', 'Direct Messages', 'New Message', 'More Options', 'Share Link', 'Forward To', 'See All',
  'Create Your Server', 'Add a Server', 'Server Name', 'Server Icon', 'Server Folder', 'Server Owner', 'Server Guide', 'Folder Name', 'Folder Color',
  'Channel Name', 'Channel Topic', 'Channel Type', 'Channel Settings', 'Private Channel', 'Private Channel (locked)', 'Text Channel', 'Text Channels', 'Voice Channel', 'Forum Channel', 'Announcement Channel',
  'Category Name', 'Category Settings', 'New Category', 'Thread Name', 'Thread Settings', 'New Thread', 'More Threads', 'More Active Threads', 'New Post', 'Tag Name',
  'Create Role', 'Delete Role', 'Role Name', 'Role Colour', 'Linked Roles', 'Channels & Roles', 'Member List', 'Member Since',
  'My Account', 'User Settings', 'App Settings', 'Display Name', 'Change Avatar', 'Log Out', 'Current Device', 'Other Devices', 'Scan QR Code',
  'Online Status', 'Change Online Status', 'Do Not Disturb', 'Set Status', 'Set Custom Status', 'Clear Custom Status',
  'Voice & Video', 'Voice & Video Settings', 'Voice Settings', 'Noise Suppression', 'Input Options', 'Output Options', 'Audio Output', 'Voice Connected', 'Start Voice Call', 'Join Call', 'Join Voice',
  'Record Voice Message', 'Release to Send', 'Release to Lock', 'Release to Cancel', 'Upload a File', 'Modify Attachment', 'Remove Attachment', 'Spoiler Attachment', 'Remove Spoiler', 'Edit Image', 'Open in Browser',
  'Jump To Present', 'All Messages', 'Show Role Mentions', 'Show Indirect Mentions', 'Frequently Used', 'Recent Activity', 'Search History', 'Photos & Media', 'Most Relevant', 'Author Type', 'Apply Filters', 'Clear Filters',
  'Text Readability', 'Visual Density', 'Chat Message Display', 'Space Between Message Groups', 'Same as Device Theme', 'Default Themes', 'Colour Themes', 'Developer Mode', 'Image Upload Quality', "What's New",
]
/** Names, not words: of programs, places in this app and keys. */
const NAMES = new Set(['Vocorum', 'Help', 'Discord', 'Tailscale', 'Workspace', 'Inbox', 'Linux', 'Kimaki', 'Mac', 'Windows', 'Enter', 'Esc', 'Shift', 'Advanced', 'Settings'])
const SMALL = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'at', 'as', 'from', 'for', 'by', 'with', 'is'])
/** Written another way on purpose. */
const MEANT: Record<string, string> = {
  'Edit channel': 'the start of a channel on a phone, as Discord’s iPhone has it',
  'Close thread': 'shuts the page beside the chat; Close Thread ends the thread',
  'For You': 'the Inbox’s own tab, in a picture of Help',
  'See all': 'the middle of Discord’s sentence: “… to this channel. See all pinned messages.”',
  'Workspace · needs you': 'a state after the name of the place',
  'Log Out All Other Devices': 'Discord’s Log Out All Known Devices, without the one in hand',
}

const plain = (text: string) => text.replace(/\s+/g, ' ').trim().replace(/’/g, "'").replace(/…$/, '')
/** Every text a label may read as; what a program puts in stands as "…". */
function texts(n: ts.Expression): string[] {
  if (ts.isStringLiteralLike(n)) return [plain(n.text)]
  if (ts.isTemplateExpression(n)) return [plain(n.head.text + n.templateSpans.map((s) => `… ${s.literal.text.trim()}`).join(''))]
  if (ts.isConditionalExpression(n)) return [...texts(n.whenTrue), ...texts(n.whenFalse)]
  if (ts.isBinaryExpression(n)) return [...texts(n.left), ...texts(n.right)]
  return ts.isParenthesizedExpression(n) ? texts(n.expression) : []
}
type Said = { at: string; text: string }
const rows: Said[] = [], labels: Said[] = [], all: Said[] = []
for (const file of readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && f !== 'menu-words.ts')) {
  const source = ts.createSourceFile(file, readFileSync(path.join(SRC, file), 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const add = (to: Said[], n: ts.Node, found: string[]) => { for (const text of found) if (text) to.push({ at: `${file}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}`, text }) }
  const visit = (n: ts.Node) => {
    if (ts.isJsxText(n)) { add(all, n, [plain(n.text)]); add(labels, n, [plain(n.text)]) }
    if (ts.isStringLiteralLike(n)) add(all, n, [plain(n.text)])
    if (ts.isJsxAttribute(n) && /^(title|label|aria-label|placeholder|action)$/.test(n.name.getText()) && n.initializer) {
      const said = ts.isStringLiteral(n.initializer) ? n.initializer : ts.isJsxExpression(n.initializer) ? n.initializer.expression : undefined
      if (said) add(labels, n, texts(said))
    }
    if (ts.isObjectLiteralExpression(n)) {
      const has = new Map(n.properties.flatMap((p) => (p.name ? [[p.name.getText(), p] as const] : []))), label = has.get('label')
      // A row of a menu does something and has a sign, a mark or words under it. The round buttons of a call have a tone and no id.
      if (label && ts.isPropertyAssignment(label) && (has.has('retry') || (has.has('run') && !has.has('disabled') && !(has.has('tone') && !has.has('id'))
        && ['icon', 'art', 'sub', 'radio', 'check', 'toggle', 'checked', 'leads', 'red'].some((k) => has.has(k))))) add(rows, n, texts(label.initializer))
    }
    // The few menus drawn by hand.
    if (ts.isJsxElement(n) && n.openingElement.attributes.properties.some((p) => ts.isJsxAttribute(p) && /menu-?item/.test(p.initializer?.getText() ?? ''))) for (const c of n.children) if (ts.isJsxText(c)) add(rows, c, [plain(c.text)])
    ts.forEachChild(n, visit)
  }
  visit(source)
}
const words = (text: string) => text.split(' ')
const asRow = (text: string) => words(text).every((w, i) => !/^[a-z]/.test(w) || (i > 0 && SMALL.has(w)))

test('menu items Discord has take its words from menu-words.ts', () => {
  const own = new Map(Object.values(W).flatMap((v) => (typeof v === 'string' ? [[v.toLowerCase(), v]] : [])))
  // Discord's casing: words after the first are capitalised but for its small words, and As in Mark As Read and To in Jump To Top are its own.
  expect([W.markAsRead, W.jumpToTop, W.copyLink, W.serverSettings, W.hideMutedChannels, W.addToFavorites, W.copyServerId, W.inviteToServer])
    .toEqual(['Mark As Read', 'Jump To Top', 'Copy Link', 'Server Settings', 'Hide Muted Channels', 'Add to Favorites', 'Copy Server ID', 'Invite to Server'])
  expect(W.mute('Thread')).toBe('Mute Thread')
  // Nor one of the old words those items had before.
  const OLD = ['mark server as read', 'invite people', 'invite to channel', 'copy id']
  expect(rows.length).toBeGreaterThan(150)
  expect(rows.filter(({ text }) => own.has(text.toLowerCase()) || OLD.includes(text.toLowerCase())).map(({ at, text }) => `${at} ${text}`)).toEqual([])
})

test('what Discord has is written as Discord writes it, wherever it stands', () => {
  const own = new Map([...DISCORDS, ...Object.values(W).flatMap((v) => (typeof v === 'string' ? [v] : []))].map((v) => [v.toLowerCase(), v]))
  // In small letters it is in the middle of a sentence.
  expect(all.filter(({ text }) => /^[A-Z]/.test(text) && own.has(text.toLowerCase()) && own.get(text.toLowerCase()) !== text && !(text in MEANT)).map(({ at, text }) => `${at} "${text}" is "${own.get(text.toLowerCase())}"`)).toEqual([])
})

test('a row of a menu has capitals like its neighbours, and all else of ours has one', () => {
  expect(rows.filter(({ text }) => !asRow(text) && !(text in MEANT)).map(({ at, text }) => `${at} ${text}`)).toEqual([])
  const known = new Set([...DISCORDS, ...Object.values(W).flatMap((v) => (typeof v === 'string' ? [v] : [])), ...rows.map((r) => r.text)])
  const more = labels.filter(({ text }) => /^[A-Z][^.?!,:;]*$/.test(text) && words(text).length > 1 && asRow(text) && !known.has(text) && !(text in MEANT)
    && words(text).slice(1).some((w) => /^[A-Z][a-z]/.test(w) && !NAMES.has(w)))
  expect(more.map(({ at, text }) => `${at} ${text}`)).toEqual([])
})
