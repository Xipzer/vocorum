// Discord's markdown subset, rendered to React (never HTML strings):
// headings, -# subtext, quotes (> and >>>), lists, code blocks, inline code,
// bold/italic/underline/strike/spoiler, links, mentions, timestamps, emoji.

import { byName } from './by-name.ts'
import { redCard } from './says-failed.ts'
import { Failsafe } from './Failsafe.tsx'
import { highlight } from './highlight.tsx'
import { cloneElement, createContext, isValidElement, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { documentText } from './document-text.ts'
import { Icon, type IconName } from './icons.tsx'
import { FriendThread } from './passes.tsx'
import { friendName } from './pass-list.ts'
import { nameMenu, usePress } from './Sheet.tsx'
import { countedResults } from './counted-results.ts'
import { apostrophes } from '../../src/apostrophes.ts'
import { COVERED, coverFile, coveredNumber, coverSecrets, displayText, DOTS, uncovered } from '../../src/hidden-words.ts'
import { pressable } from './pressable.ts'
import { cutWords, hideSpoilers, splitOutsideSpoilers, spoilerScanner, spoilerSpans } from '../../src/spoiler-text.ts'
import { agentWords, hourCycle, plain } from './text.ts'
import { directionOf } from './direction.ts'
import { relativeTime, timestampDate } from '../../src/relative-time.ts'
import { CustomEmoji, emojify } from './emoji.tsx'
import { footerModel } from './ModelBadge.tsx'
import { RunFooter } from './RunFooter.tsx'
import { LoginCode } from './login.tsx'
import { modelName } from './providers.tsx'
import { LitWords } from './lit-words.tsx'
import { modelWords, usingItem } from '../../src/thread-model.ts'
import { cellText, columnKinds, mayBreak, PROSE_CELL, SHORT_HEADER, stacks } from './table-columns.ts'
import { listen } from './perf.ts'
import { useFold } from './found.ts'
import { ENGLISH } from './time-format.ts'
import { byWords, refold } from './unfold.ts'
import { shareOrigin } from './native.ts'
import { chatLink } from '../../src/chat-link.ts'
import { helpLink } from '../../src/help/link.ts'
import { every } from './seconds.ts'
import { FilePath } from './FilePath.tsx'
import { commandIntoBox } from './message-box.ts'
import { signsOf } from '../../src/signs.ts'

export type MarkdownContext = {
  userName: (id: string) => string | null
  channelName: (id: string) => string | null
  // A click on a person's mention: their profile card beside it, as on Discord. False when the hub does not know them.
  openUser?: (id: string, at: Element | null) => boolean
  /** A right click on a name on a computer: that person's menu. */
  userMenu?: (id: string, at: { x: number; y: number }, el: Element) => void
  openRole?: (id: string, at: Element) => void
  openChannel?: (id: string) => void
  openMessage?: (channelId: string, messageId: string) => void
  // The hub thread of a Kimaki session ID, when known.
  sessionThread?: (sessionId: string) => string | null
  /** A channel's or a thread's own sign. */
  placeIcon?: (id: string) => IconName
  // A role mention's name and colour.
  role?: (id: string) => { name: string; color: number } | null
  /** What opens a page of the server's own, null for one there is not. */
  serverPage?: (page: string) => (() => void) | null
  // Long press or right click on a link: the link sheet.
  /** A document of its own: a link `#name` goes to the heading of that name. Left out, it is words. */
  toHeading?: (name: string) => void
  linkMenu?: (link: { url: string; channelId?: string; label?: string }, at: { x: number; y: number }) => void
  // Set by Markdown for emoji-only messages: emoji render large.
  jumbo?: boolean
  // Choices for user (5), role (6), mentionable (7) and channel (8) menus, of the server the menu's channel is in.
  selectOptions?: (type: number, channelTypes?: number[], channelId?: string) => Array<{ label: string; value: string; description?: string }>
}

// A star before a full stop, a slash or a dash stands for any name (*.png and page-*), unless one name is slanted: *.env*.
const INLINE_MARKUP =
  /(`+)([\s\S]*?[^`])\1(?!`)|\[([^\]\n]+)\]\(<?(https?:\/\/[^\s)>]+|\/attachments\/\d+\/[\w.!~*'()%-]+\?ex=[a-f0-9]{1,12}&hm=[a-f0-9]{32})>?\)|<(https?:\/\/[^\s>]+)>|(https?:\/\/[^\s<]+[^\s<.,:;"')\]!?*_~|])|<@!?(\d+)>|<@&(\d+)>|<#(\d+)>|<t:(-?\d+)(?::([tTdDfFR]))?>|<a?:(\w+):(\d+)>|\*\*([\s\S]+?)\*\*(?!\*)|__([\s\S]+?)__(?!_)|\*(?!(?!(?:[-./][^\s*]*[^\s*/]|\.{3}[^*\n]*[^\s*])\*(?![\w*./]))[-.,;:/)\]])((?:\*\*[^*]+\*\*|[^\s*])(?:(?:\*\*[^*]+\*\*|[^*]|\*(?=\s))*?(?:\*\*[^*]+\*\*|[^\s\\*]))?)\*(?!\*)|\b_((?:\\[\s\S]|[^\\\s_])(?:(?:\\[\s\S]|[^\\])*?(?:\\[\s\S]|[^\\\s_]))?)_\b|~~([\s\S]+?)~~|\|\|([\s\S]+?)\|\||\\(_|[^\w\s])|\b(ses_[A-Za-z0-9]{24,28})\b|<\/([\w-]+(?: [\w-]+){0,2}):(\d+)>|<id:(customize|browse|guide|linked-roles)>|(?<![\w@])@(everyone|here)\b/

// Only explicit address autolinks. Do not make arbitrary schemes, percent
// escapes, mail headers or text inside a link into a second destination.
const ADDRESS = /<(?<email>[\w.+-]{1,64}@[A-Za-z0-9.-]{1,253})>/
const INLINE = new RegExp(`${INLINE_MARKUP.source}|${ADDRESS.source}|(?<covered>${COVERED})`)
const IN_DOCUMENT = new RegExp(`${INLINE.source}|\\[(?<headingWords>[^\\]\\n]+)\\]\\(#(?<heading>[^\\s)]+)\\)`)
function emailAddress(address: string) {
  const [local, domain] = address.split('@')
  return local && domain && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') &&
    /\.[a-z]{2,63}$/i.test(domain) && domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
}

const GUILD_NAV: Record<string, string> = { customize: 'Channels & Roles', browse: 'Browse Channels', guide: 'Server Guide', 'linked-roles': 'Linked Roles' }

// A name as a button: a click, Enter or Space.
const button = (run: (at: HTMLElement) => void) => {
  const press = (e: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>) => {
    if ('key' in e && e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    e.stopPropagation()
    run(e.currentTarget)
  }
  return { role: 'button', tabIndex: 0, onClick: press, onKeyDown: press }
}

/** The names of the commands the chat takes from him (Chat.tsx). */
export const ChatCommands = createContext<ReadonlySet<string>>(new Set())
/** A command by its name (`null`: not one that is typed). Where the chat takes it, a press puts it into the message box, for him to run. */
export function CommandName({ name, title, className, children }: { name: string | null; title: string; className: string; children: ReactNode }) {
  const here = useContext(ChatCommands).has(name ?? '')
  return <span {...(here && button(() => commandIntoBox(name!)))} className={`mention ${className}${here ? '' : ' muted-mention'}`} title={title}>{children}</span>
}

// A person's mention opens their profile card, by click, Enter or Space; one the hub cannot name is plain text.
function UserMention({ id, ctx }: { id: string; ctx: MarkdownContext }) {
  const name = ctx.userName(id)
  if (!name || !ctx.openUser) return <span className={`mention${name ? '' : ' muted-mention'}`} data-tag={`<@${id}>`} dir={directionOf(name)}>@{name ?? 'unknown-user'}</span>
  const open = (e: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>) => {
    if ('key' in e && e.key !== 'Enter' && e.key !== ' ') return
    if (!ctx.openUser!(id, e.currentTarget)) return
    e.preventDefault()
    e.stopPropagation()
  }
  return (
    <span className="mention" data-tag={`<@${id}>`} dir={directionOf(name)} role="button" tabIndex={0} onClick={open} onKeyDown={open} onContextMenu={nameMenu(ctx.userMenu && ((at, el) => ctx.userMenu!(id, at, el)))}>
      @{name}
    </span>
  )
}

// <t:…:R> stays current; every style shows the full date on hover, as in Discord.
function TimeMention({ date, style }: { date: Date; style: string | undefined }) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (style !== 'R') return
    return every(30_000, () => tick((n) => n + 1))
  }, [style])
  return (
    <time className="timestamp-mention" dateTime={date.toISOString()} title={formatTimestamp(date, 'F')}>
      {formatTimestamp(date, style)}
    </time>
  )
}

function formatTimestamp(date: Date, style = 'f'): string {
  if (style === 'R') return relativeTime(date)
  // Times follow the time format chosen in Appearance, as Discord's stamps do.
  const options: Record<string, Intl.DateTimeFormatOptions> = {
    t: { timeStyle: 'short', ...hourCycle() },
    T: { timeStyle: 'medium', ...hourCycle() },
    d: { dateStyle: 'short' },
    D: { dateStyle: 'long' },
    f: { dateStyle: 'long', timeStyle: 'short', ...hourCycle() },
    F: { dateStyle: 'full', timeStyle: 'short', ...hourCycle() },
  }
  return date.toLocaleString(ENGLISH, options[style] ?? options['f'])
}

// The hub strips its origin from attachment URLs in message text. INLINE
// accepts only its signed route. Reject path separators and dot segments
// before the browser normalises the single encoded filename.
function validAttachmentName(url: string) {
  try {
    const name = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1, url.indexOf('?')))
    return name !== '.' && name !== '..' && !/[\\/\0]/.test(name)
  } catch { return false }
}

// The link's own sheet, not the message's: right clicks stop here.
export function useLinkPress(ctx: MarkdownContext | undefined, link: { url: string; channelId?: string; label?: string }) {
  const press = usePress((at) => ctx?.linkMenu?.(link, at))
  if (!ctx?.linkMenu) return {}
  return {
    ...press,
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
      e.stopPropagation()
      press.onContextMenu(e)
    },
  }
}

function Link({ url, ctx, title, children }: { url: string; ctx: MarkdownContext; title?: string; children: ReactNode }) {
  const local = url.startsWith('/attachments/')
  // The address itself is whole; only its words are dots.
  const values = useContext(Values) ?? []
  const href = local ? new URL(url, shareOrigin()).href : byName(uncovered(url, values))
  const press = useLinkPress(ctx, { url: href, label: local ? 'Attachment' : undefined })
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" title={local ? undefined : title} {...press}>
      {children}
    </a>
  )
}

/** Plain words whose addresses can be pressed, each shown as what it is: no other markup is read (a person's bio). */
export function WordsWithLinks({ text }: { text: string }) {
  return withLinks(displayText(text), emojify)
}
const withLinks = (text: string, words: (part: string, key: string) => ReactNode) =>
  text.split(/(https?:\/\/[^\s<]+[^\s<.,:;"')\]!?*_~|])/).map((part, i) => i % 2 ? <Link key={i} url={part} ctx={PLAIN}>{part}</Link> : words(part, `${i}`))

/** A file's text as it stands: code in its colours, in plain words the addresses can be pressed, its passwords and keys
 *  behind dots as in the chat. */
export const FileWords = memo(function FileWords({ lang, text }: { lang: string; text: string }) {
  const covered = coverFile(lang, text)
  const drawn = highlight(lang, covered.text)
  const words = typeof drawn === 'string' && drawn.length <= 60_000 ? withLinks(drawn, (part) => part) : drawn
  return covered.values.length ? <Values.Provider value={covered.values}>{withHidden(words)}</Values.Provider> : words
})
/** The same for the reader of a file (CodeText.tsx), which draws it part by part: what is covered is found in the whole. */
export const drawnCode = (lang: string, part: string) => {
  const drawn = highlight(lang, part)
  return withHidden(typeof drawn === 'string' ? withLinks(drawn, (words) => words) : drawn)
}
const PLAIN: MarkdownContext = { userName: () => null, channelName: () => null }

/** Words of somebody after the app's own on one line: what they end with stays with them. */
const apart = (text: string, words: ReactNode) => directionOf(text) ? <bdi>{words}</bdi> : words

// As wide as two letters: Chinese, Japanese, Korean, emoji.
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\u{1f000}-\u{3ffff}]/u
// Its first word, or the first letters of one too long for a narrow line (Chinese and Thai have no spaces), and its last
// letters, enough to hold the rest of it: a name of one endless word must still be able to break.
const firstWord = (text: string) => { const word = text.match(/^\S*/)![0], signs = signsOf(word); return signs.reduce((n, sign) => n + (WIDE.test(sign) ? 2 : 1), 0) > 24 ? signs.slice(0, 6).join('') : word }
const restWords = (text: string) => text.slice(firstWord(text).length)
const lastWord = (text: string) => signsOf(text.match(/\S*$/)![0]).slice(-12).join('')

// A link to a channel or thread on this hub, or a Kimaki session ID: shown by name, opens in place.
/** A topic of Help, which an agent answered with: it opens here, whatever address of the hub the agent knew. */
function HelpChip({ to, name, url, ctx }: { to: string; name: string; url: string; ctx: MarkdownContext }) {
  const press = useLinkPress(ctx, { url })
  return (
    <a href={to} className="mention channel-chip" data-tag={url} dir={directionOf(name)} {...press}>
      <span className="chip-lead"><Icon name="help" size={14} />{firstWord(plain(name))}</span>
      <span>{restWords(plain(name))}</span>
    </a>
  )
}
function ChannelChip({ id, name, url, ctx, title, message }: { id: string; name: string; url: string; ctx: MarkdownContext; title?: string; message?: string }) {
  const press = useLinkPress(ctx, { url, channelId: id })
  const rest = restWords(plain(name)), last = message ? lastWord(rest) : ''
  const toMessage = message && (
    <>
      <Icon name="chevron" size={12} />
      <Icon name="chat" size={14} />
    </>
  )
  return (
    <a
      href={`#/c/${id}${message ? `/${message}` : ''}`}
      className="mention channel-chip"
      data-tag={message ? url : `<#${id}>`}
      dir={directionOf(name)}
      title={title ?? url}
      onClick={(e) => {
        e.preventDefault()
        if (message && ctx.openMessage) ctx.openMessage(id, message)
        else ctx.openChannel?.(id)
      }}
      {...press}
    >
      {/* When the pill wraps, the glyph never parts from the first word, nor the message's sign from the last. */}
      <span className="chip-lead">
        <Icon name={ctx.placeIcon?.(id) ?? 'hash'} size={14} />
        {firstWord(plain(name))}
        {!last && toMessage}
      </span>
      <span>{rest.slice(0, rest.length - last.length)}</span>
      {last && <span className="chip-lead">{last}{toMessage}</span>}
    </a>
  )
}

// The passwords and keys of the message being drawn (src/hidden-words.ts). Null where none is: its words are not covered yet.
/** What is behind the dots of the words below it, by number. */
export const Values = createContext<readonly string[] | null>(null)
const COVERS = new RegExp(`(${COVERED})`, 'g')

// A password or key: dots, and one press shows it. Where only a line stands (in a link) the dots stay.
function Hidden({ n }: { n: number }) {
  const value = useContext(Values)?.[n]
  // The value it was pressed for: another in its place, after an edit, is hidden again.
  const [shown, setShown] = useState<string>()
  if (value === undefined) return DOTS
  if (shown === value) return <span className="hidden-value shown">{value}</span>
  const show = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setShown(value)
  }
  return (
    <span className="hidden-value" role="button" tabIndex={0} aria-label="Hidden value, show it" title="Show" onClick={show}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') show(e) }}>
      {DOTS}
    </span>
  )
}
// Words already drawn (code in its colours), with what is hidden in them made pressable.
function withHidden(node: ReactNode, key = 'h'): ReactNode {
  if (typeof node === 'string') {
    if (!node.includes(DOTS)) return node
    // A split by a pattern with two groups: words, cover, number, words, …
    return node.split(COVERS).flatMap((part, i, all): ReactNode[] => (i % 3 === 0 ? (part ? [part] : []) : i % 3 === 1 ? [<Hidden key={`${key}${i}`} n={coveredNumber(all[i + 1]!)} />] : []))
  }
  if (Array.isArray(node)) return node.map((n, i) => withHidden(n, `${key}${i}-`))
  return isValidElement<{ children?: ReactNode }>(node) && node.props.children ? cloneElement(node, undefined, withHidden(node.props.children, key)) : node
}

/** Words shown as they were typed, or said: no markup is read. */
export function PlainWords({ text }: { text: string }) {
  const covered = useMemo(() => coverSecrets(text), [text])
  return covered.values.length ? <Values.Provider value={covered.values}>{withHidden(covered.text)}</Values.Provider> : text
}

// `block`: it holds a code block, a list or another block, so it is one itself.
function Spoiler({ children, inLink, block }: { children: ReactNode; inLink?: boolean; block?: boolean }) {
  const [shown, setShown] = useState(false)
  const reveal = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setShown(true)
  }
  const Tag = block ? 'div' : 'span'
  return (
    <Tag className={`spoiler${block ? ' spoiler-block' : ''}${shown ? ' shown' : ''}`} onClick={shown ? undefined : reveal}
      {...(!shown && !inLink && { role: 'button', tabIndex: 0, 'aria-label': 'Show spoiler', onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') reveal(e)
      } })}>
      <Tag style={shown ? undefined : { visibility: 'hidden' }}>{children}</Tag>
    </Tag>
  )
}

// Machine tokens in agent prose, coloured by what they are (like a terminal's grey ids):
// session ids, snowflakes and hashes dim and monospace; paths monospace; durations,
// sizes, percentages and token counts with even figures; key= in key=value dim. A path's line goes with it.
const SEMANTIC = /(\bses_[A-Za-z0-9]{12,}\b|\b\d{17,20}\b|\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,12}\b)|((?:(?:~|\.{1,2})\/[\w.@~-]+(?:\/[\w.@~-]+)*\/?|\/[\w.@~-]+(?:\/[\w.@~-]+)+\/?|\b[\w-]+(?:[\/.][\w-]+)*\.(?:tsx?|jsx?|mjs|cjs|py|rs|go|md|json|css|ya?ml|toml|sh|html|sql|lock)\b)(?::\d+\b)?)|(\b\d+m \d+s\b|\b\d+(?:[.,]\d+)*\s?(?:ms|s|m|h|%|KB|MB|GB|tokens?|lines?)(?![\w]))|(\b[a-z_][\w.-]*=)(?=\S)/gi
// A path, or words joined by slashes ("why/when/how", "and/or", a date)? A path starts its
// own token; ./ ../ and ~/ say so outright, and an absolute one must look like a place on
// disk: a known root, a file name with an extension, a trailing slash, or three levels deep.
const ROOTS = /^\/(?:home|Users|usr|etc|var|tmp|opt|mnt|srv|bin|sbin|lib|dev|proc|sys|run|root|private|Volumes|Library|Applications|System|data|app|workspace)\//
function isPath(whole: string, before: string) {
  const token = whole.replace(/:\d+$/, '')
  if (!token.includes('/') || !/^[~./]/.test(token)) return true
  if (/[\w/.~@-]/.test(before)) return false
  if (token[0] !== '/') return true
  return ROOTS.test(token) || token.endsWith('/') || /\.[A-Za-z][\w-]*$/.test(token) || token.split('/').length > 3
}
// A long run with no space in it (a pasted hash, a minified line) gets a break chance every
// RUN characters: the browser lays out one unbroken run of thousands of characters in
// time that grows with its square. <wbr> adds no character, so copying is unchanged.
const RUN = 64
const LONG_RUN = new RegExp(`\\S{${RUN * 2},}`)
function breakable(nodes: ReactNode[], key: string): ReactNode[] {
  if (!nodes.some((node) => typeof node === 'string' && LONG_RUN.test(node))) return nodes
  return nodes.flatMap((node, i) => {
    if (typeof node !== 'string' || !LONG_RUN.test(node)) return [node]
    const out: ReactNode[] = []
    let run = 0, from = 0
    for (let at = 0; at < node.length; at++) {
      run = /\s/.test(node[at]!) ? 0 : run + 1
      if (run < RUN || at + 1 === node.length || /[\ud800-\udbff]/.test(node[at]!)) continue
      out.push(node.slice(from, at + 1), <wbr key={`${key}w${i}-${at}`} />)
      from = at + 1
      run = 0
    }
    if (from < node.length) out.push(node.slice(from))
    return out
  })
}
// A counted result is marked first (counted-results.ts); the words around it are read for machine tokens.
function semantic(text: string, key: string, before = '', after = ''): ReactNode[] {
  const results = countedResults(text, before, after)
  if (!results.length) return tokens(text, key)
  const out: ReactNode[] = []
  let last = 0
  for (const { from, to, passed } of results) {
    if (from > last) out.push(...tokens(text.slice(last, from), `${key}r${from}`))
    out.push(<span key={`${key}c${from}`} className={passed ? 'sem-pass' : 'sem-fail'}>{text.slice(from, to)}</span>)
    last = to
  }
  if (last < text.length) out.push(...tokens(text.slice(last), `${key}r`))
  return out
}
function tokens(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  let n = 0
  for (const m of text.matchAll(SEMANTIC)) {
    if (m[2] && !isPath(m[2], text[m.index! - 1] ?? '')) continue
    if (m.index! > last) out.push(...emojify(text.slice(last, m.index), `${key}e${n}`))
    const cls = m[1] ? 'sem-id' : m[2] ? 'sem-path' : m[3] ? 'sem-num' : 'sem-key'
    out.push(m[2] ? <FilePath key={`${key}s${n++}`} className={cls} path={m[0]}>{m[0]}</FilePath> : <span key={`${key}s${n++}`} className={cls}>{m[0]}</span>)
    last = m.index! + m[0].length
  }
  if (last === 0) return breakable(emojify(text, `${key}e`), key)
  if (last < text.length) out.push(...emojify(text.slice(last), `${key}e${n}`))
  return breakable(out, key)
}

// Text past CHUNK characters is read in pieces of about that size, cut at a line end where
// there is one: a mark that never closes (a lone _ or **) makes each read run to the end of
// what it is given, so one piece of a 200 000-character message costs what a whole short one
// does. Protect code, spoilers, links and tags before choosing cuts: a cut
// in code can turn its contents into actions. Keep ordinary emphasis together
// too, without running the backtracking INLINE pattern over the whole message.
const CHUNK = 8000
const PROTECTED = /\\(?:_|[^\w\s])|(?<!`)(`+)(?!`)[\s\S]*?[^`]\1(?!`)|\|\|[\s\S]+?\|\||\[[^\[\]\n]+\]\(<?(?:https?:\/\/|\/attachments\/)[^\s>]+>?\)|<[^<>\s]+>|https?:\/\/[^\s<]+|\*\*[^*`|]+\*\*|__[^_`|]+__|~~[^~`|]+~~/g
export function pieces(text: string): string[] {
  if (text.length <= CHUNK) return [text]
  const out: string[] = []
  const spans = text.matchAll(PROTECTED)
  let span = spans.next().value
  let from = 0
  while (text.length - from > CHUNK) {
    const window = text.slice(from, from + CHUNK)
    const line = window.lastIndexOf('\n')
    const space = line > CHUNK / 2 ? line : Math.max(window.lastIndexOf(' '), window.lastIndexOf('\t'))
    let cut = from + (space > CHUNK / 2 ? space + 1 : CHUNK)
    if (/[\ud800-\udbff]/.test(text[cut - 1]!)) cut--
    while (span && span.index < cut) {
      const end = span.index + span[0].length
      if (end > cut) {
        cut = span.index > from ? span.index : end
        break
      }
      span = spans.next().value
    }
    out.push(text.slice(from, cut))
    from = cut
  }
  if (from < text.length) out.push(text.slice(from))
  return out
}

// Kimaki starts each text part with ⬥: drawn as a small accent diamond (the character
// stays in the text, so copying is unchanged, and no font is needed to show it).
const TEXT_MARK = /^⬥\s/
// `before`, `after`: the words around a bold or other mark, for what is read inside it.
type InlineContext = MarkdownContext & { inLink?: boolean; before?: string; after?: string }

// Give a file reference the same soft break after a directory as after a
// hyphen. No invisible characters in copied paths or changes to code blocks.
function inlineCode(value: string): ReactNode {
  if (!/[/\\]/.test(value) || value.length > CHUNK) return value
  const out: ReactNode[] = []
  let start = 0
  for (const match of value.matchAll(/[/\\]+/g)) {
    const end = match.index + match[0].length
    if (end === value.length) break
    // Don't leave a bare root (~/, ../, C:\) at the end of a line.
    if (!start && /^(?:~|\.{1,2}|[a-z]+:)?$/i.test(value.slice(0, match.index))) continue
    out.push(value.slice(start, end), <wbr key={end} />)
    start = end
  }
  return start ? [...out, value.slice(start)] : value
}

// Marks inside marks are read this deep, and past it are the characters they are. A run of thousands of
// stars is a bold in a bold in a bold: read to its end, it overflowed the stack and took the app down.
const DEEPEST = 12
// A bold or a code whose end was cut off with the rest of the message.
const CUT_MARK = /(^|[\s(["'])(?:\*\*|`)(?=\S)([^*`\n]*…)$/
export function inline(text: string, ctx: InlineContext, key = 'i', depth = 0): ReactNode[] {
  if (depth > DEEPEST) return breakable([hideSpoilers(text)], key)
  if (!depth && text.endsWith('…')) text = text.replace(CUT_MARK, '$1$2')
  if (text.length > CHUNK) return pieces(text).flatMap((piece, i) => inlinePiece(piece, ctx, `${key}p${i}`, depth))
  return inlinePiece(text, ctx, key, depth)
}
function inlinePiece(text: string, ctx: InlineContext, key: string, depth: number): ReactNode[] {
  if (TEXT_MARK.test(text)) return [<span key={`${key}-mark`} className="text-mark">⬥</span>, ' ', ...inline(text.slice(2), ctx, key, depth + 1)]
  const out: ReactNode[] = []
  let rest = text
  let n = 0
  const lead = (at = 0) => ((ctx.before ?? '') + text.slice(Math.max(0, text.length - rest.length + at - 160), text.length - rest.length + at)).slice(-160)
  while (rest) {
    const m = (ctx.toHeading ? IN_DOCUMENT : INLINE).exec(rest)
    if (!m) {
      out.push(...semantic(rest, `${key}-t${n}`, lead(), ctx.after))
      break
    }
    if (m.index > 0) out.push(...semantic(rest.slice(0, m.index), `${key}-t${n}`, lead(), rest.slice(m.index, m.index + 40)))
    const k = `${key}-${n++}`
    const within = () => ({ ...ctx, before: lead(m.index), after: (rest.slice(m.index + m[0].length, m.index + m[0].length + 40) + (ctx.after ?? '')).slice(0, 40) })
    const [, ticks, code, linkText, linkUrl, angleUrl, bareUrl, user, role, channel, ts, tsStyle, emojiName, emojiId, bold, underline, italic, italic2, strike, spoiler, escaped, sessionId, command, commandId, guildNav, everyone] = m
    const url = linkUrl ?? angleUrl ?? bareUrl
    const place = url ? chatLink(url) : null, internal = place?.channel
    const help = url ? helpLink(url) : null
    const roleInfo = role ? ctx.role?.(role) : null
    const internalName = internal ? ctx.channelName(internal) : null
    const sessionChannel = sessionId ? ctx.sessionThread?.(sessionId) : null
    const email = m.groups?.email
    if (ticks && code === '/login' && !ctx.inLink) out.push(<LoginCode key={k} />)
    else if (ticks) {
      const words = code!.replace(/^ (.*) $/s, '$1')
      out.push(ctx.inLink ? <code key={k}>{withHidden(inlineCode(words))}</code> : <FilePath key={k} code path={words}>{withHidden(inlineCode(words))}</FilePath>)
    }
    else if (m.groups?.covered) out.push(ctx.inLink ? DOTS : <Hidden key={k} n={coveredNumber(m.groups.covered.slice(DOTS.length))} />)
    else if (m.groups?.heading) {
      const { heading, headingWords } = m.groups, words = inline(headingWords!, { ...ctx, inLink: true }, k, depth + 1)
      out.push(ctx.inLink ? <span key={k}>{words}</span> : <a key={k} {...pressable(() => ctx.toHeading!(heading))} role="link">{words}</a>)
    }
    else if (email) out.push(!ctx.inLink && emailAddress(email) ? <Link key={k} url={`mailto:${email}`} ctx={ctx}>{email}</Link> : m[0])
    // Rich labels can contain emphasis, emoji, names and apparent addresses,
    // but only the outer link owns navigation, long press and the link menu.
    else if (ctx.inLink && url) out.push((linkText ?? url).replace(COVERS, DOTS))
    else if (ctx.inLink && channel) out.push(<span key={k} className="mention" dir={directionOf(ctx.channelName(channel))}>#{plain(ctx.channelName(channel) ?? 'unknown')}</span>)
    else if (internal && internalName) out.push(<ChannelChip key={k} id={internal} name={ctx.openMessage && linkText ? linkText : internalName} url={url!} ctx={ctx} message={place?.message} />)
    else if (help) out.push(<HelpChip key={k} to={help} name={linkText ?? 'Help'} url={url!} ctx={ctx} />)
    else if (sessionId) out.push(sessionChannel && ctx.channelName(sessionChannel) ? <ChannelChip key={k} id={sessionChannel} name={ctx.channelName(sessionChannel)!} url={`${location.origin}/#/c/${sessionChannel}`} ctx={ctx} title={sessionId} /> : <span key={k} className="sem-id">{sessionId}</span>)
    else if (linkUrl?.startsWith('/') && !validAttachmentName(linkUrl)) out.push(m[0])
    else if (url) out.push(<Link key={k} url={url} ctx={ctx} title={linkText ? url : undefined}>{linkText ? inline(linkText, { ...ctx, inLink: true, openUser: undefined, openRole: undefined, sessionThread: undefined }, k, depth + 1) : url.replace(COVERS, DOTS)}</Link>)
    else if (user) out.push(<UserMention key={k} id={user} ctx={ctx} />)
    else if (role) {
      const rgb = roleInfo?.color ? `${(roleInfo.color >> 16) & 255} ${(roleInfo.color >> 8) & 255} ${roleInfo.color & 255}` : null
      out.push(<span key={k} {...(roleInfo && ctx.openRole && button((at) => ctx.openRole!(role, at)))} className={`mention${rgb ? ' role-mention' : roleInfo ? '' : ' muted-mention'}`} data-tag={`<@&${role}>`} dir={directionOf(roleInfo?.name)} style={rgb ? ({ '--role': rgb } as React.CSSProperties) : undefined}>@{roleInfo?.name ?? 'unknown-role'}</span>)
    } else if (channel) out.push(ctx.channelName(channel) ? <ChannelChip key={k} id={channel} name={ctx.channelName(channel)!} url={`${location.origin}/#/c/${channel}`} ctx={ctx} /> : <FriendThread key={k} id={channel} />)
    else if (ts) {
      const date = timestampDate(ts)
      out.push(date ? <TimeMention key={k} date={date} style={tsStyle} /> : m[0])
    }
    else if (emojiName) out.push(<CustomEmoji key={k} name={emojiName} id={emojiId!} jumbo={ctx.jumbo} />)
    else if (command) out.push(ctx.inLink ? `/${command}` : <CommandName key={k} name={command} title={`/${command}`} className="command-mention">/{command}</CommandName>)
    else if (guildNav) {
      const open = !ctx.inLink && ctx.serverPage?.(guildNav)
      out.push(<span key={k} {...(open && button(open))} className={`mention${open ? '' : ' muted-mention'}`}>{GUILD_NAV[guildNav]}</span>)
    }
    else if (everyone) out.push(<span key={k} className="mention">@{everyone}</span>)
    else if (bold !== undefined) out.push(<strong key={k}>{inline(bold, within(), k, depth + 1)}</strong>)
    else if (underline !== undefined) out.push(<u key={k}>{inline(underline, within(), k, depth + 1)}</u>)
    else if (italic !== undefined || italic2 !== undefined) out.push(<em key={k}>{inline((italic ?? italic2)!, within(), k, depth + 1)}</em>)
    else if (strike !== undefined) out.push(<s key={k}>{inline(strike, within(), k, depth + 1)}</s>)
    else if (spoiler !== undefined) {
      const block = !ctx.inLink && holdsBlocks(spoiler)
      out.push(<Spoiler key={`${k}-${spoiler}`} inLink={ctx.inLink} block={block}>{block ? <Markdown text={spoiler} ctx={ctx} /> : inline(spoiler, ctx, k, depth + 1)}</Spoiler>)
    }
    else if (escaped) out.push(escaped)
    rest = rest.slice(m.index + m[0].length)
    // A mark right after a channel pill stays on its line: a long pill cannot push the full stop
    // onto a line of its own.
    const mark = /^[.,;:!?)\]]+/.exec(rest)?.[0]
    const last = out[out.length - 1]
    if (mark && isValidElement(last) && last.type === ChannelChip) {
      out[out.length - 1] = <span key={`${k}-glue`} className="chip-glue">{last}{mark}</span>
      rest = rest.slice(mark.length)
    }
  }
  return out
}

// Discord's code block (wrapped, hairline card), plus a language tag, a copy icon and,
// past 24 lines, a fold so a long paste doesn't bury the conversation.
const FOLD = 24
function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null)
  const attempt = useRef(0)
  const values = useContext(Values) ?? []
  // A late result or a previous check mark must not speak for a new copy.
  const copy = async () => {
    const id = ++attempt.current
    setResult(null)
    try {
      await navigator.clipboard.writeText(uncovered(code, values))
    } catch {
      if (id === attempt.current) setResult('failed')
      return
    }
    if (id !== attempt.current) return
    setResult('copied')
    setTimeout(() => { if (id === attempt.current) setResult(null) }, 1500)
  }
  const lines = code.split('\n').length
  const [open, setOpen] = useFold(lines <= FOLD)
  return (
    <div className={`codeblock${open ? '' : ' folded'}${/^(diff|patch)$/i.test(lang) ? ' diff' : ''}`}>
      <div>
        <pre>
          {/* Floated inside the card so the first lines wrap around it instead of under it. */}
          <div className="codeblock-tools" data-failed={result === 'failed' || undefined}>
            {result === 'failed' ? <span role="alert">Copy failed</span> : lang && <span className="codeblock-lang">{lang}</span>}
            <button
              className="codeblock-copy"
              aria-label={result === 'copied' ? 'Copied' : 'Copy code'}
              onClick={copy}
            >
              <Icon name={result === 'copied' ? 'check' : 'copy'} size={16} />
            </button>
          </div>
          <code>{withHidden(highlight(lang, code))}</code>
        </pre>
      </div>
      {lines > FOLD && (
        <button className="codeblock-fold" aria-expanded={open} onClick={(e) => {
          const words = e.currentTarget.previousElementSibling as HTMLElement
          // He has read to its foot: opened, he goes on from there.
          refold(words, () => setOpen(!open), open ? 'foot' : words.offsetHeight - 36)
        }}>
          {/* All of them: how many are hidden depends on how many wrap. */}
          {open ? 'Show less' : `Show all ${lines} lines`}
        </button>
      )}
    </div>
  )
}

// One gutter row. Tool rows push a trailing "(694 ms)" to the right, like a log's timing column.
function StatusRow({ tone, mark, text, ctx, id }: { tone: Tone; mark: string; text: string; ctx: MarkdownContext; id: string }) {
  const timing = tone === 'tool' ? /\s*\((\d+(?:[.,]\d+)?\s?(?:ms|s|m))\)[_*]*\s*$/.exec(text) : null
  const body = timing ? text.slice(0, timing.index) : text
  // Kimaki's "┣ bash _cd …_" lines: the tool name as a quiet mono label, then what it did.
  const named = tone === 'tool' ? /^([a-z][\w-]{1,24})\s+(.+)$/.exec(body) : null
  return (
    <div className={`status-row ${tone}`}>
      <i aria-label={TONE_LABEL[tone]} data-glyph={mark} />
      <span className="status-text" dir={named ? undefined : directionOf(body)}>
        {named ? (
          <>
            <span className="tool-name">{named[1]}</span> {apart(named[2]!, inline(named[2]!, ctx, id))}
          </>
        ) : (
          inline(body, ctx, id)
        )}
      </span>
      {timing && <span className="status-time num">{timing[1]}</span>}
    </div>
  )
}

type Block =
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'quote'; text: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'subtext'; text: string }
  | { kind: 'relay'; lines: string[] }
  | { kind: 'meta'; items: string[]; mention?: string }
  | { kind: 'gap' }
  | { kind: 'rule' }
  | { kind: 'step'; glyph: string; tool: string; rest: string }
  | { kind: 'table'; head: string[]; align: Array<'left' | 'right' | 'center' | null>; rows: string[][] }
  | { kind: 'callout'; accent: string | null; text: string }
  | { kind: 'kv'; title: string | null; rows: Array<[string, string]> }
  | { kind: 'list'; ordered: boolean; start: number; items: Array<{ depth: number; text: string; n: number | null }> }
  | { kind: 'text'; text: string }
  | { kind: 'spoiler'; text: string }
  | { kind: 'status'; rows: Array<{ tone: Tone; mark: string; text: string }> }

type Tone = 'ok' | 'warn' | 'bad' | 'tool' | 'think' | 'say' | 'info'
// Status lines agents write ("✅ **API**: up", "- ⚠️ stale"): shown as rows with a coloured dot.
// Status lines agents write with emoji become one gutter column, like a terminal log:
// ● ok, ▲ warning, ■ problem, a tool mark for tool calls, quiet marks for thinking,
// speech and notices. One glyph and one colour per kind instead of mixed emoji.
const STATUS = /^\s*(?:[-*] )?(✅|☑️|✔️|🟢|⚠️|⚠|🟡|🟠|❌|🔴|🚨|⛔|🛑|🔧|🛠️|🛠|💭|🗣️|🗣|✋|🤚|↩️|⤵️|🔁|🔄|👋|ℹ️|🎙️|🎙|×|✗)\uFE0F?\s+(.+)$/u
const TONE: Record<string, Tone> = { '✅': 'ok', '☑️': 'ok', '✔️': 'ok', '🟢': 'ok', '⚠️': 'warn', '⚠': 'warn', '🟡': 'warn', '🟠': 'warn', '❌': 'bad', '🔴': 'bad', '🚨': 'bad', '⛔': 'bad', '🛑': 'bad', '×': 'bad', '✗': 'bad', '🔧': 'tool', '🛠️': 'tool', '🛠': 'tool', '💭': 'think', '🗣️': 'say', '🗣': 'say', '✋': 'info', '🤚': 'info', '↩️': 'info', '⤵️': 'info', '🔁': 'info', '🔄': 'info', '👋': 'info', 'ℹ️': 'info', '🎙️': 'say', '🎙': 'say' }
const TONE_LABEL: Record<Tone, string> = { ok: 'Done', warn: 'Warning', bad: 'Problem', tool: 'Tool', think: 'Thinking', say: 'Said', info: 'Note' }

// The first line after `i` that passes `test`, or -1. Worked out once per message, from the
// end: looking ahead from every opening line would take the square of the line count when
// many never close.
function nextOf(lines: string[], test: RegExp) {
  let next: Int32Array | null = null
  return (i: number) => {
    if (!next) {
      next = new Int32Array(lines.length + 1).fill(-1)
      for (let j = lines.length - 1; j >= 0; j--) next[j] = test.test(lines[j + 1] ?? '') ? j + 1 : next[j + 1]!
    }
    return next[i]!
  }
}

// Raw <callout accent="#hex"> … </callout> that reached the text unconverted, its words on the marks' own lines too.
// The last one goes to the message's last line when its end was cut off with it.
function calloutsIn(lines: string[]) {
  const endAfter = nextOf(lines, /<\/callout>\s*$/), next = nextOf(lines, /^<callout\b/)
  return (i: number) => {
    const open = /^<callout\b([^>]*)>(.*)$/.exec(lines[i]!)
    if (!open) return null
    const first = open[2]!.trim(), closed = /^(.*)<\/callout>$/.exec(first), end = closed ? i : endAfter(i)
    if (!closed && end <= i && (first || next(i) >= 0)) return null
    const last = closed ? i : end > i ? end : lines.length
    const within = closed ? [closed[1]!] : [...(first ? [first] : []), ...lines.slice(i + 1, last), ...(end > i ? [lines[end]!.replace(/<\/callout>\s*$/, '')] : [])]
    return { accent: /#([0-9a-f]{6})\b/i.exec(open[1]!)?.[1] ?? null, text: within.join('\n').trim(), last }
  }
}

const LIST_ITEM = /^(\s*)([-*]|(\d+)\.) (.*)$/
const TABLE_ROW = /^\s*\|.*\|\s*$/
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/
const CELL_EDGE = /(?<!\\)\|/g
const edges = (row: string) => row.trim().replace(/^\||\|$/g, '').split(CELL_EDGE)
// A row's || may be a spoiler's mark or two empty cells' edges: whichever fits the columns. A spoiler over
// several cells hides each of them.
function cells(line: string, columns: number) {
  const row = line.trim().replace(/^\||\|$/g, '')
  const plain = edges(line), hidden = splitOutsideSpoilers(row, CELL_EDGE)
  if (hidden.length !== columns && plain.length === columns) return plain.map((c) => c.trim())
  if (hidden.length === columns) return hidden.map((c) => c.trim())
  let each = '', from = 0
  for (const [start, end] of spoilerSpans(row)) {
    each += row.slice(from, start) + row.slice(start + 2, end - 2).split(CELL_EDGE).map((c) => (c.trim() ? `||${c}||` : c)).join(' | ')
    from = end
  }
  return splitOutsideSpoilers(each + row.slice(from), CELL_EDGE).map((c) => c.trim())
}

// Whether words hold a code block, a list or another block, so a spoiler over them is a block too.
const holdsBlocks = (text: string) => text.includes('\n') && blocks(text).some((b) => b.kind !== 'text' && b.kind !== 'gap')

function blocks(source: string, document = false): Block[] {
  const out: Block[] = []
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const fenceEnd = nextOf(lines, /```\s*$/), calloutAt = calloutsIn(lines)
  // A spoiler is found before the blocks inside it, as Discord does: one that opens in a paragraph
  // hides the code, list, heading or quote it runs over (src/spoiler-text.ts).
  const joined = lines.join('\n')
  const nextSpoiler = joined.includes('||') ? spoilerScanner(joined) : null
  const starts: number[] = []
  if (nextSpoiler) for (let i = 0, at = 0; i < lines.length; at += lines[i++]!.length + 1) starts.push(at)
  // The first spoiler that opens on line i, past `column`, and closes on a later line `last`.
  const crossing = (i: number, column: number) => {
    if (!nextSpoiler) return null
    const lineEnd = starts[i]! + lines[i]!.length
    for (let span = nextSpoiler(starts[i]! + column, lineEnd); span; span = nextSpoiler(span[1], lineEnd)) {
      if (span[1] <= lineEnd) continue
      let last = i + 1
      while (last + 1 < lines.length && starts[last + 1]! < span[1]) last++
      return { inner: joined.slice(span[0] + 2, span[1] - 2), from: span[0] - starts[i]!, last, to: span[1] - starts[last]! }
    }
    return null
  }
  // The same for a whole line, kept while the readers below ask about it.
  let asked = -1, found: ReturnType<typeof crossing> = null
  const runsOn = (i: number) => (asked === i ? found : (found = crossing((asked = i), 0)))
  let text: string[] = []
  // A paragraph whose spoiler runs over lines is not read line by line as labels and values.
  let whole = false
  // Discord keeps a blank line between blocks as one empty 22px line; inside a paragraph
  // pre-wrap keeps it already, so only blank lines at a paragraph's edge become gaps.
  const flush = () => {
    let blanks = 0
    while (text.length && !text.at(-1)!.trim()) text.pop(), blanks++
    // Words that go on inside a list's item are written under its words: that is their place in the source, not on the screen,
    // where only their first line would stand in.
    const inItem = text.length && !whole && out.findLast((b) => b.kind !== 'gap')?.kind === 'list' ? /^ {2,}/.exec(text[0]!)?.[0].length ?? 0 : 0
    if (inItem) text = text.map((line) => line.slice(Math.min(inItem, line.search(/[^ ]|$/))))
    if (text.length) out.push((whole ? null : metaLine(text) ?? keyValues(text)) ?? { kind: 'text', text: text.join('\n') })
    for (let b = 0; b < blanks; b++) out.push({ kind: 'gap' })
    text = []
    whole = false
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const fence = /^```(\S*)\s*(.*)$/.exec(line)
    if (fence) {
      // ```lang\n...\n``` or a one-line ```code```
      const sameLine = /^```(.*?)```\s*$/.exec(line)
      if (sameLine && line.length > 6) {
        flush()
        out.push({ kind: 'code', lang: '', code: sameLine[1]! })
        continue
      }
      const end = fenceEnd(i)
      if (end > i) {
        flush()
        const body = lines.slice(i + 1, end + 1)
        body[body.length - 1] = body[body.length - 1]!.replace(/```\s*$/, '')
        if (body[body.length - 1] === '') body.pop()
        const lang = fence[2] ? '' : fence[1]!
        if (fence[2]) body.unshift(fence[1] + (fence[1] ? ' ' : '') + fence[2])
        out.push({ kind: 'code', lang, code: body.join('\n') })
        i = end
        continue
      }
    }
    if (line.startsWith('>>> ')) {
      flush()
      out.push({ kind: 'quote', text: [line.slice(4), ...lines.slice(i + 1)].join('\n') })
      break
    }
    // Consume the first line before looking ahead. A comparison like >5 is
    // ordinary text and must never put the cursor back on the same line.
    if (/^>( |$)/.test(line)) {
      flush()
      const quoted = [line.slice(2)]
      while (i + 1 < lines.length && /^>( |$)/.test(lines[i + 1]!)) quoted.push(lines[++i]!.slice(2))
      out.push({ kind: 'quote', text: quoted.join('\n') })
      continue
    }
    if (document && /^ {0,3}([-*_])(?: *\1){2,} *$/.test(line)) {
      flush()
      // Its own space stands above and below it.
      while (out.at(-1)?.kind === 'gap') out.pop()
      while (lines[i + 1]?.trim() === '') i++
      if (out.length && i + 1 < lines.length) out.push({ kind: 'rule' })
      continue
    }
    const heading = (document ? /^(#{1,6}) (.+)$/ : /^(#{1,3}) (.+)$/).exec(line)
    if (heading) {
      flush()
      out.push({ kind: 'heading', level: Math.min(3, heading[1]!.length), text: heading[2]! })
      // Keep the section break above the heading. Its bottom margin already
      // separates it from its first line, including when that line is a list.
      if (lines[i + 1]?.trim() === '') i++
      continue
    }
    // Tables, step lines and status lines are ours. Discord reads them as words, so a spoiler that opens on one
    // and runs on over the next lines comes first, unless its marks are a row's empty cells.
    // GitHub pipe tables, common in agents' reports (Discord shows them raw).
    const columns = TABLE_ROW.test(line) && TABLE_RULE.test(lines[i + 1] ?? '') ? edges(lines[i + 1]!).length : 0
    const isRow = (at: number) => TABLE_ROW.test(lines[at] ?? '') && (!runsOn(at) || edges(lines[at]!).length === columns)
    if (columns && isRow(i)) {
      flush()
      const head = cells(line, columns)
      // The author's :--- / :---: / ---: win; a plain --- leaves the column to its contents.
      const align = edges(lines[i + 1]!).map((edge) => edge.trim()).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : null))
      const rows: string[][] = []
      i += 2
      while (isRow(i)) rows.push(cells(lines[i++]!, columns))
      i--
      out.push({ kind: 'table', head, align, rows })
      continue
    }
    const callout = calloutAt(i)
    if (callout) {
      flush()
      out.push({ kind: 'callout', accent: callout.accent, text: callout.text })
      i = callout.last
      continue
    }
    // Kimaki's step lines ("┣ shell _Deploy_", "■ write _file_ (12 lines)", a failed "⨯ shell …"):
    // Discord shows them as quiet small text with their glyph, and so do we.
    const step = /^(?:-# )?\s*([┣■◼⨯]\uFE0E?)(\s+)([\w-]+)(.*)$/.exec(line)
    if (step && (line.startsWith('-# ') || !runsOn(i))) {
      flush()
      out.push({ kind: 'step', glyph: step[1]! + step[2]!, tool: step[3]!, rest: step[4]! })
      continue
    }
    if (line.startsWith('-# ')) {
      const meta = metaLine([line.slice(3)])
      if (meta) {
        flush()
        out.push(meta)
        continue
      }
    }
    if (line.startsWith('-# » ')) {
      flush()
      const relay: string[] = []
      while (i < lines.length && lines[i]!.startsWith('-# ')) relay.push(lines[i++]!.slice(3))
      i--
      out.push({ kind: 'relay', lines: relay })
      continue
    }
    if (line.startsWith('-# ')) {
      flush()
      out.push({ kind: 'subtext', text: line.slice(3) })
      continue
    }
    if (STATUS.test(line) && !runsOn(i)) {
      flush()
      const rows: Array<{ tone: Tone; mark: string; text: string }> = []
      for (let m = STATUS.exec(lines[i] ?? ''); m && i < lines.length && !runsOn(i); m = STATUS.exec(lines[++i] ?? '')) rows.push({ tone: TONE[m[1]!] ?? 'warn', mark: m[1]!, text: m[2]! })
      i--
      out.push({ kind: 'status', rows })
      continue
    }
    const item = LIST_ITEM.exec(line)
    if (item) {
      flush()
      const ordered = Boolean(item[3])
      const list: Block & { kind: 'list' } = { kind: 'list', ordered, start: Number(item[3] ?? 1), items: [] }
      while (i < lines.length) {
        const next = LIST_ITEM.exec(lines[i]!)
        if (!next) break
        // A top-level item of the other kind starts a new list, as in Discord.
        if (list.items.length && next[1]!.length < 2 && Boolean(next[3]) !== ordered) break
        const depth = Math.min(Math.floor(next[1]!.length / 2), 3)
        const n = next[3] ? Number(next[3]) : null
        // An item's spoiler may run on over the lines under it and the items nested in it.
        let last = i
        for (let hidden = runsOn(i); hidden; hidden = crossing(last, hidden.to)) last = hidden.last
        list.items.push({ depth, text: [next[4]!, ...lines.slice(i + 1, last + 1)].join('\n'), n })
        i = last + 1
      }
      i--
      out.push(list)
      continue
    }
    if (!line.trim() && !text.length) {
      if (out.length) out.push({ kind: 'gap' })
      continue
    }
    let rest = line
    for (let hidden = runsOn(i), column = 0; hidden; hidden = crossing(i, column)) {
      const end = lines[hidden.last]!
      if (!holdsBlocks(hidden.inner)) {
        // Words only: they stay in the paragraph's own flow.
        text.push(rest, ...lines.slice(i + 1, hidden.last))
        rest = end
        whole = true
      } else {
        const before = rest.slice(0, rest.length - (lines[i]!.length - hidden.from))
        if (before.trim()) text.push(before)
        flush()
        out.push({ kind: 'spoiler', text: hidden.inner })
        rest = end.slice(hidden.to)
      }
      i = hidden.last
      column = hidden.to
    }
    if (rest === line || rest.trim()) text.push(rest)
  }
  flush()
  while (out.at(-1)?.kind === 'gap') out.pop()
  return out
}

/** What a message holds as a code and the chat draws as words: `all` as it is written, `shown` as it stands on the screen. */
export type Code = { kind: 'user' | 'role' | 'channel' | 'time' | 'emoji' | 'command' | 'page'; all: string; shown: string }
type Names = Pick<MarkdownContext, 'userName' | 'channelName' | 'role'>

/** A text as it was written, with what `say` puts for each of its codes and without the marks of a raw callout: the words of a
 *  copy (copy-words.ts). Read in the lines that `blocks` reads for themselves, so what the chat shows as code stays as it is. */
export function spelled(source: string, names: Names, say: (code: Code) => string): string {
  const lines = source.replace(/\r\n/g, '\n').split('\n'), fenceEnd = nextOf(lines, /```\s*$/), calloutAt = calloutsIn(lines)
  const out: string[] = []
  let words: string[] = []
  const add = (...read: string[]) => {
    if (words.length) out.push(codes(words.join('\n'), names, say))
    words = []
    out.push(...read)
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!, callout = calloutAt(i)
    const fence = /^```.*?```\s*$/.test(line) && line.length > 6 ? i : line.startsWith('```') ? fenceEnd(i) : -1
    if (fence >= 0) {
      add(...lines.slice(i, fence + 1))
      i = fence
    } else if (callout) {
      add(spelled(callout.text, names, say))
      i = callout.last
    } else if (line.startsWith('>>> ')) {
      add(`>>> ${spelled([line.slice(4), ...lines.slice(i + 1)].join('\n'), names, say)}`)
      break
    } else if (/^>( |$)/.test(line)) {
      const quoted = [line.slice(2)]
      while (/^>( |$)/.test(lines[i + 1] ?? '')) quoted.push(lines[++i]!.slice(2))
      add(...spelled(quoted.join('\n'), names, say).split('\n').map((l) => (l ? `> ${l}` : '>')))
    } else if (TABLE_ROW.test(line) && TABLE_RULE.test(lines[i + 1] ?? '')) {
      const rows = [line, lines[++i]!]
      while (TABLE_ROW.test(lines[i + 1] ?? '')) rows.push(lines[++i]!)
      // Each cell for itself, and a bar in a name opens no other one.
      const cell = (text: string) => codes(text, names, (code) => say({ ...code, shown: code.shown.replace(/\|/g, '\\|') }))
      add(...rows.map((row) => row.split(/((?<!\\)\|)/).map(cell).join('')))
    } else if (/^(?:#{1,3}|-#) /.test(line) || LIST_ITEM.test(line) || STATUS.test(line)) add(codes(line, names, say))
    else words.push(line)
  }
  add()
  return out.join('\n')
}
/** The same for one run of words, whose codes are where `inline` finds them. */
function codes(text: string, names: Names, say: (code: Code) => string, depth = 0): string {
  if (depth > DEEPEST || !text.includes('<')) return text
  if (text.length > CHUNK) return pieces(text).map((piece) => codes(piece, names, say, depth)).join('')
  let out = '', rest = text
  for (let m = INLINE.exec(rest); m; m = INLINE.exec(rest)) {
    const [all, ticks, , linkText, , , , user, role, channel, ts, style, emoji, , bold, underline, italic, italic2, strike, spoiler, , , command, , page] = m
    const within = ticks ? undefined : linkText ?? bold ?? underline ?? italic ?? italic2 ?? strike ?? spoiler, date = ts ? timestampDate(ts) : null
    out += rest.slice(0, m.index)
    if (within !== undefined) {
      const at = linkText === undefined ? (all.length - within.length) / 2 : 1
      out += all.slice(0, at) + codes(within, names, say, depth + 1) + all.slice(at + within.length)
    } else if (user) out += say({ kind: 'user', all, shown: `@${names.userName(user) ?? 'unknown-user'}` })
    else if (role) out += say({ kind: 'role', all, shown: `@${names.role?.(role)?.name ?? 'unknown-role'}` })
    else if (channel) {
      const name = names.channelName(channel)
      out += say({ kind: 'channel', all, shown: name ? `#${plain(name)}` : friendName(channel) ?? '#unknown' })
    } else if (date) out += say({ kind: 'time', all, shown: formatTimestamp(date, style) })
    else if (emoji) out += say({ kind: 'emoji', all, shown: `:${emoji}:` })
    else if (command) out += say({ kind: 'command', all, shown: `/${command}` })
    else if (page) out += say({ kind: 'page', all, shown: GUILD_NAV[page]! })
    else out += all
    rest = rest.slice(m.index + all.length)
  }
  return out + rest
}

// Kimaki's step lines keep Discord's tree glyphs; the glyph and tool name take a colour
// by what the step does, so a run reads at a glance: shell, files, reading, web, agents.
export function toolKind(tool: string) {
  const t = tool.toLowerCase()
  if (/^(bash|shell|sh|zsh|run|exec)$/.test(t)) return 'shell'
  if (/^(write|edit|apply_patch|patch|multiedit|create|delete|move)$/.test(t)) return 'write'
  if (/^(read|grep|glob|list|ls|find|search|view)$/.test(t)) return 'read'
  if (/^(webfetch|websearch|fetch|web|browse|curl)$/.test(t)) return 'web'
  if (/^(task|subagent|general|explore|agent|send)$/.test(t)) return 'agent'
  return 'other'
}

// A shell step may be a human description or the literal command. Keep the
// latter out of the emphasis parser: underscores and pipes belong to the code.
export function StepTitle({ tool, text, ctx, live = false }: { tool: string; text: string; ctx: MarkdownContext; live?: boolean }) {
  if (toolKind(tool) === 'shell') {
    const body = text.trim()
    const command = /^([*_`])(.+)\1$/.exec(body)?.[2] ?? body
    if (/^(?:\$ |\.{0,2}\/\S|(?:git|npm|npx|pnpm|yarn|bun|node|python3?|cargo|go|make|cd|ls|rg|grep|sh|bash)\s|[\w.-]+\s+--?\w)/.test(command) && !/<#\d+>/.test(command)) {
      return <> <code>{withHidden(command)}</code></>
    }
  }
  return live ? <> <em>{apart(text, inline(text, ctx))}</em></> : <>{apart(text, inline(text, ctx))}</>
}

// A compact preview can keep a footer italic without making any part of it interactive.
export function isRunFooter(text: string) {
  return metaLine([text.startsWith('-# ') ? text.slice(3) : text]) !== null
}

// Kimaki's run footer ("*project ⋅ branch ⋅ 7m 16s ⋅ 19% ⋅ model*"): a quiet meta line.
function metaLine(lines: string[]): (Block & { kind: 'meta' }) | null {
  if (lines.length !== 1) return null
  const m = /^\s*([*_])([^*\n]+)\1(?:\s+(<@!?\d+>))?\s*$/.exec(lines[0]!)
  if (!m) return null
  const items = splitOutsideSpoilers(m[2]!, /\s+[⋅·•]\s+/g)
  if (items.length < 2 || (!items.every((x) => x.length <= 48) && !footerModel(items))) return null
  return { kind: 'meta', items, mention: m[3] }
}

// "**Label** value" lines (two or more, optionally under one plain title line) read as a
// label/value grid instead of a ragged stack. Kimaki writes stats this way.
const KV = /^\*{2,4}([^*\n]{1,40}?)\*{2,4}:?\s+(\S.*)$/
function keyValues(lines: string[]): (Block & { kind: 'kv' }) | null {
  const title = lines.length > 1 && !KV.test(lines[0]!) && lines[0]!.length <= 60 && !/[*`]/.test(lines[0]!) ? lines[0]! : null
  const body = title === null ? lines : lines.slice(1)
  if (body.length < (title === null ? 2 : 1)) return null
  const rows: Array<[string, string]> = []
  for (const line of body) {
    const m = KV.exec(line.trim())
    if (!m) return null
    rows.push([m[1]!.trim(), m[2]!])
  }
  return { kind: 'kv', title, rows }
}
export function keyValueBlock(text: string) {
  const all = blocks(text)
  return all.length === 1 && all[0]!.kind === 'kv' ? all[0] : null
}

// Measure the preview after wrapping. A short line on a wide screen needs no toggle.
const relayChecks = new WeakMap<Element, () => void>()
let relaySizes: ResizeObserver | undefined
// Each shared observer is made out here: made within a row it would hold that row, and its whole chat, for good.
const relayWatch = () => (relaySizes ??= new ResizeObserver(entries => { for (const e of entries) relayChecks.get(e.target)?.() }))
function Relay({ lines, ctx, id }: { lines: string[]; ctx: MarkdownContext; id: string }) {
  const [open, setOpen] = useFold(false)
  const [clipped, setClipped] = useState(false)
  const preview = useRef<HTMLDivElement>(null)
  const first = lines[0]!
  const moreLines = lines.length > 1
  useLayoutEffect(() => {
    const el = preview.current
    if (open || moreLines || !el) return
    const check = () => setClipped(el.scrollHeight > el.clientHeight + 1)
    check()
    relayChecks.set(el, check)
    relayWatch().observe(el)
    void document.fonts.ready.then(() => { if (relayChecks.get(el) === check) check() })
    return () => { relaySizes?.unobserve(el); relayChecks.delete(el) }
  }, [open, moreLines, first])
  return (
    <div className={`relay${open ? ' open' : ''}`} onClick={byWords}>
      {(moreLines || clipped || open) && (
        <button className="relay-toggle" aria-expanded={open} aria-label={open ? 'Show less' : 'Show all'} onClick={(e) => refold(e.currentTarget.nextElementSibling as HTMLElement, () => setOpen(!open))}>
          <Icon name="chevron" size={14} />
        </button>
      )}
      <div className="relay-text">
        {open ? <Markdown text={lines.join('\n')} ctx={ctx} /> : <div ref={preview} className="relay-preview" dir="auto">{inline(first, ctx, `${id}-0`)}</div>}
      </div>
    </div>
  )
}

/** What another agent wrote into this chat: its words as any others, and long ones folded. */
export function AgentWords({ text, ctx }: { text: string; ctx: MarkdownContext }) {
  const [open, setOpen] = useFold(false)
  const [long, setLong] = useState(false)
  const words = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = words.current
    if (open || !el) return
    const check = () => setLong(el.scrollHeight > el.clientHeight + 1)
    check()
    relayChecks.set(el, check)
    relayWatch().observe(el)
    return () => { relaySizes?.unobserve(el); relayChecks.delete(el) }
  }, [open, text])
  return (
    <div className={`agent-words${open ? ' open' : ''}${long ? ' long' : ''}`} onClick={byWords}>
      <div ref={words} className="agent-words-text"><Markdown text={agentWords(text, true)} ctx={ctx} runFooter={false} /></div>
      {(long || open) && (
        <button className="agent-words-fold" aria-expanded={open} onClick={(e) => refold(e.currentTarget.previousElementSibling as HTMLElement, () => setOpen(!open), open ? 'foot' : 0)}>
          <Icon name="chevron" size={14} />{open ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  )
}

function KeyValues({ block, ctx, id }: { block: Block & { kind: 'kv' }; ctx: MarkdownContext; id: string }) {
  return (
    <div className="kv">
      {block.title && <div className="kv-title" dir={directionOf(block.title)}>{inline(block.title, ctx, `${id}-t`)}</div>}
      <dl>
        {block.rows.map(([label, value], j) => (
          <div key={j} className="kv-row">
            <dt dir={directionOf(label)}>{inline(label, ctx, `${id}-${j}l`)}</dt>
            <dd dir={directionOf(value)}>{inline(value, ctx, `${id}-${j}v`)}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

// A table wider than its block scrolls sideways; data-more names the edges with more beyond them,
// which fade out. One observer for every table, as for relays.
// data-fits says that it fits as a table: only one that does not turns to cards in a narrow message.
// Asked again only for another width or other words, as it takes a layout; and while words come, at one
// width, one that turned to cards stays cards: an answer being written never goes back and forth.
// Every write before a read is one more layout of the whole message, so tables that come or change size
// together are asked together: a report of 200 000 characters holds hundreds.
const laneWidths = new WeakMap<Element, number>()
let edgeSizes: ResizeObserver | undefined
const edgeWatch = () => (edgeSizes ??= new ResizeObserver((entries) => askTables(entries.map((e) => e.target as HTMLElement))))
function askTables(tables: HTMLElement[], again = false) {
  const ask: HTMLElement[] = []
  for (const el of tables) {
    const width = el.parentElement!.parentElement!.clientWidth
    if (!again && laneWidths.get(el) === width) continue
    laneWidths.set(el, width)
    ask.push(el)
  }
  for (const el of ask) el.dataset['fits'] = ''
  for (const el of ask.filter((el) => el.scrollWidth > el.clientWidth + 1)) delete el.dataset['fits']
  const edges = tables.map((el) => {
    const max = el.scrollWidth - el.clientWidth
    return max > 1 ? [el.scrollLeft > 1 && 'left', el.scrollLeft < max - 1 && 'right'].filter(Boolean).join(' ') : ''
  })
  tables.forEach((el, k) => {
    if (edges[k]) el.dataset['more'] = edges[k]
    else delete el.dataset['more']
  })
}
// Tables drawn before the fonts were there, asked once more when they are.
let beforeFonts: Set<HTMLElement> | undefined
function askWithFonts(el: HTMLElement) {
  if (document.fonts.status === 'loaded') return
  if (!beforeFonts) {
    beforeFonts = new Set()
    void document.fonts.ready.then(() => {
      const tables = [...beforeFonts!]
      beforeFonts = undefined
      askTables(tables, true)
    })
  }
  beforeFonts.add(el)
}
function useScrollEdges(ref: React.RefObject<HTMLDivElement | null>, table: string) {
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    // The first of those drawn together asks for all: they are in the page by now.
    if (!laneWidths.has(el)) askTables([el, ...[...document.querySelectorAll<HTMLElement>('.md-table-wrap')].filter((t) => t !== el && !laneWidths.has(t))])
    else askTables([el], el.dataset['fits'] !== undefined)
    edgeWatch().observe(el)
    const offCheck = listen(el, 'scroll', () => askTables([el]), { passive: true })
    askWithFonts(el)
    return () => {
      edgeSizes?.unobserve(el)
      beforeFonts?.delete(el)
      offCheck()
    }
  }, [ref, table])
}

// GitHub pipe tables, sized to their contents within the lane. Columns that mostly hold numbers
// sit on the right in even figures, unless the author aligned the column; numbers and short
// values stay on one line and long text wraps at a readable width. Tables that do not fit a narrow
// message (a phone, a narrow pane) turn into a card per row there, small ones as soon as a line of
// theirs would break (stacks, mayBreak).
// Also draws tables that reach us another way (a Kimaki table sent as a Discord container).
// boxed: drawn in Discord's container card, as a table sent as a container always was.
export function MdTable({ block, ctx, id, boxed = false }: { block: { head: string[]; align: Array<'left' | 'right' | 'center' | null>; rows: string[][] }; ctx: MarkdownContext; id: string; boxed?: boolean }) {
  const scroller = useRef<HTMLDivElement>(null)
  useScrollEdges(scroller, [block.head, ...block.rows].join('\n'))
  const kinds = columnKinds(block.head, block.rows)
  // As a card, a row is "header: value" pairs under its label. One still to be filled in has only headers to show.
  const cards = block.rows.some((r) => r.some((cell) => cell.trim())) && stacks(kinds, block.rows.length)
  const labels = block.head.map((h) => cellText(hideSpoilers(h)))
  const align = (j: number) => block.align[j] ?? (kinds[j] === 'num' ? 'right' : undefined)
  const cellClass = (j: number, cell: string) => (kinds[j] === 'num' && cellText(cell).length > PROSE_CELL ? 'num long' : kinds[j] === 'text' ? undefined : kinds[j])
  return (
    <div className={`md-table-card${boxed ? ' boxed' : ''}`}>
      <div ref={scroller} className="kv-table-wrap md-table-wrap" data-cards={cards ? mayBreak(block.rows.length) : undefined} data-pairs={kinds.length === 2 ? '' : undefined}>
        <table className="kv-table md-table">
          <thead>
            <tr>
              {block.head.map((h, j) => (
                <th key={j} scope="col" dir={directionOf(h)} className={[kinds[j] === 'num' && 'num', cellText(h).length <= SHORT_HEADER && 'fit'].filter(Boolean).join(' ') || undefined} style={{ textAlign: align(j) }}>
                  {inline(h, ctx, `${id}-h${j}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((r, ri) => (
              <tr key={ri}>
                {block.head.map((_, j) => {
                  // The first column names the row, when there is more than one.
                  const Cell = j === 0 && block.head.length > 1 ? 'th' : 'td'
                  return (
                    <Cell key={j} scope={Cell === 'th' ? 'row' : undefined} className={cellClass(j, r[j] ?? '')} style={{ textAlign: align(j) }} data-label={Cell === 'td' ? labels[j] : undefined}>
                      <span className="md-cell" dir={directionOf(r[j])}>{inline(r[j] ?? '', ctx, `${id}-${ri}-${j}`)}</span>
                    </Cell>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// Numbered items before item j at its depth, back to its parent.
// Messages of only emoji (up to 30) show them large, as Discord does.
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}\u200d\uFE0F\u20E3]|<a?:\w+:\d+>|\s)+$/u
function isJumbo(text: string) {
  if (!EMOJI_ONLY.test(text) || !/\p{Extended_Pictographic}|<a?:\w+:\d+>/u.test(text)) return false
  const custom = text.match(/<a?:\w+:\d+>/g)?.length ?? 0
  const rest = text.replace(/<a?:\w+:\d+>|\s/g, '')
  const unicode = typeof Intl.Segmenter === 'function' ? [...new Intl.Segmenter().segment(rest)].length : rest.length
  return custom + unicode <= 30
}

// Memoised: a chat redraws on every hub event, and parsing text again is the costly part.
// The context from App only changes when a name it resolves does.
type MarkdownProps = { text: string; ctx: MarkdownContext; /** In its chat: an agent's message has its models as chips, a person's words stay as typed. Elsewhere (left out) a model is its name. */ runFooter?: boolean; limit?: number; /** What stands over it and is drawn apart: a card's title, a field's name. */ under?: string; /** Quotes around it. */ depth?: number; /** A file, not a message (document-text.ts): rules and all six headings are drawn. */ document?: boolean }
export const Markdown = memo(function Markdown(props: MarkdownProps) {
  if (!props.text) return null
  // Not readable as Markdown: its words, as they were typed.
  return (
    <Failsafe of={props.text} instead={() => <div className="markdown"><div className="paragraph" dir={directionOf(props.text)}>{hideSpoilers(displayText(props.text)).slice(0, props.limit)}</div></div>}>
      <LitWords text={props.text}>{(root) => <MarkdownBody {...props} root={root} />}</LitWords>
    </Failsafe>
  )
})
function MarkdownBody({ text, ctx, runFooter, limit, under, depth = 0, document = false, root }: MarkdownProps & { root: React.RefObject<HTMLDivElement | null> }) {
  if (runFooter === undefined && !document) text = modelWords(text)
  const outer = useContext(Values)
  const whole = document && !depth ? documentText(text) : text
  // What stands in a quote, a box or a spoiler was covered with the message around it.
  const covered = useMemo(() => (outer ? { text: whole, values: outer } : coverSecrets(whole, under)), [outer, whole, under])
  text = document ? covered.text : apostrophes(covered.text)
  if (limit !== undefined && text.length > limit) text = cutWords(text, limit)
  if (!ctx.jumbo && isJumbo(text.trim())) ctx = { ...ctx, jumbo: true }
  const drawn = (
    <div ref={root} className={`markdown${ctx.jumbo ? ' jumbo' : ''}`}>
      {blocks(text, document).map((block, index) => {
        const key = `b${index}`
        switch (block.kind) {
          case 'code':
            return <CodeBlock key={key} lang={block.lang} code={block.code} />
          case 'quote':
            return (
              <blockquote key={key} dir={directionOf(block.text)}>
                {depth < DEEPEST ? <Markdown text={block.text} ctx={ctx} runFooter={runFooter} depth={depth + 1} document={document} /> : <div className="paragraph" dir={directionOf(block.text)}>{hideSpoilers(block.text)}</div>}
              </blockquote>
            )
          case 'heading': {
            const Tag = `h${block.level}` as 'h1'
            return <Tag key={key} dir={directionOf(block.text)}>{inline(block.text, ctx, key)}</Tag>
          }
          case 'spoiler':
            return (
              <Spoiler key={key} block>
                <Markdown text={block.text} ctx={ctx} runFooter={runFooter} />
              </Spoiler>
            )
          case 'table':
            return <MdTable key={key} block={block} ctx={ctx} id={key} />
          case 'step':
            return (
              <div key={key} className={`subtext step-line tool-${toolKind(block.tool)}${block.glyph.startsWith('⨯') ? ' failed' : ''}`}>
                <span className="step-glyph">{block.glyph}</span>
                <span className="step-tool">{block.tool}</span>
                <StepTitle tool={block.tool} text={block.rest} ctx={ctx} />
              </div>
            )
          case 'gap':
            return <div key={key} className="md-gap" aria-hidden="true" />
          case 'rule':
            return <hr key={key} className="md-rule" />
          case 'meta': {
            const model = runFooter ? footerModel(block.items) : null, using = runFooter ? usingItem(block.items[0] ?? '') : null
            const say = (item: string, j: number) => apart(item, inline(item, ctx, `${key}-${j}`)), mention = block.mention && <span>{inline(` ${block.mention}`, ctx, `${key}-mention`)}</span>
            if (model) return <RunFooter key={key} items={block.items} model={model} say={say} mention={mention} />
            return (
              <div key={key} className="meta-line">
                {block.items.map((item, j) => (
                  <span key={j}>
                    {j > 0 && <span className="meta-sep"> ⋅ </span>}
                    {using && !j ? <span title={item}>using {modelName(using)}{using.effort && ` ${using.effort}`}</span> : say(item, j)}
                  </span>
                ))}
                {mention}
              </div>
            )
          }
          case 'callout': {
            const hex = block.accent, red = redCard(hex ? parseInt(hex, 16) : null, block.text)
            return (
              <div key={key} className={`container ${red || (hex ? 'accented' : '')}`.trim()} style={hex ? ({ '--bar': `#${hex}` } as React.CSSProperties) : undefined}>
                {red && <Icon name="error" size={16} />}
                <Markdown text={block.text} ctx={ctx} runFooter={runFooter} />
              </div>
            )
          }
          case 'relay':
            return <Relay key={key} lines={block.lines} ctx={ctx} id={key} />
          case 'kv':
            return <KeyValues key={key} block={block} ctx={ctx} id={key} />
          case 'subtext':
            return (
              <div key={key} className="subtext" dir={directionOf(block.text)}>
                {inline(block.text, ctx, key)}
              </div>
            )
          case 'list': {
            const Tag = block.ordered ? 'ol' : 'ul', direction = directionOf(block.items.map((item) => item.text).join('\n'))
            return (
              <Tag key={key} start={block.ordered ? block.start : undefined} dir={direction}>
                {block.items.map((item, j) => (
                  // A bullet nested under a numbered item stays a bullet and does not take a number;
                  // each numbered item shows the number typed, where Discord counts on from the first.
                  <li
                    key={j}
                    style={{ marginInlineStart: item.depth * 16, listStyleType: block.ordered && item.n === null ? 'disc' : undefined }}
                    value={block.ordered && item.n !== null ? item.n : undefined}
                  >
                    {direction ? <bdi>{inline(item.text, ctx, `${key}-${j}`)}</bdi> : inline(item.text, ctx, `${key}-${j}`)}
                  </li>
                ))}
              </Tag>
            )
          }
          case 'status':
            return (
              <div key={key} className="status-rows">
                {block.rows.map((row, j) => (
                  <StatusRow key={j} tone={row.tone} mark={row.mark} text={row.text} ctx={ctx} id={`${key}-${j}`} />
                ))}
              </div>
            )
          case 'text': {
            // Each of its lines goes the way of its first letter (37-agent-markdown.css), and that is not the Q of an agent's question.
            const direction = directionOf(block.text), asks = direction === 'rtl' ? /^\*{0,2}Question:\*{0,2}/.exec(block.text)?.[0] : undefined
            return (
              <div key={key} className="paragraph" dir={direction}>
                {asks && <bdi>{inline(asks, ctx, `${key}-asks`)}</bdi>}
                {inline(block.text.slice(asks?.length ?? 0), ctx, key)}
              </div>
            )
          }
        }
      })}
    </div>
  )
  return <Values.Provider value={covered.values}>{drawn}</Values.Provider>
}
