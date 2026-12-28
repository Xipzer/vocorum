// One line of text is a choice between two things, and a rule that says `white-space: nowrap` must say
// which, in the same rule:
// - it gives way: a complete truncation, the four declarations of .clip (web/src/styles/01-tokens-base.css):
//   min-width: 0, overflow: clip visible, text-overflow: ellipsis, and the nowrap;
// - it never shrinks: `flex: none` or `flex-shrink: 0`, so the row's other text gives way instead (a count,
//   a time, a badge, a button's word).
// A rule that says neither is how a row gets as wide as its longest line and its list scrolls sideways
// (the queue panel and the command form on a phone, Dec 2026): the name could not shrink and nothing
// clipped it. The few rules that are neither are named below with the reason, and a rule that stops
// needing its entry must leave the list. Text of any length takes .clip, or a rule that is complete.

import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const dir = path.resolve(import.meta.dirname, '../web/src')
const listed = [...fs.readFileSync(path.join(dir, 'stylesheets.ts'), 'utf8').matchAll(/^import\s+'\.\/([\w/-]+\.css)'/gm)].map((m) => m[1]!)

type Rule = { file: string; selector: string; decls: Map<string, string> }

// Comments out, strings kept whole.
function bare(css: string) {
  let out = ''
  for (let i = 0; i < css.length; i++) {
    const c = css[i]!
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      i = end < 0 ? css.length : end + 1
    } else if (c === '"' || c === "'") {
      let j = i + 1
      while (j < css.length && css[j] !== c) j += css[j] === '\\' ? 2 : 1
      out += css.slice(i, j + 1)
      i = j
    } else out += c
  }
  return out
}

// Every style rule of a sheet, through @media, @container, @supports and @layer, and rules nested in
// rules. What is inside (), [] and strings is never a brace or a semicolon of the sheet.
function rulesOf(file: string): Rule[] {
  const css = bare(fs.readFileSync(path.join(dir, file), 'utf8'))
  const rules: Rule[] = []
  const block = (from: number, to: number, parent: string | null) => {
    const decls = new Map<string, string>()
    let start = from, depth = 0
    for (let i = from; i < to; i++) {
      const c = css[i]!
      if (c === '"' || c === "'") {
        i++
        while (i < to && css[i] !== c) i += css[i] === '\\' ? 2 : 1
      } else if (c === '(' || c === '[') depth++
      else if (c === ')' || c === ']') depth--
      else if (depth > 0) continue
      else if (c === ';') {
        const text = css.slice(start, i), colon = text.indexOf(':')
        if (colon > 0) decls.set(text.slice(0, colon).trim().toLowerCase(), text.slice(colon + 1).replace(/\s+/g, ' ').trim())
        start = i + 1
      } else if (c === '{') {
        let end = i + 1, open = 1
        for (; end < to && open > 0; end++) {
          const e = css[end]!
          if (e === '"' || e === "'") {
            end++
            while (end < to && css[end] !== e) end += css[end] === '\\' ? 2 : 1
          } else if (e === '{') open++
          else if (e === '}') open--
        }
        const prelude = css.slice(start, i).replace(/\s+/g, ' ').trim()
        if (/^@(media|container|supports|layer)\b/.test(prelude)) block(i + 1, end - 1, parent)
        else if (!prelude.startsWith('@')) rules.push({ file, selector: parent ? `${parent} { ${prelude} }` : prelude, decls: block(i + 1, end - 1, parent ? `${parent} { ${prelude} }` : prelude) })
        i = end - 1
        start = end
      }
    }
    const text = css.slice(start, to), colon = text.indexOf(':')
    if (colon > 0 && !text.includes('{')) decls.set(text.slice(0, colon).trim().toLowerCase(), text.slice(colon + 1).replace(/\s+/g, ' ').trim())
    return decls
  }
  block(0, css.length, null)
  return rules
}

const rules = listed.flatMap(rulesOf)
const name = (r: Rule) => `${r.file}: ${r.selector}`
const value = (r: Rule, property: string) => (r.decls.get(property) ?? '').replace(/\s*!important$/, '')
const oneLine = (r: Rule) => /^nowrap\b/.test(value(r, 'white-space')) || /\bnowrap\b/.test(value(r, 'text-wrap'))
const clips = (r: Rule) => /^(hidden|clip)\b/.test(value(r, 'overflow')) || /^(hidden|clip)$/.test(value(r, 'overflow-x'))
const ellipsis = (r: Rule) => /\bellipsis\b/.test(value(r, 'text-overflow'))
const givesWay = (r: Rule) => clips(r) && ellipsis(r) && /^0(px)?$/.test(value(r, 'min-width'))
const neverShrinks = (r: Rule) => /^(none\b|[\d.]+ 0\b)/.test(value(r, 'flex')) || value(r, 'flex-shrink') === '0'

// Neither, and why. A new entry needs a reason as good as these.
const ONE_LINE: Array<[why: string, rules: string[]]> = [
  ['read by screen readers and drawn nowhere: a 1px box, clipped', [
    'styles/01-tokens-base.css: .visually-hidden',
    'styles/42-list-pills-step-lines.css: .list-pill .pill-words',
    'composer.css: .rec-live',
    'send-choices.css: .spoken-way:not(:focus-visible)',
    'styles/13-sheets-menus.css: button.sheet-way-out:not(:focus-visible)',
  ]],
  ['a row that sets one line for what is in it; the text of any length in it is a child that gives way, named here', [
    'styles/02-rail-sidebar.css: .channel', // .channel-name, .channel-role
    'styles/04-chat-header.css: .chat-title', // .chat-title .title-text
    'styles/05-messages.css: .reply-preview', // .reply-preview span, .reply-text
    'styles/20-chat-start-thread-cards.css: .thread-card-name', // .thread-card-name > :not(.thread-card-count)
    'styles/56-notifications.css: .notice-head', // .notice-head b, .notice-where
    'settings.css: .settings-nav-item', // .settings-nav-item > span
    'settings.css: .settings-subnav-item', // .settings-subnav-item > span
    'send-way.css: .activity-out', // the last look of what stood on the line, as it was cut there
    'send-way.css: .footer-line.send-strip', // .strip-step; the agent's words wrap instead (item 89)
    'calm-lists.css: .cm-where', // .cm-place
    'media.css: .present-bar', // .present-bar span
    'media.css: .new-bar button', // .new-bar-jump; the other button is two words
  ]],
  ['the word on a control, the app\'s own; its variants set their own widths (wide, medium, in settings)', [
    'styles/07-buttons-containers.css: .button',
  ]],
  ['a table cell: the table sizes its columns, and its wrapper scrolls on purpose', [
    'styles/37-agent-markdown.css: .kv-table tbody th',
    'styles/40-workspace.css: .ws-table th button',
    'styles/40-workspace.css: .ws-table td',
    'styles/41-tables-block-rhythm.css: .md-table.kv-table tbody .short',
    'styles/41-tables-block-rhythm.css: .md-table .num',
    'styles/41-tables-block-rhythm.css: .md-table thead th.fit',
    "styles/41-tables-block-rhythm.css: .md-table-wrap[data-cards='nothing'][data-fits] thead th, .md-table-wrap[data-fits]:is([data-cards='nothing'], [data-cards='headers']) tbody :is(th, td)",
    'usage/usage.css: .us-table th, .us-table td',
  ]],
  ['a channel chip\'s glyph glued to the first word of the name, or to the first letters of a word too long for a line (ChannelChip)', [
    'styles/37-agent-markdown.css: .markdown .channel-chip .chip-lead',
  ]],
  ['out of the flow (absolute or fixed) and the app\'s own short words or a time: no row is sized by it', [
    'styles/23-metrics-desktop.css: .chat:not(.picking) .message.compact:not(.needs, :where([data-wheeling] *)):hover > .row-time',
    "styles/60-compact-messages.css: :root[data-messages='compact'] .message-head .message-time",
    'styles/53-offline-skeleton-gaps.css: .offline-age',
    'tips.css: .tip-line.over-ways',
    'settings.css: .settings-slider-mark > span',
  ]],
  ['the app\'s own short words or a number, in a grid track sized to it or alone on its line: no flex row to give way in', [
    'styles/05-messages.css: .with-stop',
    'styles/66-dashboard.css: .db-meter-detail',
    'hub-update.css: .changelog-date',
    'usage/plans.css: .pl-numbers',
    'usage/plans.css: .pl-when',
  ]],
  ['the pictures of Help: a few short words of the app\'s own, drawn small in a box that cuts them, and read by nobody (aria-hidden)', [
    'help/help.css: .hs-box > span:not(.hs-ways)',
    'help/help.css: .hs-thread b, .hs-link b',
    'help/help.css: .hs-card small, .hs-row small, .hs-dlg small, .hs-body small, .hs-page-of small',
    'help/help.css: .hs-names div:not(.hs-grow, .hs-grow > div)',
    'help/help.css: .hs-menu div',
    'help/help.css: .hs-row b',
    'help/help.css: .hs-field',
    'help/help.css: .hs-log code, .hs-line code',
    'help/help.css: .hs-set > nav div',
    'help/help.css: .hs-pills i',
  ]],
  ['a placeholder: its field clips it, and a pseudo-element takes no min-width', [
    'styles/08-composer.css: .composer textarea::placeholder',
  ]],
  ['gives way down to a floor of its own, not to nothing', [
    'styles/19-header-crumbs-search.css: .crumb-parent', // 48
    'styles/09-dialogs.css: .forward-sub', // 30 % of its row: which of two chats of one name it is
    'logs.css: .log-picked-words > small', // 40, and under that it goes whole, to a second line nobody sees
  ]],
  ['cut only while its box gets wider: an ellipsis would come and go', [
    'calm-lists.css: .cm-toast[data-opens] > span',
  ]],
]

test('every one-line rule gives way with an ellipsis or says it never shrinks', () => {
  const allowed = new Set(ONE_LINE.flatMap(([, list]) => list))
  const undecided = rules.filter((r) => oneLine(r) && !givesWay(r) && !neverShrinks(r)).map(name)
  expect(undecided.filter((n) => !allowed.has(n))).toEqual([])
  // An entry is for a rule that needs it: one that is gone, or complete now, leaves the list.
  expect([...allowed].filter((n) => !undecided.includes(n))).toEqual([])
})

// A box as wide as its content (max-content, fit-content) is as wide as the longest thing put in it.
// Each one is named with what bounds it; one that holds text of any length has a cap and text that
// wraps or gives way inside it.
const CONTENT_WIDE: Record<string, string> = {
  'help/help.css: .walk-card': 'the words of a walkthrough, at most 340px or the window less its edges (max-width); they wrap',
  'styles/05-messages.css: div.steps': 'a line of another agent\'s words, as wide as they are up to the message (max-width: 100%); its name and its words give way',
  'styles/06-markdown.css: .spoiler-block': 'a spoiler over a code block or a list, as wide as that up to the message (max-width: 100%); its text wraps',
  'styles/06-markdown.css: .codeblock': 'a code block, as wide as its widest line up to the message; the lines inside scroll (.codeblock pre)',
  'styles/07-buttons-containers.css: .container': 'a card in a message, as wide as its text up to the message: the text wraps',
  'styles/07-buttons-containers.css: .voice-message.compact': 'a short voice note on a phone, as long as its bars (Chat.tsx phoneBarCount: no more than fit the full pill, which is capped at the message: max-width 100%)',
  'styles/08-composer.css: .snackbar.bad': 'capped at 480px and the box less 32px; its words wrap (.snackbar span)',
  'styles/08-composer.css: .snackbar.over-layer, .said-head': 'capped at min(480px, the window less 32px); its words wrap (.snackbar span)',
  'styles/23-metrics-desktop.css: .sheet': 'a menu as wide as its longest label, 160 to 320 (.sheet); a label wraps, and breaks a word longer than the menu (.sheet-item-text)',
  'styles/28-tooltip.css: .tip': 'capped at 190px and wraps',
  'styles/02-rail-sidebar.css: .sidebar [data-older-only] > .tree .channel.older': 'a count and the word older in the automatic track; the adjacent channel name gives way',
  'styles/39-threads-popout-relay.css: .threads-popout': 'capped by --threads-popout-max; its names give way (.threads-popout-name)',
  'styles/41-tables-block-rhythm.css: .md-table-card.boxed': 'a table\'s card, as wide as the table; the wrapper inside scrolls',
  'styles/53-offline-skeleton-gaps.css: :is(.offline-pill, .error-pill)': 'the app\'s own words on the connection or on what failed, capped at the window or the card less 24px; its words wrap',
  'styles/53-offline-skeleton-gaps.css: .copy-notice': 'clipboard status only, capped at the window less 24px and wraps',
  'styles/63-preview-info.css: .preview-info-pop': 'capped at min(320px, 80vw) and wraps',
  'media.css: .text-file': 'capped at 100% and clipped; its name gives way (.text-file-name)',
  'media.css: html[data-desktop] .embeds.removable': 'border box capped at 100%, including the space reserved for Remove previews',
  'media.css: .video-fallback': 'short playback error and optional Download link, capped at the player less 80px and wraps',
  'attach-sheet.css: .attach-sheet.grid .attach-bar': 'a bar of the app\'s own buttons over the grid',
  'attach-sheet.css: .attach-bar button': 'an action keeps its built-in label; the bar is capped at the drawer less 16px and scrolls horizontally',
  'phone-list.css: .sidebar .list-pill': 'capped at 100%; the app\'s own words',
  'phone-list.css: html:not([data-desktop]) { .sidebar .side-title }': 'capped at the width of the header; the remaining space is a separate scroll-to-top target',
  'profile.css: .self-sheet .profile-bubble': 'capped at the card less 122px; its text gives way',
  'profile.css: .self-sheet .profile-dock': 'the profile sheet\'s own buttons',
  'calm-lists.css: .cm-toast': 'capped at the page less its insets; the app\'s own words',
  'terminal.css: .tm-keys > button:is(:nth-child(-n + 3), :last-child)': 'esc, tab, ctrl and paste, the app\'s own words, with 3px on both sides',
  'settings.css: .settings-phone-row[aria-description] > span': 'the row\'s own label; the theme name or what waits, after it, gives way (::after)',
  'voice-note.css: .numbered-file': 'a file of a voice note with its number at the corner, capped at the message (max-width: 100%); the file inside gives way as it does without one',
  'voice-note.css: .voice-words summary': 'the app\'s own word, Transcript; the transcript below wraps',
}

test('every box sized by its content is named, with what bounds it', () => {
  const wide = rules.filter((r) => ['width', 'min-width', 'inline-size', 'flex-basis', 'flex'].some((p) => /\b(max-content|fit-content)\b/.test(value(r, p)))).map(name)
  expect(wide.filter((n) => !CONTENT_WIDE[n])).toEqual([])
  expect(Object.keys(CONTENT_WIDE).filter((n) => !wide.includes(n))).toEqual([])
})

// text-overflow draws its ellipsis for the text of a block, never for the children of a flex or grid
// container: said on one, the text is cut with no ellipsis at all. The rule goes on the child that holds
// the text. Those that say it on a container today: the first has a child that carries it; the others hold
// their text as a bare node beside an icon and are cut plain until their component wraps it in an element.
const ELLIPSIS_ON_A_ROW: Record<string, string> = {
  'styles/19-header-crumbs-search.css: .crumb-parent': 'its label carries the ellipsis (.crumb-parent-label)',
  'styles/56-notifications.css: .notice-where': 'bare text (Notice.tsx)',
}

test('no flex or grid container asks for an ellipsis it cannot draw', () => {
  const rows = rules.filter((r) => ellipsis(r) && /^(inline-)?(flex|grid)\b/.test(value(r, 'display'))).map(name)
  expect(rows.filter((n) => !ELLIPSIS_ON_A_ROW[n])).toEqual([])
  expect(Object.keys(ELLIPSIS_ON_A_ROW).filter((n) => !rows.includes(n))).toEqual([])
})

// .clip is defined once, in the first sheet, one class strong: every component rule comes after it, so a
// component overrides a property of it by saying so and never loses to it by accident.
test('.clip is one rule in the first sheet', () => {
  const clip = rules.filter((r) => r.selector.split(',').some((s) => s.trim() === '.clip'))
  expect(clip.map(name)).toEqual([`${listed[0]}: .clip`])
  expect(Object.fromEntries(clip[0]!.decls)).toEqual({ 'min-width': '0', overflow: 'clip visible', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' })
  expect(givesWay(clip[0]!) && oneLine(clip[0]!)).toBe(true)
})
