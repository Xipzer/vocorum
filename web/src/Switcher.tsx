// Discord's Quick Switcher (Ctrl+K) and the keyboard shortcut sheet (Ctrl+/).
// The switcher searches every channel and thread (archived too) across all
// servers. Prefixes narrow it: # text, ! voice, * servers, @ people and bots.
// Enter on an empty query goes back to the previous channel, unless Tab or the arrows picked a row.

import { asksHim, shownState } from './background.ts'
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { copyText } from './clipboard.tsx'
import type { Channel, Guild, SessionSummary } from './api.ts'
import { BotTag } from './BotTag.tsx'
import { Dialog } from './Dialog.tsx'
import { Icon, type IconName } from './icons.tsx'
import { GuildMark } from './ServerRail.tsx'
import { channelIcon } from './perms.ts'
import { STATE_WORDS, stateName } from './state-words.ts'
import { byId, dmName, dmUser, isDm, snowflakeGt, store, THREAD_TYPES, useLasts, useSearchState, useStore } from './store.ts'
import { earlierTitles } from './thread-names.ts'
import { native } from './native.ts'
import { handleOf, plain } from './text.ts'
import { failureLine } from './retrying.ts'
import { useTip } from './tips.tsx'
import { sideBySide } from './direction.ts'
import { asTyped } from '../../src/letters.ts'
import { type Called, fit, narrowed, nearly } from '../../src/finder.ts'

type Item = { id: string; kind: 'channel' | 'thread' | 'server' | 'person'; label: string; of?: Channel; bot?: boolean; handle?: string; sub?: string; side?: string; why?: string; state?: ReturnType<typeof shownState>; needs?: boolean; icon?: IconName; guild?: Guild; unread: boolean; mentions: number; open: () => void; rank: number }

import { navigationViewer } from './navigation-viewer.ts'
import { hasNews } from './notify.ts'
import { atMost, mentionsSaid } from './CountBadge.tsx'
const recentKey = () => `recent-channels:${navigationViewer(store.data.state)}`

export function rememberVisit(id: string) {
  const list = [id, ...recentVisits().filter(x => x !== id)].slice(0, 30)
  localStorage.setItem(recentKey(), JSON.stringify(list))
}

export const recentVisits = (): string[] => JSON.parse(localStorage.getItem(recentKey()) ?? '[]')

// Higher is better: how well the name fits (finder.ts), then near it: the first letters of its words ("vct") or letters
// left out ("vcrum"), close together. Nearly every long title has any word's letters somewhere.
export const FITS = 35
export function score(it: string | Called, typed: string, guess = false) {
  const called = typeof it === 'string' ? { names: [it] } : it, n = fit(typed, called)
  if (n) return n
  const near = guess ? nearly(typed, called) : 0, q = asTyped(typed).trim()
  if (near > 20 || !q) return near
  const t = asTyped(called.names[0] ?? ''), words = t.split(/[\s\-_/·]+/)
  return inOrder(words.map((word) => word[0] ?? '').join(''), q) || inOrder(t, q) ? 20 : near
}
function inOrder(t: string, q: string) {
  for (let from = t.indexOf(q[0]!); from >= 0; from = t.indexOf(q[0]!, from + 1)) {
    for (let i = 0, k = from; k < t.length && k < from + q.length * 2; k++) if (t[k] === q[i] && ++i === q.length) return true
  }
  return false
}

export function QuickSwitcher({ current, onOpen, onGuild, onClose }: { current: string | null; onOpen: (id: string) => void; onGuild: (id: string) => void; onClose: () => void }) {
  const state = useSearchState()
  const refreshingAccess = useStore(d => Boolean(d.pendingAccess))
  const seen = useStore((d) => d.seen)
  const lasts = useLasts()
  const mentions = useStore((d) => d.mentions)
  const sessions = useStore((d) => d.sessions)
  const [query, setQuery] = useState('')
  const tip = useTip('find')
  // A rename can reorder matches. Never transfer an explicit choice to
  // whoever occupies its old index, especially if access was withdrawn.
  const [selected, select] = useState<string | null>(null)
  // An explicit choice (unlike a hover) wins even on an empty box.
  const [moved, setMoved] = useState(false)
  const move = (item: Item) => { select(item.kind + item.id); setMoved(true) }
  const focused = useRef<HTMLButtonElement | null>(null)
  const listId = useId()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => input.current?.focus(), [])

  // Each name as it reads, worked out once while the switcher is open, not at every letter.
  const [read] = useState(() => new Map<string, string>())
  const items = useMemo(() => {
    if (!state) return []
    const guilds = store.guilds()
    const guildName = (id: string | null | undefined) => (guilds.length > 1 ? (guilds.find((g) => g.id === (id ?? state.guild.id))?.name ?? '') : '')
    const once = (key: string, words: () => string) => read.get(key) ?? (read.set(key, words()), read.get(key)!)
    const name = (c: Channel) => once(`now:${c.name ?? ''}`, () => plain(c.name ?? '', () => null, () => null) || 'untitled')
    const prefix = /^[#*@!]/.exec(query)?.[0] ?? ''
    const q = query.slice(prefix.length).trim().toLowerCase()
    const recent = recentVisits()
    const recency = (id: string) => (recent.includes(id) ? 30 - recent.indexOf(id) : 0)
    // A chat's number, or its address.
    const ids = new Set(q.match(/\d{16,20}/g))
    const out: Item[] = []
    let best = 0
    const rows = (guess: boolean) => {
    out.length = 0
    const add = (item: Omit<Item, 'rank'>, base: number, thread?: Channel) => {
      let s = ids.has(item.id) ? 120 : score({ names: [item.label, item.handle], beside: `${item.sub ?? ''} ${item.side ?? ''}` }, q, guess)
      // Keep a current name ahead of an equally good earlier name, even
      // with the visit, activity and archive adjustments. One row per ID.
      if (thread && q && s < 100) {
        for (const title of earlierTitles(thread)) s = Math.max(s, score(once(`then:${title}`, () => plain(title)), q, guess) - 8)
      }
      best = Math.max(best, s)
      if (s > 0) out.push({ ...item, rank: s * 10 + base })
    }
    const conversations = new Set<string>()
    if (prefix === '' || prefix === '#' || prefix === '!') {
      for (const c of [...state.channels, ...state.threads]) {
        // Private channels have recipients instead of a channel name. Use the
        // same label as the list and keep their own unread counts and recency.
        if (isDm(c)) {
          if (prefix) continue
          const person = c.machine ? undefined : dmUser(c, state.me.id)
          if (person) conversations.add(person.id)
          if (c.id === current && !q) continue
          const unread = hasNews(state, c)
          const count = mentions[c.id] ?? 0
          add({ id: c.id, kind: 'channel', label: dmName(c, state.me.id), icon: 'at', handle: person && handleOf(person), sub: 'Direct Message', unread, mentions: count, open: () => onOpen(c.id) }, recency(c.id) + (unread ? 5 : 0) + (count ? 10 : 0))
          continue
        }
        if (c.type === 4 || c.id === current) continue
        const voice = c.type === 2
        if (prefix === '!' && !voice) continue
        if (prefix === '#' && c.type !== 0 && c.type !== 5 && c.type !== 15) continue
        const thread = THREAD_TYPES.has(c.type)
        const parent = thread ? state.channels.find((p) => p.id === c.parent_id) : state.channels.find((p) => p.id === c.parent_id && p.type === 4)
        const archived = Boolean(c.thread_metadata?.archived)
        const unread = hasNews(state, c)
        const session = sessions[c.id], now = shownState(session, undefined, c.id)
        // What needs the owner leads the list, and says why.
        const needs = now === 'waiting' || now === 'failed'
        const reason = now === 'waiting' ? asksHim(session, c.id) : now === 'failed' ? failureLine(session, session?.error) : undefined
        // As Discord: the parent beside the name in small type, the server at the right edge.
        const sub = sideBySide([voice ? 'Voice' : '', parent?.name, archived ? 'archived' : ''])
        const why = needs && reason && !q ? plain(reason, () => null, () => null).replace(/^\**(question|error)\**:\**\s*/i, '').replace(/\s+/g, ' ') : undefined
        // Navigation opens the room preview. Joining stays a separate action there.
        add({ id: c.id, kind: thread ? 'thread' : 'channel', label: q ? name(c) : '', of: c, sub, side: guildName(c.guild_id), why, icon: thread ? 'thread' : channelIcon(c), unread, mentions: mentions[c.id] ?? 0, open: () => onOpen(c.id), state: now, needs }, recency(c.id) + (unread ? 5 : 0) + (mentions[c.id] ? 10 : 0) - (archived ? 15 : 0) + (needs ? (q ? 8 : 1000) : 0), thread ? c : undefined)
      }
    }
    if ((prefix === '' && q) || prefix === '*') {
      for (const g of guilds) add({ id: g.id, kind: 'server', label: g.name, sub: 'Server', guild: g, unread: false, mentions: 0, open: () => onGuild(g.id) }, 0)
    }
    // A plain name can start a DM. Only an explicit @ search offers
    // copy-mention actions. Never substitute a person for a withheld row.
    if (!refreshingAccess && (prefix === '@' || (!prefix && q && state.private_channels))) {
      for (const u of state.users) {
        const mention = u.bot || u.id === state.me.id
        if (!prefix && (mention || conversations.has(u.id))) continue
        add({ id: u.id, kind: 'person', label: u.global_name ?? u.username, bot: u.bot, handle: handleOf(u), icon: 'at', unread: false, mentions: 0, open: () => (mention ? void copyText(`<@${u.id}>`) : void store.openDm({ recipient_id: u.id }).then((c) => onOpen(c.id)).catch(() => {})) }, 0)
      }
    }
    }
    rows(false)
    // Nothing is called that: what he may have meant.
    if (q && best < FITS) rows(true)
    // An empty box ranks nothing by its name: only the rows on show get one.
    return out.sort((a, b) => b.rank - a.rank).slice(0, 50).map((item) => (item.of ? { ...item, label: name(item.of) } : item))
  }, [state, refreshingAccess, seen, lasts, mentions, sessions, query, current, onOpen, onGuild])

  const pick = selected === null ? 0 : items.findIndex(item => item.kind + item.id === selected)
  // A permission check can temporarily remove an explicitly focused option.
  // Recover typing only if focus fell out of the dialog with that row.
  useLayoutEffect(() => {
    if (!focused.current || focused.current.isConnected) return
    focused.current = null
    if (document.activeElement === document.body) input.current?.focus({ preventScroll: true })
  }, [items])
  useEffect(() => {
    list.current?.querySelector<HTMLElement>('.switcher-item.picked')?.scrollIntoView({ block: 'nearest' })
  }, [pick])

  const choose = (item: Item | undefined) => {
    if (!item) {
      // The URL, not the prop: the route state can trail a fresh hash change by a task.
      const here = /^#\/c\/(\d+)/.exec(location.hash)?.[1] ?? current
      const back = !query.trim() && state && recentVisits().find(id => id !== here && (byId(state.channels, id) || byId(state.threads, id)))
      if (back) onOpen(back)
    } else item.open()
    onClose()
  }

  return (
    <Dialog title="Quick switcher" bare className="switcher" layer="switcher-overlay" exit={0} light onClose={onClose}>
      <h2 className="switcher-title">Search for servers, channels or DMs</h2>
      <div className="switcher-field">
        <input
          dir="auto"
          ref={input}
          value={query}
          onChange={(e) => { if (/^[#!*@]./.test(e.target.value)) store.countTip('find', true); setQuery(e.target.value); select(null); setMoved(false) }}
          placeholder="Where would you like to go?"
          aria-label="Where would you like to go?"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={items[pick] ? `${listId}-${pick}` : undefined}
          spellCheck={false}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey)) {
              e.preventDefault()
              if (!items.length) return
              const back = e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)
              const index = back ? (pick <= 0 ? items.length - 1 : pick - 1) : (pick + 1) % items.length
              move(items[index]!)
            } else if (e.key === 'Enter') {
              e.preventDefault()
              if (pick >= 0) choose(query.trim() || moved ? items[pick] : undefined)
            }
          }}
        />
      </div>
      <div className="switcher-list" ref={list} role="listbox" id={listId} aria-label="Destinations">
        {items.map((item, index) => (
          <Fragment key={`${item.kind}${item.id}`}>
          {!query.trim() && (index === 0 || !items[index - 1]!.needs !== !item.needs) && <div className="switcher-head" data-waits={item.needs ? '' : undefined}>{item.needs ? STATE_WORDS.waiting : 'Recent and unread'}</div>}
          <button role="option" id={`${listId}-${index}`} tabIndex={-1} aria-selected={index === pick} className={`switcher-item${index === pick ? ' picked' : ''}${item.unread ? ' unread' : ''}`}
            onMouseDown={e => { if (e.button === 0) e.preventDefault() }}
            onMouseMove={() => select(item.kind + item.id)}
            onFocus={e => { focused.current = e.currentTarget; move(item) }}
            onBlur={e => { if (e.relatedTarget) focused.current = null }}
            onClick={() => choose(item)}>
            {item.guild ? <GuildMark guild={item.guild} className="switcher-guild" /> : item.icon && <Icon name={item.icon} size={16} />}
            <span className="switcher-label" dir="auto">{item.label}</span>
            {item.mentions > 0 && <span className="badge num" aria-label={mentionsSaid(item.mentions)}>{atMost(item.mentions)}</span>}
            {item.bot ? <BotTag /> : (item.handle || item.sub) && <span className="switcher-sub" dir="auto">{item.handle ? `@${item.handle}` : item.sub}</span>}
            {item.why ? <span className="switcher-why" dir="auto">{item.why}</span> : <span className="switcher-gap" />}
            {item.state && item.state !== 'idle' && item.state !== 'done' && <i className={`st ${item.state}`} role="img" aria-label={stateName(item.state, sessions[item.id])} />}
            {item.side && <span className="switcher-side" dir="auto">{item.side}</span>}
          </button>
          </Fragment>
        ))}
        {query.trim() && items.length === 0 && <div className="switcher-empty">Nothing matches.</div>}
      </div>
      <div className={tip ? 'switcher-tip' : 'visually-hidden'}>
        <kbd>#</kbd> text, <kbd>!</kbd> voice, <kbd>*</kbd> servers, <kbd>@</kbd> people. <kbd>Enter</kbd> on empty goes back.
      </div>
    </Dialog>
  )
}

const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'
const SHORTCUTS: Array<[string, string]> = [
  [`${mod} K`, 'Quick switcher'],
  ['Alt ↑ / ↓', 'Previous or next channel or thread'],
  ['Alt Shift ↑ / ↓', 'Previous or next unread'],
  [`${mod} Alt Shift ↑ / ↓`, 'Previous or next channel with mentions'],
  ['Shift PageUp', 'Jump to the first unread message'],
  ['PageUp / PageDown', 'Page through the messages'],
  ['Tab', 'Skip to the conversation or return to the last active draft'],
  ['F6 / Shift F6', 'Move focus to the next or previous part of the page'],
  ['Shift F10', 'Open the menu of what has the focus'],
  ['↑ / ↓ in the sidebar', 'Move focus without opening a conversation. Enter opens it.'],
  [`${mod} Alt ↑ / ↓`, 'Previous or next server'],
  [`${mod} 1-9`, 'Jump by rail position, starting with Direct Messages when available'],
  // On many keyboards (German, French, Spanish) no key alone writes a bracket.
  [mod === 'Ctrl' ? 'Alt ← / →' : `${mod} [ / ]`, 'Back or forward'],
  [`${mod} I`, 'Inbox'],
  [`${mod} Shift E`, 'Mark the top Inbox entry read'],
  [`${mod} P`, 'Pinned Messages'],
  [`${mod} U`, 'Member List'],
  [`${mod} Shift U`, 'Upload a File'],
  [`${mod} Shift M`, 'Mute or unmute'],
  [`${mod} Shift D`, 'Deafen or undeafen'],
  [`${mod} E`, 'Emoji'],
  ['↑ / ↓ in the message list', 'Pick a message, then R reply, E edit, P pin, + react, Delete delete'],
  ['Q in the message list', 'Quote the focused message'],
  [`${mod} C in the message list`, 'Copy the focused message or selected text'],
  ['Alt Enter in the message list', 'Mark unread from the focused message'],
  ['Shift Click in the emoji picker', 'Pick several emoji or reactions'],
  [`${mod} D in the server list`, 'Move the focused server, then ↑ or ↓ and Space'],
  ...(native ? [[`${mod} + / −`, 'Zoom in or out'] as [string, string]] : []),
  ['Esc', 'Mark the open channel read'],
  ['Shift Esc', 'Mark the server read'],
  ['↑ in an empty message box', 'Edit your last message'],
  [`${mod} F`, 'Search this channel'],
  [`${mod} Shift F`, 'Search everywhere'],
  [`${mod} ,`, 'Settings'],
  [`${mod} /`, 'Keyboard shortcuts'],
  ['Shift Enter', 'New line'],
  ['Alt Enter in an agent thread', 'Queue until its run ends'],
  ['Alt Shift Enter in an agent thread', 'Add to its run'],
  [`${mod} Shift Enter in an agent thread`, 'Ask in a fork'],
  [`${mod} B / Alt B`, 'Fold the channel list or the server list'],
  [`${mod} Shift ↑ / ↓ in the pinned chats`, 'Move the pin'],
  [`${mod} B / I / U`, 'Bold, italic, underline in the message box'],
]

// One cap per key, as Discord draws them. A slash between keys separates alternatives
// ("Alt ↑ / ↓"); words from " in " onward are a plain note.
function Keys({ keys }: { keys: string }) {
  const at = keys.indexOf(' in ')
  const caps = (at < 0 ? keys : keys.slice(0, at)).split(' ')
  return (
    <span className="keys">
      {caps.map((k, i) => (k === '/' && i > 0 && i < caps.length - 1 ? <span key={i}>/</span> : <kbd key={i}>{k}</kbd>))}
      {at >= 0 && <span>{keys.slice(at + 1)}</span>}
    </span>
  )
}

export function ShortcutRows({ query = '' }: { query?: string }) {
  const matches = narrowed(SHORTCUTS, query, ([keys, what]) => ({ names: [what, keys], also: `${keys} ${what}` }))
  if (!matches.length) return <p className="settings-note" role="status">No matching shortcuts</p>
  return (
    <div className="shortcut-list" role="list">
      {matches.map(([keys, what]) => (
        <div key={keys} className="shortcut-row" role="listitem">
          <span>{what}</span>
          <Keys keys={keys} />
        </div>
      ))}
    </div>
  )
}

export function ShortcutSheet({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Keyboard shortcuts" className="shortcuts" grab={false} light onClose={onClose}>
      <ShortcutRows />
    </Dialog>
  )
}
