// Side panels beside the thread (docked on desktop, full screen on phones):
// message search and a channel's pins. Plus the mentions inbox view.

import { isMac } from './columns.ts'
import { extensions } from './extensions.tsx'
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { below, Sheet, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { openSiteInWorkspace } from './board-route.ts'
import { useLaunchedSites, type LaunchedSite } from './workspace-items.ts'
import { profileSheet, type ProfileOf } from './Profile.tsx'
import { liveCustom, ownStatus, STATUS_TEXT } from './Status.tsx'
import { startAuthentication } from '@simplewebauthn/browser'
import { api, call, type Bookmark, type Channel, type HubRequest, type Reminder, type FoundChannel, type LinkKind, type Mention, type Message, type SearchResult, type Service, type ServiceEvent, type SessionLink, type SessionSummary } from './api.ts'
import { Avatar, machineIcon } from './Avatar.tsx'
import { Icon, type IconName } from './icons.tsx'
import { useLayer } from './layers.ts'
import { Dialog } from './Dialog.tsx'
import { fitX } from './place.ts'
import { E } from './emoji.tsx'
import { Markdown, type MarkdownContext } from './markdown.tsx'
import { Attachments, Embeds } from './Media.tsx'
import { authorName, DM_GUILD, dmName, isDm, machineOf, snowflakeGt, store, useLast, useLasts, useLinkedSessions, useMachineName, usePresences, useStore, useTyping } from './store.ts'
import { LIFECYCLE_NOTE, LIFECYCLE_TEXT } from './thread-names.ts'
import { cronLabel, isDue, remindTime, remindSheet } from './remind.ts'
import { nameColor, peopleIn, rolesOf } from './scope.ts'
import { can, P } from './perms.ts'
import { clock, displayName, plain, sessionLine, summary } from './text.ts'
import { approveInApp, native } from './native.ts'
import { approvalError } from './login.ts'
import { CodeCard } from './SettingsPeople.tsx'
import { STYLE } from './Overview.tsx'
import { elapsedRun } from './run-clock.ts'
import { ALL_MARKS, choices as MARKS, markBit, ThreadFilter, useThreadFilter } from './ThreadFilter.tsx'
import { isPhone, useMediaQuery } from './viewport.ts'
import { cadence } from './schedule-words.ts'
import { clearPlan, DENSITIES, firstLine, isError, isOld, mentionsOf, needsYou, OLD_DAYS, showing, splitNeeds, type Density, type Fold, type Group } from './mention-fold.ts'
import { queuedOf, sleepOf } from './busy-contract.ts'
import { failureLine, waitsToRetry } from './retrying.ts'
import { effective } from './notify.ts'

export type Jump = (channelId: string, messageId: string) => void

function when(iso: string) {
  const date = new Date(iso)
  const today = new Date().toDateString() === date.toDateString()
  return today ? clock(iso) : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })
}

// "#project › session" for a result's channel.
function useWhere() {
  const state = useStore((d) => d.state)
  return (channel: FoundChannel) => {
    const parent = channel.parent_id ? state?.channels.find((c) => c.id === channel.parent_id) : undefined
    const name = plain(channel.name ?? '')
    return parent && parent.type !== 4 ? `#${parent.name} › ${name}` : `#${name}`
  }
}

// Server snippets mark hits with **…**; shown as highlights, everything else as text.
// Mentions arrive as ids (<@id>, <#id>) and read as the names the chat shows.
function Snippet({ text, userName, channelName }: { text: string; userName: (id: string) => string | null; channelName: (id: string) => string | null }) {
  // Markdown syntax around the hits is noise in a one-line result.
  const parts = text
    .replace(/<@!?(\d+)>/g, (_, id: string) => `@${userName(id) ?? 'someone'}`)
    .replace(/<#(\d+)>/g, (_, id: string) => `#${channelName(id) ?? 'channel'}`)
    .replace(/```\w*|`/g, '')
    .replace(/^#{1,6}\s+|^>\s?|^-#\s+/gm, '')
    .split(/\*\*(.+?)\*\*/g)
    .map((part, i) => (i % 2 ? part : part.replace(/[*_~]{1,3}/g, '')))
  return (
    <span className="snippet">
      {parts.map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))}
    </span>
  )
}

// An empty panel: one icon, a short title, one line. No paragraphs.
export function Empty({ icon, title, children }: { icon: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon name={icon} size={20} />
      </span>
      <b>{title}</b>
      {children && <span>{children}</span>}
    </div>
  )
}

const useDesk = () => useMediaQuery('(min-width: 768px)')

// Discord's popout on desktop: it hangs from its trigger, right edge on the trigger's right edge,
// under the header; a trigger low on the screen (the inbox bell) opens it upward from the user
// panel's left edge. Height follows the content; a click outside closes it.
function usePopout(anchor: string | undefined, box: React.RefObject<HTMLElement | null>, onClose: () => void) {
  const desk = useDesk()
  const [at, setAt] = useState<CSSProperties | null>(null)
  const close = useRef(onClose)
  close.current = onClose
  const on = Boolean(anchor && desk)
  useLayoutEffect(() => {
    if (!anchor || !on) return setAt(null)
    const place = () => {
      const trigger = [...document.querySelectorAll<HTMLElement>(anchor)].find((el) => !el.closest('.side-panel') && el.getBoundingClientRect().width > 0)
      const width = box.current?.offsetWidth ?? 0
      const fit = (left: number) => Math.round(fitX(left, width))
      const r = trigger?.getBoundingClientRect()
      if (trigger && r && r.top > innerHeight / 2) {
        const foot = (trigger.closest('.user-panel') ?? trigger).getBoundingClientRect()
        return setAt({ left: fit(foot.left), top: 'auto', bottom: Math.round(innerHeight - foot.top + 8), '--pop-room': `${Math.round(foot.top - 16)}px` } as CSSProperties)
      }
      const head = (trigger?.closest('.chat-header') ?? document.querySelector('.app > .chat > .chat-header'))?.getBoundingClientRect()
      const top = Math.round(head?.bottom ?? 48)
      setAt({ left: fit((r ? r.right : innerWidth - 8) - width), top, bottom: 'auto', '--pop-room': `${innerHeight - top - 16}px` } as CSSProperties)
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [anchor, on, box])
  useEffect(() => {
    if (!anchor || !on) return
    const down = (e: PointerEvent) => {
      const target = e.target as Element
      if (box.current?.contains(target) || target.closest?.(`${anchor}, .sheet-layer, .overlay, .lightbox`)) return
      close.current()
    }
    document.addEventListener('pointerdown', down)
    return () => document.removeEventListener('pointerdown', down)
  }, [anchor, on, box])
  return on ? (at ?? { visibility: 'hidden' }) : null
}

// Side panel shell: icon and title like Discord's popouts, a count only when there's something.
// With an anchor (a CSS selector for its trigger) it floats as a popout on desktop.
// Phones: a panel with Back pushes in from the right over the chat (or the list), which drifts
// 30% and dims beneath it, as a chat does over the list; one with a close X (a modal) rises from the bottom.
// Back plays it the other way. None of it with reduced motion.
function panelMotion(el: HTMLElement, modal: boolean, out: boolean): Promise<void> | null {
  const style = getComputedStyle(document.documentElement)
  const token = style.getPropertyValue('--nav').trim()
  const ms = (parseFloat(token) || 0) * (token.endsWith('ms') ? 1 : 1000)
  if (!(ms > 0)) return null
  const timing = { duration: ms, easing: style.getPropertyValue('--nav-ease').trim() || 'ease-out', fill: 'both' as const }
  // Only transform and filter are animated, so the whole slide runs on the compositor. The edge
  // shadow does not change during it: it is worn for the slide, not animated (an animated
  // property the compositor cannot run takes the slide back to the main thread in Chromium).
  const away = { transform: modal ? 'translateY(100%)' : 'translateX(100%)' }
  const here = { transform: 'none' }
  if (!modal) el.style.boxShadow = '-12px 0 32px rgb(0 0 0 / 0.6)'
  const anims = [el.animate(out ? [here, away] : [away, here], timing)]
  // Beneath it: the list when the panel was opened from there (Scheduled on the rail), else the chat.
  const chat = document.querySelector<HTMLElement>('.sidebar.open') ?? document.querySelector<HTMLElement>('.app > .chat')
  if (chat && !modal) {
    // brightness(1), not none: WebKit only runs a filter animation on the compositor when both
    // ends list the same functions.
    const front = { transform: 'none', filter: 'brightness(1)' }
    const back = { transform: 'translateX(-30%)', filter: 'brightness(0.55)' }
    anims.push(chat.animate(out ? [back, front] : [front, back], timing))
  }
  return Promise.all(anims.map((a) => a.finished)).then(
    () => {
      anims.forEach((a) => a.cancel())
      // In place it has no edge to cast from; on its way out it keeps the shadow until it is gone.
      if (!modal && !out) el.style.boxShadow = ''
    },
    () => {},
  )
}

// How a swipe (App.tsx) shuts a panel it has already moved off screen: straight away, no motion.
export const panelShut = new WeakMap<Element, () => void>()

function Panel({ title, icon, count, children, onClose, extra, kind, action, anchor }: { title: ReactNode; icon?: IconName; count?: number; children: ReactNode; onClose: () => void; extra?: ReactNode; /** Names the panel for its own type sizes (`pins-panel`). */ kind?: 'threads' | 'pins' | 'inbox' | 'members' | 'search'; /** On a phone: a close X at the left and this button at the right, around a centred title. */ action?: { label: string; icon: IconName; run: () => void }; anchor?: string }) {
  const box = useRef<HTMLElement>(null)
  const popout = usePopout(anchor, box, onClose)
  const moving = (out: boolean) => (box.current && !popout && isPhone() && !('pull' in document.documentElement.dataset) ? panelMotion(box.current, Boolean(action), out) : null)
  const leaving = useRef(false)
  const close = () => {
    if (leaving.current) return
    const gone = moving(true)
    if (!gone) return onClose()
    leaving.current = true
    void gone.then(onClose)
  }
  useLayoutEffect(() => void moving(false), [])
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    panelShut.set(el, onClose)
    return () => void panelShut.delete(el)
  }, [onClose])
  // Under every menu and dialog on the layer stack: Escape reaches a panel last.
  useLayer(true, close, { late: true })
  // A modal on a phone (Threads) follows its header down, as an iOS sheet does: past a quarter
  // of the height or on a fling it goes, short of that it springs back.
  const drag = useRef<{ y: number; t: number; dy: number; v: number } | null>(null)
  const pullDown = action && !popout ? {
    onTouchStart: (e: React.TouchEvent) => {
      if (e.touches.length !== 1 || !isPhone() || leaving.current || (e.target as Element).closest('button')) return
      drag.current = { y: e.touches[0]!.clientY, t: Date.now(), dy: 0, v: 0 }
    },
    onTouchMove: (e: React.TouchEvent) => {
      const d = drag.current
      const el = box.current
      if (!d || !el) return
      const dy = Math.max(0, e.touches[0]!.clientY - d.y)
      const now = Date.now()
      if (now > d.t) Object.assign(d, { v: (dy - d.dy) / (now - d.t), t: now })
      d.dy = dy
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
      // Its own layer while the finger moves it, so it is slid and not drawn again at each move.
      el.style.willChange = 'transform'
      el.style.transition = 'none'
      el.style.transform = `translateY(${dy}px)`
    },
    onTouchEnd: () => {
      const d = drag.current
      const el = box.current
      drag.current = null
      if (!d || !el || !d.dy) return
      const done = d.dy > el.offsetHeight / 4 || (Date.now() - d.t < 100 && d.v > 0.5)
      const style = getComputedStyle(document.documentElement)
      const token = style.getPropertyValue('--nav').trim()
      const ms = (parseFloat(token) || 0) * (token.endsWith('ms') ? 1 : 1000) * (done ? Math.max(0.5, 1 - d.dy / el.offsetHeight) : 0.5)
      if (!(ms > 0)) return void (done && onClose())
      leaving.current = done
      const move = el.animate([{ transform: `translateY(${d.dy}px)` }, { transform: done ? 'translateY(100%)' : 'none' }], { duration: ms, easing: style.getPropertyValue('--nav-ease').trim() || 'ease-out', fill: 'forwards' })
      void move.finished.then(() => {
        if (done) return onClose()
        el.style.transition = el.style.transform = el.style.willChange = ''
        move.cancel()
      }, () => {})
    },
  } : {}
  return (
    <aside ref={box} className={`side-panel${kind ? ` ${kind}-panel` : ''}${action ? ' with-action' : ''}${popout ? ' popout' : ''}`} style={popout ?? undefined} role="complementary">
      <header className="panel-head" {...pullDown}>
        <button className="icon-button panel-back" onClick={close} aria-label="Close panel">
          <Icon name={action ? 'close' : 'back'} size={22} />
        </button>
        {icon && <Icon name={icon} size={20} className="panel-icon" />}
        <div className="panel-title">
          {title}
          {count ? <span className="panel-count num">{count}</span> : null}
        </div>
        {extra}
        <button className="icon-button panel-close" onClick={close} aria-label="Close">
          <Icon name="close" size={18} />
        </button>
        {action && (
          <button className="icon-button panel-action" onClick={action.run} aria-label={action.label} title={action.label}>
            <Icon name={action.icon} size={22} />
          </button>
        )}
      </header>
      {children}
    </aside>
  )
}

const TOKENS = ['from:', 'in:', 'has:', 'mentions:me', 'before:', 'after:']

// A lone picture in the pins popout: whole, within the popout's 420px and a phone's width.
const PIN_PICTURE = { maxW: 340, maxH: 300 }

export function SearchPanel({ onClose, onJump, initial = '' }: { onClose: () => void; onJump: Jump; initial?: string }) {
  const [q, setQ] = useState(initial)
  const [order, setOrder] = useState<'newest' | 'oldest'>('newest')
  const [results, setResults] = useState<SearchResult[]>([])
  const [total, setTotal] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const where = useWhere()
  const seq = useRef(0)
  const hubState = useStore((d) => d.state)
  // Mentions in a result read as they do in the chat: the person's or channel's name.
  const userName = (raw: string) => {
    const user = hubState?.users.find((u) => u.id === (hubState.user_aliases?.[raw] ?? raw))
    return user ? (user.global_name ?? user.username) : null
  }
  const channelName = (id: string) => (hubState?.channels.find((c) => c.id === id) ?? hubState?.threads.find((c) => c.id === id))?.name ?? null
  // A bot's result carries the name the chat shows for it: its machine's.
  const author = (r: SearchResult) => authorName(hubState?.machine_bots, r.message.author, machineOf(hubState, store.channel(r.channel.id) ?? ({ ...r.channel, name: r.channel.name ?? undefined } as Channel)))

  useEffect(() => input.current?.focus(), [])
  useEffect(() => {
    const query = q.trim()
    if (!query) {
      setResults([])
      setTotal(null)
      return
    }
    const id = ++seq.current
    const timer = window.setTimeout(async () => {
      setBusy(true)
      try {
        const page = await api.search(query, 0, order)
        if (id !== seq.current) return
        setResults(page.results)
        setTotal(page.total)
        setError(null)
      } catch (e) {
        if (id === seq.current) setError(e instanceof Error ? e.message : String(e))
      } finally {
        if (id === seq.current) setBusy(false)
      }
    }, 250)
    return () => window.clearTimeout(timer)
  }, [q, order])

  const more = async () => {
    setBusy(true)
    const page = await api.search(q.trim(), results.length, order).catch(() => null)
    setBusy(false)
    if (page) setResults([...results, ...page.results])
  }

  return (
    <Panel title="Search" icon="search" kind="search" onClose={onClose}>
      <div className="panel-search">
        <label className="search">
          <Icon name="search" size={18} />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search messages" aria-label="Search messages" enterKeyHint="search" />
          {q && (
            <button className="icon-button" style={{ width: 24, height: 24 }} onClick={() => setQ('')} aria-label="Clear search">
              <Icon name="close" size={16} />
            </button>
          )}
        </label>
        {!q.trim() ? (
          <div className="tokens">
            {TOKENS.map((t) => (
              <button
                key={t}
                className="token"
                onClick={() => {
                  setQ((v) => `${v ? `${v.trimEnd()} ` : ''}${t}`)
                  input.current?.focus()
                }}
              >
                {t}
              </button>
            ))}
          </div>
        ) : (
          <div className="panel-meta">
            <span className="num">{busy && total === null ? 'Searching…' : `${total ?? 0} ${total === 1 ? 'result' : 'results'}`}</span>
            <span className="panel-tabs">
              {(['newest', 'oldest'] as const).map((o) => (
                <button key={o} className={`tab${order === o ? ' on' : ''}`} onClick={() => setOrder(o)}>
                  {o === 'newest' ? 'Newest' : 'Oldest'}
                </button>
              ))}
            </span>
          </div>
        )}
      </div>
      <div className="panel-body">
        {error && <div className="error panel-pad">{error}</div>}
        {results.map((r) => (
          <button key={r.message.id} className="result" onClick={() => onJump(r.channel.id, r.message.id)}>
            <span className="result-where">{where(r.channel)}</span>
            <span className="result-head">
              <Avatar id={r.message.author.id} name={author(r)} size="inline" />
              <b>{author(r)}</b>
              <span className="num">{when(r.message.timestamp)}</span>
            </span>
            <Snippet text={r.snippet ?? plain(r.message.content, userName, channelName).slice(0, 200)} userName={userName} channelName={channelName} />
          </button>
        ))}
        {total !== null && results.length < total && (
          <button className="button more" disabled={busy} onClick={() => void more()}>
            Load more
          </button>
        )}
        {total === 0 && !busy && <Empty icon="search" title="No results">Try fewer words or another filter.</Empty>}
      </div>
    </Panel>
  )
}

export function PinsPanel({ channelId, ctx, onClose, onJump }: { channelId: string; ctx: MarkdownContext; onClose: () => void; onJump: Jump }) {
  const [pins, setPins] = useState<Message[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const list = useStore((d) => d.messages[channelId]?.list)
  const pinnedKey = (list ?? []).filter((m) => m.pinned).map((m) => m.id).join(',')
  const desk = useDesk()
  useEffect(() => {
    api.pins(channelId).then((r) => setPins(r.messages), (e: Error) => setError(e.message))
  }, [channelId, pinnedKey])
  return (
    <Panel title="Pinned messages" icon="pin" kind="pins" count={pins?.length} onClose={onClose} anchor=".chat-header [aria-label='Pinned messages']">
      <div className="panel-body">
        {error && <div className="error panel-pad">{error}</div>}
        {pins?.length === 0 && <Empty icon="pin" title="No pinned messages">Pin a message to keep it here.</Empty>}
        {pins?.map((m) => (
          <div key={m.id} className="pin">
            <div className="result-head">
              <Avatar id={m.author.id} name={m.author.global_name ?? m.author.username} size="inline" />
              <b>{m.author.global_name ?? m.author.username}</b>
              <span className="num">{when(m.timestamp)}</span>
              <span className="pin-actions">
                <button className="icon-button" onClick={() => onJump(channelId, m.id)} aria-label="Jump to message" title="Jump">
                  <Icon name="chevron" size={16} />
                </button>
                {(can(P.PIN_MESSAGES, channelId) || can(P.MANAGE_MESSAGES, channelId)) && <button
                  className="icon-button"
                  onClick={() => void api.pin(channelId, m.id, false).then(() => setPins((p) => p?.filter((x) => x.id !== m.id) ?? null))}
                  aria-label="Unpin"
                  title="Unpin"
                >
                  <Icon name="close" size={16} />
                </button>}
              </span>
            </div>
            {/* As Discord's: the words, then what the message carries, shown and not named. */}
            <div className="pin-body">
              {m.content && <div className="pin-text"><Markdown text={m.content.length > 600 ? `${m.content.slice(0, 600)}…` : m.content} ctx={ctx} /></div>}
              {Boolean(m.attachments?.length || m.embeds?.length) && (
                <div className="pin-media">
                  <Attachments attachments={m.attachments ?? []} flags={m.flags} ctx={ctx} single={PIN_PICTURE} />
                  <Embeds embeds={m.embeds ?? []} ctx={ctx} />
                </div>
              )}
              {!m.content && !m.attachments?.length && !m.embeds?.length && <span className="muted">{summary(m)}</span>}
            </div>
          </div>
        ))}
      </div>
      {desk && pins?.length === 0 && (
        <p className="pins-protip">
          <b>Protip:</b> Users with the Pin Messages permission can pin a message from its context menu.
        </p>
      )}
    </Panel>
  )
}

// One mention or needs-you item as a row; shared by a server's Mentions page and the inbox.
// A hub that keeps what he dismissed (mentions leave his list and counts for good, on every device).
const DISMISS_FEATURE = 'mentions-dismiss'
// Dismiss all asks before it takes more than this many.
const DISMISS_ASKS = 20

function useMentions(guildId?: string, channelId?: string) {
  const [mentions, setMentions] = useState<Mention[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const seen = useStore((d) => d.seen)
  const canDismiss = useStore((d) => d.state?.features?.includes(DISMISS_FEATURE) === true)
  const [again, setAgain] = useState(0)
  useEffect(() => {
    let live = true
    if (!again) setMentions(null)
    setError(null)
    api.inbox(channelId ? { channelId } : guildId ? { guildId } : undefined).then(r => { if (live) setMentions(r.mentions) }, (e: Error) => { if (live) setError(e.message) })
    return () => { live = false }
  }, [guildId, channelId, again])
  // Dismissed on another of his devices: gone here too. Taken back there: read again.
  useEffect(() => {
    const off = store.onEvent((type, data) => {
      if (type === 'MENTIONS_RESTORED') return setAgain((n) => n + 1)
      if (type !== 'MENTIONS_DISMISSED') return
      const gone = new Set((data as { message_ids?: string[] }).message_ids ?? [])
      setMentions((list) => list && list.filter((m) => !gone.has(m.message.id)))
    })
    return () => void off()
  }, [])
  const unread = (m: Mention) => !m.read && !(seen[m.channel.id] && (seen[m.channel.id]!.length > m.message.id.length || (seen[m.channel.id]!.length === m.message.id.length && seen[m.channel.id]! >= m.message.id)))
  const list = channelId ? mentions?.filter(m => m.channel.id === channelId) : guildId ? mentions?.filter((m) => store.guildOf(m.channel.id) === guildId) : mentions
  // Unread ones stop counting on their chats at once; the hub's own counts follow.
  const count = (gone: Mention[], by: 1 | -1) => {
    const per = new Map<string, number>()
    for (const m of gone) if (unread(m)) per.set(m.channel.id, (per.get(m.channel.id) ?? 0) + by)
    for (const [id, n] of per) store.shiftMentions(id, n)
  }
  /** They leave the page at once and the hub is told; refused, they come back with why. */
  const dismiss = (gone: Mention[]) => {
    if (!gone.length) return
    const ids = new Set(gone.map((m) => m.message.id))
    setMentions((all) => all && all.filter((m) => !ids.has(m.message.id)))
    count(gone, -1)
    api.dismissMentions([...ids]).catch((e: Error) => {
      setError(e.message)
      count(gone, 1)
      setAgain((n) => n + 1)
    })
  }
  /** Undo: back where they were, by their time. */
  const restore = (back: Mention[]) => {
    if (!back.length) return
    setMentions((all) => all && [...all, ...back.filter((m) => !all.some((x) => x.message.id === m.message.id))].sort((a, b) => (snowflakeGt(a.message.id, b.message.id) ? -1 : 1)))
    count(back, 1)
    api.dismissMentions(back.map((m) => m.message.id), true).catch((e: Error) => {
      setError(e.message)
      setAgain((n) => n + 1)
    })
  }
  return { list, error, unread, canDismiss, dismiss, restore }
}

function MentionRow({ m, unread, onJump, showServer }: { m: Mention; unread: boolean; onJump: Jump; showServer?: boolean }) {
  const where = useWhere()
  const users = useStore((d) => d.state?.users)
  const guilds = store.guilds()
  const name = (id: string) => {
    const u = users?.find((x) => x.id === id)
    return u ? (u.global_name ?? u.username) : null
  }
  const server = showServer && !isDm(m.channel) ? guilds.find((g) => g.id === store.guildOf(m.channel.id))?.name : null
  return (
    <button className={`ov-item mention-row${unread ? ' unread' : ''}`} onClick={() => onJump(m.channel.id, m.message.id)}>
      <span className="ov-main">
        <i className={`st ${unread ? 'waiting' : 'idle'}`} />
        <span className="ov-title">
          {m.message.author.global_name ?? m.message.author.username}
          <span className="ov-age title-age num">{when(m.message.timestamp)}</span>
          <span className="ov-where">{[server, where(m.channel)].filter(Boolean).join(' · ')}</span>
        </span>
      </span>
      <span className="ov-line">{summary(m.message, name)}</span>
    </button>
  )
}

export function ChatMentions({ channelId, onClose, onJump }: { channelId: string; onClose: () => void; onJump: Jump }) {
  const { list, error, unread } = useMentions(undefined, channelId)
  return <Panel title="Mentions here" icon="at" count={list?.length} onClose={onClose}>
    <div className="panel-body">{error ? <p className="error panel-pad">{error}</p> : !list ? <p className="ws-meta panel-pad" role="status">Loading mentions…</p> : !list.length ? <Empty icon="at" title="No mentions in this chat"/> : list.map(m => <MentionRow key={m.message.id} m={m} unread={unread(m)} onJump={onJump}/>)}</div>
  </Panel>
}

// A mention opened on the Mentions page: its lines as plain text, the way they were written.
const fullText = (m: Message, name: (id: string) => string | null) => m.content.split('\n').map((l) => plain(l, name)).filter(Boolean).join('\n') || summary(m, name)

// One mention on the Mentions page, on one line: who, what it says first, when. Repeats of it
// are counted on the line. Opened, it shows the whole text, and the repeats with their times.
function MentionLine({ fold, unread, asking, onJump, onDismiss }: { fold: Fold; unread: (m: Mention) => boolean; asking?: boolean; onJump: Jump; onDismiss?: (gone: Mention[]) => void }) {
  const [open, setOpen] = useState(false)
  const users = useStore((d) => d.state?.users)
  const name = (id: string) => {
    const u = users?.find((x) => x.id === id)
    return u ? (u.global_name ?? u.username) : null
  }
  const m = fold.latest
  const fresh = [m, ...fold.rest].some(unread)
  const failed = isError(m)
  // Older than 2 days and asking nothing: out of date, so quieter than one he has read.
  const old = isOld(m)
  const jump = (x: Mention) => onJump(x.channel.id, x.message.id)
  return (
    <div className={`cm-row${fresh ? ' unread' : ''}${open ? ' open' : ''}${failed ? ' failed' : ''}${old ? ' old' : ''}${onDismiss ? ' can-dismiss' : ''}`}>
      <button className="cm-main" aria-expanded={open} onClick={() => setOpen(!open)}>
        <i className={`cm-dot${fresh ? ' on' : ''}`} aria-label={failed ? 'Failed' : fresh ? 'Unread' : undefined} />
        <b className="cm-author">{m.message.author.global_name ?? m.message.author.username}</b>
        <span className="cm-text">{firstLine(m.message.content, name) || summary(m.message, name)}</span>
      </button>
      {/* The right column: how many times and when; on hover (always on touch) the actions in its place. */}
      <span className="cm-meta">
        {fold.rest.length > 0 && <span className="cm-count num" title={`${fold.rest.length + 1} times, the latest ${when(m.message.timestamp)}`}>{fold.rest.length + 1}×</span>}
        <time className="cm-time num" dateTime={m.message.timestamp}>{when(m.message.timestamp)}</time>
      </span>
      <span className="cm-actions">
        {fresh && (
          <button className="icon-button cm-act" onClick={() => store.markSeen(m.channel.id, m.message.id)} aria-label="Mark read" title="Mark read">
            <Icon name="check" size={18} />
          </button>
        )}
        <button className="button cm-jump" onClick={() => jump(m)}>
          Jump
        </button>
        {onDismiss && (
          <button className="icon-button cm-act cm-dismiss" onClick={() => onDismiss(mentionsOf([fold]))} aria-label="Dismiss" title={fold.rest.length ? `Dismiss all ${fold.rest.length + 1}: they leave Mentions for good` : 'Dismiss: it leaves Mentions for good'}>
            <Icon name="close" size={16} />
          </button>
        )}
      </span>
      {open && (
        <div className="cm-full">
          <p className="cm-body">{fullText(m.message, name)}</p>
          {fold.rest.length > 0 && (
            <ul className="cm-repeats" aria-label="Earlier">
              {fold.rest.map((x) => (
                <li key={x.message.id}>
                  <button className="cm-repeat" onClick={() => jump(x)}>
                    <time className="num" dateTime={x.message.timestamp}>{when(x.message.timestamp)} {clock(x.message.timestamp)}</time>
                    <span>{firstLine(x.message.content, name)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

// One chat's mentions: where they are (the server when every server shows), then a line each.
// Mark read reads the chat up to its newest mention here.
function MentionGroup({ group, unread, showServer, asking, onJump, onDismiss }: { group: Group; unread: (m: Mention) => boolean; showServer: boolean; asking?: boolean; onJump: Jump; onDismiss?: (gone: Mention[]) => void }) {
  const where = useWhere()
  const channel = group.newest.channel
  const server = showServer ? (isDm(channel) ? 'Direct messages' : store.guilds().find((g) => g.id === store.guildOf(channel.id))?.name) : null
  const fresh = group.folds.some((f) => [f.latest, ...f.rest].some(unread))
  return (
    <section className="cm-group" aria-label={where(channel)}>
      <header className={`cm-group-head${onDismiss ? ' can-dismiss' : ''}`}>
        <span className="cm-where">
          <span className="cm-place">{isDm(channel) ? `@${dmName(store.channel(channel.id) ?? (channel as Channel), store.data.state?.me.id ?? '')}` : where(channel)}</span>
          {server && <span className="cm-server">{server}</span>}
        </span>
        {fresh && (
          <button className="icon-button cm-read" onClick={() => store.markSeen(channel.id, group.newest.message.id)} aria-label="Mark read" title="Mark all here read">
            <Icon name="check" size={18} />
          </button>
        )}
        {onDismiss && (
          <button className="icon-button cm-act cm-dismiss cm-dismiss-group" onClick={() => onDismiss(mentionsOf(group.folds))} aria-label="Dismiss all here" title="Dismiss all here: they leave Mentions for good">
            <Icon name="close" size={16} />
          </button>
        )}
      </header>
      {group.folds.map((f) => (
        <MentionLine key={f.latest.message.id} fold={f} unread={unread} asking={asking} onJump={onJump} onDismiss={onDismiss} />
      ))}
    </section>
  )
}

// How much the Mentions page shows, kept on this device: Hide routine until he picks another.
const DENSITY_KEY = 'mentionsDensity'
function useDensity(): [Density, (d: Density) => void] {
  const [d, set] = useState<Density>(() => {
    const saved = localStorage.getItem(DENSITY_KEY)
    return DENSITIES.some((x) => x.id === saved) ? (saved as Density) : 'quiet'
  })
  return [d, (next) => { localStorage.setItem(DENSITY_KEY, next); set(next) }]
}

// All · Hide routine · Focus, as a radio group the arrows move along.
function DensitySwitch({ value, onChange }: { value: Density; onChange: (d: Density) => void }) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([])
  const step = (e: React.KeyboardEvent, i: number) => {
    const by = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!by) return
    e.preventDefault()
    const to = (i + by + DENSITIES.length) % DENSITIES.length
    onChange(DENSITIES[to]!.id)
    buttons.current[to]?.focus()
  }
  return (
    <div className="segmented cm-density" role="radiogroup" aria-label="Show">
      {DENSITIES.map((d, i) => (
        <button key={d.id} ref={(el) => { buttons.current[i] = el }} type="button" role="radio" aria-checked={d.id === value} tabIndex={d.id === value ? 0 : -1} className="segment" onClick={() => onChange(d.id)} onKeyDown={(e) => step(e, i)}>
          {d.label}
        </button>
      ))}
    </div>
  )
}

// The Mentions page: mentions across every server, each marked with its server, and a
// chooser in the header that narrows the list to one. What asks him something comes first.
export function Inbox({ onMenu, onJump, onSearch }: { onMenu: () => void; onJump: Jump; onSearch: () => void }) {
  const { list: every, error, unread, canDismiss, dismiss, restore } = useMentions()
  const sessions = useStore((d) => d.sessions)
  const [only, setOnly] = useState<string | null>(null)
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const guilds = store.guilds()
  const dms = useStore((d) => Boolean(d.state?.private_channels))
  const places = [...guilds.map((g) => ({ id: g.id, name: g.name })), ...(dms ? [{ id: DM_GUILD, name: 'Direct messages' }] : [])]
  const picked = places.find((g) => g.id === only)
  const list = picked ? every?.filter((m) => (isDm(m.channel) ? DM_GUILD : store.guildOf(m.channel.id)) === picked.id) : every
  const count = list?.filter(unread).length ?? 0
  // The agent still waits on this very message: answered or not, it has been read.
  const needs = list ? needsYou(list, unread, (m) => sessions[m.channel.id]?.state === 'waiting' && sessions[m.channel.id]?.ask?.messageId === m.message.id) : new Set<string>()
  const [density, setDensity] = useDensity()
  const split = splitNeeds(list ?? [], needs)
  const asking = showing(split.asking, density, needs)
  const others = showing(split.others, density, needs)
  const lines = (gs: Group[]) => gs.reduce((n, g) => n + g.folds.length, 0)
  const askingCount = lines(asking)
  const hidden = lines(split.asking) + lines(split.others) - askingCount - lines(others)
  const plan = clearPlan(list ?? [], unread)
  // Reads every old FYI in the servers shown. Undo (on the toast for 8 s, then on the bar until he
  // leaves the page) puts each chat back where it was.
  const [undo, setUndo] = useState<{ before: Record<string, string | undefined>; count: number; toast: boolean } | null>(null)
  useEffect(() => {
    if (!undo?.toast) return
    const t = window.setTimeout(() => setUndo((u) => (u ? { ...u, toast: false } : u)), 8000)
    return () => window.clearTimeout(t)
  }, [undo])
  const clearOld = () => {
    const before = Object.fromEntries(Object.keys(plan.to).map((id) => [id, store.data.seen[id]]))
    for (const [id, to] of Object.entries(plan.to)) store.markSeen(id, to)
    setUndo({ before, count: plan.cleared.length, toast: true })
  }
  const back = () => {
    for (const [id, at] of Object.entries(undo?.before ?? {})) store.restoreSeen(id, at)
    setUndo(null)
  }
  // Dismissed mentions are gone for good; for 8 s the toast can still bring the last ones back.
  const [gone, setGone] = useState<Mention[] | null>(null)
  useEffect(() => {
    if (!gone) return
    const t = window.setTimeout(() => setGone(null), 8000)
    return () => window.clearTimeout(t)
  }, [gone])
  const onDismiss = canDismiss
    ? (ms: Mention[]) => {
        dismiss(ms)
        setUndo((u) => (u ? { ...u, toast: false } : u))
        setGone(ms)
      }
    : undefined
  const takeBack = () => {
    restore(gone ?? [])
    setGone(null)
  }
  // Everything that does not need him, in the servers shown: the lines this mode hides too.
  const rest = mentionsOf(split.others.flatMap((g) => g.folds))
  // More than a screenful asks first: Undo is offered for a few seconds only.
  const dismissAll = (at: SheetAt) =>
    rest.length > DISMISS_ASKS
      ? setSheet({
          at,
          title: `Dismiss ${rest.length} mentions?`,
          confirm: true,
          subtitle: 'They leave Mentions for good. The messages stay.',
          groups: [[{ label: 'Dismiss all', icon: 'close', run: () => onDismiss?.(rest) }]],
        })
      : onDismiss?.(rest)
  return (
    <section className="chat overview">
      <header className="chat-header">
        <button className="icon-button menu" onClick={onMenu} aria-label="Channels">
          <Icon name="back" size={22} className="phone-only" />
          <Icon name="sidebar" size={20} className="desk-only-icon" />
        </button>
        <div className="chat-titles">
          <span className="chat-title">
            <Icon name="at" size={20} className="title-icon" />
            Mentions
          </span>
          <span className="chat-sub">
            {places.length > 1 ? (
              <button
                className="mention-scope"
                aria-haspopup="menu"
                aria-label={`Server: ${picked?.name ?? 'All servers'}`}
                onClick={(e) => setSheet({
                  at: below(e.currentTarget, 'start'),
                  plain: true,
                  title: 'Show mentions from',
                  groups: [[{ label: 'All servers', radio: true, checked: !picked, run: () => setOnly(null) }], places.map((g) => ({ label: g.name, radio: true, checked: picked?.id === g.id, run: () => setOnly(g.id) }))],
                })}
              >
                {picked?.name ?? 'All servers'}
                <Icon name="down" size={14} />
              </button>
            ) : (
              picked?.name ?? guilds[0]?.name
            )}
            {' · last 14 days'}
          </span>
        </div>
        <span className="chat-actions">
          {count > 0 && (
            <button className="button cm-read-all" onClick={() => store.markAllSeen([...new Set(list!.filter(unread).map((m) => m.channel.id))])}>
              Mark all read
            </button>
          )}
          <button className="icon-button" onClick={onSearch} aria-label="Search messages" title={`Search (${isMac ? "⌘F" : "Ctrl+F"})`}>
            <Icon name="search" />
          </button>
        </span>
      </header>
      <div className="messages">
        <div className="ov mentions-page">
          {error && <div className="error">{error}</div>}
          {(list?.length ?? 0) > 0 && (
            <div className="cm-bar">
              <DensitySwitch value={density} onChange={setDensity} />
              {plan.cleared.length > 0 ? (
                <button className="button cm-clear" onClick={clearOld} title={`Mark read every mention older than ${OLD_DAYS} days that asks nothing; questions and failures stay`}>
                  Clear old FYI <span className="num">{plan.cleared.length}</span>
                </button>
              ) : undo ? (
                <button className="button cm-clear" onClick={back}>
                  Undo clear
                </button>
              ) : null}
            </div>
          )}
          {list?.length === 0 && <Empty icon="at" title="No mentions">{picked ? `Mentions in ${picked.name} from the last 14 days show here.` : 'Mentions from the last 14 days show here.'}</Empty>}
          {asking.length > 0 && (
            <section className="cm-section needs" aria-label="Needs you">
              <h3 className="cm-section-head">
                Needs you <span className="num">{askingCount}</span>
              </h3>
              {asking.map((g) => <MentionGroup key={g.channelId} group={g} unread={unread} showServer={!picked} asking onJump={onJump} onDismiss={onDismiss} />)}
            </section>
          )}
          {others.length > 0 && (
            <section className="cm-section" aria-label="Mentions">
              {(asking.length > 0 || onDismiss) && (
                <h3 className="cm-section-head">
                  {asking.length > 0 ? 'Everything else' : 'Mentions'}
                  {onDismiss && (
                    <button className="cm-dismiss-all" onClick={(e) => dismissAll(below(e.currentTarget))} title="Dismiss every mention that does not need you, in the servers shown: they leave Mentions for good">
                      Dismiss all
                    </button>
                  )}
                </h3>
              )}
              {others.map((g) => <MentionGroup key={g.channelId} group={g} unread={unread} showServer={!picked} onJump={onJump} onDismiss={onDismiss} />)}
            </section>
          )}
          {hidden > 0 && (
            <p className="cm-hidden">
              {density === 'focus' ? `${hidden} more ${hidden === 1 ? 'line' : 'lines'} that ask nothing` : `${hidden} routine ${hidden === 1 ? 'alert' : 'alerts'} hidden`}
              {' · '}
              <button className="link-button" onClick={() => setDensity('all')}>
                Show all
              </button>
            </p>
          )}
        </div>
      </div>
      {undo?.toast && (
        <div className="snackbar ok cm-toast" role="status">
          <Icon name="check" size={18} />
          <span>{`Cleared ${undo.count} old FYI ${undo.count === 1 ? 'mention' : 'mentions'}`}</span>
          <button className="link-button snackbar-action" onClick={back}>
            Undo
          </button>
        </div>
      )}
      {gone && (
        <div className="snackbar ok cm-toast" role="status">
          <Icon name="check" size={18} />
          <span>{`Dismissed ${gone.length} ${gone.length === 1 ? 'mention' : 'mentions'}`}</span>
          <button className="link-button snackbar-action" onClick={takeBack}>
            Undo
          </button>
        </div>
      )}
      {sheet && <Sheet spec={sheet} onClose={() => setSheet(null)} />}
    </section>
  )
}

// Discord's Unreads: every chat with messages he has not read, newest first, each with its
// newest unread lines and a tick that reads it. Muted chats stay out, as in the channel list.
const UNREAD_CHATS = 25
const UNREAD_LINES = 3
function useUnreadChats() {
  const state = useStore((d) => d.state)
  const seen = useStore((d) => d.seen)
  const lasts = useLasts()
  if (!state) return []
  return [...state.channels, ...state.threads]
    .filter((c) => lasts[c.id] && snowflakeGt(lasts[c.id], seen[c.id]) && !effective(state, c).mutedUntil)
    .sort((a, b) => (snowflakeGt(lasts[a.id], lasts[b.id]) ? -1 : 1))
}

function UnreadChat({ channel, onJump }: { channel: Channel; onJump: Jump }) {
  const where = useWhere()
  const seen = useStore((d) => d.seen[channel.id])
  const last = useLast(channel.id)
  const users = useStore((d) => d.state?.users)
  const name = (id: string) => {
    const u = users?.find((x) => x.id === id)
    return u ? (u.global_name ?? u.username) : null
  }
  const [lines, setLines] = useState<{ messages: Message[]; more: number } | null>(null)
  useEffect(() => {
    let live = true
    const fetched = seen ? api.messagesAfter(channel.id, seen) : api.messages(channel.id)
    fetched.then(
      (page) => {
        if (!live) return
        const fresh = page.messages.filter((m) => !seen || snowflakeGt(m.id, seen)).sort((a, b) => (snowflakeGt(a.id, b.id) ? -1 : 1))
        setLines({ messages: fresh.slice(0, UNREAD_LINES), more: Math.max(0, fresh.length - UNREAD_LINES) + (page.hasMore && seen ? 1 : 0) })
      },
      () => live && setLines({ messages: [], more: 0 }),
    )
    return () => void (live = false)
  }, [channel.id, seen, last])
  const server = isDm(channel) ? 'Direct messages' : store.guilds().find((g) => g.id === store.guildOf(channel.id))?.name
  const found = { id: channel.id, name: channel.name ?? null, type: channel.type, parent_id: channel.parent_id ?? null }
  return (
    <section className="cm-group unread-chat" aria-label={where(found)}>
      <header className="cm-group-head">
        <span className="cm-where">
          <span className="cm-place">{isDm(channel) ? `@${dmName(channel, store.data.state?.me.id ?? '')}` : where(found)}</span>
          {server && <span className="cm-server">{server}</span>}
        </span>
        <button className="icon-button cm-read" onClick={() => store.markSeen(channel.id)} aria-label="Mark read" title="Mark read">
          <Icon name="check" size={18} />
        </button>
      </header>
      {lines?.messages.map((m) => (
        <div key={m.id} className="cm-row unread aged">
          <button className="cm-main" onClick={() => onJump(channel.id, m.id)}>
            <i className="cm-dot on" />
            <b className="cm-author">{m.author.global_name ?? m.author.username}</b>
            <time className="ov-age title-age num" dateTime={m.timestamp}>{when(m.timestamp)}</time>
            <span className="cm-text">{firstLine(m.content, name) || summary(m, name)}</span>
          </button>
        </div>
      ))}
      {lines && lines.more > 0 && (
        <button className="link-button unread-more" onClick={() => onJump(channel.id, lines.messages.at(-1)?.id ?? channel.id)}>
          {lines.more === 1 && !lines.messages.length ? 'Open' : 'More unread messages'}
        </button>
      )}
    </section>
  )
}

function Unreads({ chats, onJump }: { chats: Channel[]; onJump: Jump }) {
  if (!chats.length) return <Empty icon="check" title="No unread messages">Chats with messages you have not read show here.</Empty>
  return (
    <>
      {chats.slice(0, UNREAD_CHATS).map((c) => (
        <UnreadChat key={c.id} channel={c} onJump={onJump} />
      ))}
      {chats.length > UNREAD_CHATS && <p className="panel-note">{`${chats.length - UNREAD_CHATS} more chats with unread messages`}</p>}
    </>
  )
}

// The inbox (bell in the user panel): everything that wants you, across every server:
// sessions waiting on you or failed, then mentions.
export function InboxPanel({ onClose, onJump, onOpen }: { onClose: () => void; onJump: Jump; onOpen: (id: string) => void }) {
  const { list, error, unread } = useMentions()
  const sessions = useStore((d) => d.sessions)
  const machineName = useMachineName()
  const needs = Object.values(sessions)
    .filter((s) => s.state === 'waiting' || s.state === 'failed')
    .sort((a, b) => b.since.localeCompare(a.since))
  const unreadCount = list?.filter(unread).length ?? 0
  // Agents' requests: pending first, then what was decided in the last 15 minutes.
  const allRequests = useStore((d) => d.requests)
  const now = Date.now()
  // An approved invite stays while its pairing code can still be sent.
  const requests = allRequests.filter((r) => (r.status === 'pending' && r.expires_at > now) || (r.decided_at ?? 0) > now - 15 * 60_000 || inviteOf(r)?.code)
  const pendingCount = requests.filter((r) => r.status === 'pending').length
  const reminders = useStore((d) => d.reminders) ?? []
  const due = reminders.filter(isDue).reverse()
  const upcoming = reminders.filter((r) => !isDue(r))
  const more = extensions.reduce((sum, e) => sum + (e.useInboxCount?.() ?? 0), 0)
  const bookmarks = useStore((d) => d.bookmarks) ?? []
  // For you (what wants him) or Unreads (every chat he has not read), as Discord's inbox.
  const [tab, setTab] = useState<'you' | 'unreads'>('you')
  const chats = useUnreadChats()
  const readAll = tab === 'unreads' ? chats.map((c) => c.id) : [...new Set((list ?? []).filter(unread).map((m) => m.channel.id))]
  return (
    <Panel
      title="Inbox"
      icon="bell"
      kind="inbox"
      count={due.length + pendingCount + needs.length + unreadCount + more}
      onClose={onClose}
      anchor=".inbox-button"
      extra={
        readAll.length > 0 ? (
          <button className="button" onClick={() => store.markAllSeen(readAll)}>
            Mark all read
          </button>
        ) : undefined
      }
    >
      <div className="panel-meta inbox-tabs">
        <span className="panel-tabs" role="tablist">
          {(['you', 'unreads'] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={`tab${tab === t ? ' on' : ''}`} onClick={() => setTab(t)}>
              {t === 'you' ? 'For you' : 'Unreads'}
              {t === 'unreads' && chats.length > 0 && <span className="num"> {chats.length}</span>}
            </button>
          ))}
        </span>
      </div>
      {tab === 'unreads' ? (
        <div className="panel-body">
          <Unreads chats={chats} onJump={onJump} />
        </div>
      ) : (
      <div className="panel-body">
        {error && <div className="error panel-pad">{error}</div>}
        {reminders.length > 0 && (
          <div className="panel-section">
            Reminders {due.length > 0 && <span className="num">{due.length}</span>}
          </div>
        )}
        {[...due, ...upcoming].map((r) => (
          <ReminderRow key={r.id} reminder={r} due={isDue(r)} onJump={onJump} onOpen={onOpen} />
        ))}
        {requests.length > 0 && (
          <div className="panel-section">
            Requests {pendingCount > 0 && <span className="num">{pendingCount}</span>}
          </div>
        )}
        {requests.map((r) => (
          <RequestCard key={r.id} request={r} />
        ))}
        {needs.length > 0 && (
          <div className="panel-section">
            Needs you <span className="num">{needs.length}</span>
          </div>
        )}
        {needs.map((s) => (
          <button key={s.id} className="result thread-row" onClick={() => onOpen(s.id)}>
            <span className="link-title">
              <i className={`st ${s.state}`} />
              <b>{plain(s.title)}</b>
              <span className="ov-age title-age num">{since(s.since)}</span>
            </span>
            <span className="result-where">
              {[s.project && `#${s.project}`, s.machine && machineName(s.machine)].filter(Boolean).join(' · ')}
              {s.ask?.text ? ` · ${plain(s.ask.text).slice(0, 80)}` : s.error ? ` · ${s.error}` : ''}
            </span>
          </button>
        ))}
        {extensions.map((e) => e.InboxSection && <e.InboxSection key={e.id} onOpen={onOpen} />)}
        {(list?.length ?? 0) > 0 && (
          <div className="panel-section">
            Mentions <span className="num">{list!.length}</span>
          </div>
        )}
        {list?.map((m) => <MentionRow key={m.message.id} m={m} unread={unread(m)} onJump={onJump} showServer />)}
        {bookmarks.length > 0 && (
          <div className="panel-section">
            Bookmarks <span className="num">{bookmarks.length}</span>
          </div>
        )}
        {bookmarks.map((b) => (
          <BookmarkRow key={b.message.id} bookmark={b} onJump={onJump} />
        ))}
        {reminders.length === 0 && requests.length === 0 && needs.length === 0 && more === 0 && list?.length === 0 && bookmarks.length === 0 && <Empty icon="bell" title="You're all caught up">Mentions and sessions waiting on you, from every server, show here.</Empty>}
      </div>
      )}
    </Panel>
  )
}

// A bookmarked message: who said what, when and where; the cross removes it on every device.
function BookmarkRow({ bookmark: b, onJump }: { bookmark: Bookmark; onJump: Jump }) {
  const where = useWhere()
  const [error, setError] = useState<string | null>(null)
  const text = summary(b.message)
  const state = useStore((d) => d.state)
  // A bot is named as the chat names it: by its machine.
  const name = authorName(state?.machine_bots, b.message.author, machineOf(state, store.channel(b.channel.id) ?? ({ ...b.channel, name: b.channel.name ?? undefined } as Channel)))
  return (
    <div className="reminder-row">
      <button className="reminder-main" onClick={() => onJump(b.channel.id, b.message.id)}>
        <span className="reminder-text">
          <b>{name}: </b>
          {text.slice(0, 140)}
        </span>
        <span className="reminder-when num">
          <Icon name="bookmark" size={14} />
          <time dateTime={b.message.timestamp}>{when(b.message.timestamp)}</time>
          <span className="reminder-where">{isDm(b.channel) ? `@${dmName(store.channel(b.channel.id) ?? (b.channel as Channel), store.data.state?.me.id ?? '')}` : where(b.channel)}</span>
        </span>
        {error && <span className="reminder-error">{error}</span>}
      </button>
      <button className="icon-button reminder-cancel" onClick={() => void store.toggleBookmark(b.channel.id, b.message.id).catch((e: Error) => setError(e.message))} aria-label="Remove bookmark" title="Remove bookmark">
        <Icon name="close" size={16} />
      </button>
    </div>
  )
}

// A reminder: due ones lead with Done and Later; upcoming ones say when, and can go.
function ReminderRow({ reminder: r, due, onJump, onOpen, fullText = false }: { reminder: Reminder; due: boolean; onJump: Jump; onOpen: (id: string) => void; fullText?: boolean }) {
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const [error, setError] = useState<string | null>(null)
  const channel = store.channel(r.channel_id)
  const where = channel ? (isDm(channel) ? `@${dmName(channel, store.data.state?.me.id ?? '')}` : `#${plain(channel.name ?? '')}`) : 'a channel you can no longer see'
  const loaded = r.message_id ? store.data.messages[r.channel_id]?.list.find((m) => m.id === r.message_id) : undefined
  const message = r.message ?? (loaded ? { content: loaded.content, author: loaded.author } : null)
  const text = r.note ?? (message ? plain(message.content) : '')
  const go = () => (r.message_id ? onJump(r.channel_id, r.message_id) : onOpen(r.channel_id))
  // Done dismisses a fired one on every device; the cross cancels an upcoming one.
  const done = () => void api.forget(r.id).then(() => store.dropReminder(r.id), (e: Error) => setError(e.message))
  return (
    <div className={`reminder-row${due ? ' due' : ''}`}>
      <button className="reminder-main" onClick={go}>
        {text && <span className="reminder-text">{message?.author && !r.note ? <b>{authorName(store.data.state?.machine_bots, message.author, machineOf(store.data.state, channel))}: </b> : null}{fullText ? text : text.slice(0, 140)}</span>}
        <span className="reminder-when num">
          <Icon name="bell" size={14} />
          <time dateTime={new Date(r.at).toISOString()}>{remindTime(r.at)}</time>
          <span className="reminder-where">{where}</span>
        </span>
        {error && <span className="reminder-error">{error}</span>}
      </button>
      {due ? (
        <span className="reminder-actions">
          <button className="button" onClick={(e) => setSheet(remindSheet(below(e.currentTarget), { reminder: r }, setError))}>
            Later
          </button>
          <button className="button" onClick={done}>
            Done
          </button>
        </span>
      ) : (
        <button className="icon-button reminder-cancel" onClick={done} aria-label="Cancel reminder" title="Cancel reminder">
          <Icon name="close" size={16} />
        </button>
      )}
      {sheet && <Sheet spec={sheet} onClose={() => setSheet(null)} />}
    </div>
  )
}

// Messages waiting to be posted: in one channel, or everywhere. Each says when (in local
// time, or its repeat), where, and what; a failed one says why. The cross cancels it.
const USUAL_ROUTINE = new Set(['active', 'planned', 'pending'])

export function ScheduledPanel({ channelId, onClose, onOpen, onJump }: { channelId?: string; onClose: () => void; onOpen: (id: string) => void; onJump: Jump }) {
  const machineName = useMachineName()
  const all = useStore((d) => d.scheduled)
  const reminders = (useStore((d) => d.reminders) ?? []).filter((r) => !r.due && (!channelId || r.channel_id === channelId))
  const list = channelId ? all.filter((s) => s.channel_id === channelId) : all
  const [error, setError] = useState<string | null>(null)
  const routines = useStore((d) => d.routines)
    .map((m) => ({ ...m, routines: m.routines.filter((r) => !channelId || r.channel_id === channelId || r.thread_id === channelId) }))
    .filter((m) => m.routines.length)
  const routineCount = routines.reduce((n, m) => n + m.routines.length, 0)
  const where = (id: string) => {
    const c = store.channel(id)
    return c ? (isDm(c) ? `@${dmName(c, store.data.state?.me.id ?? '')}` : `#${plain(c.name ?? '')}`) : 'a channel you can no longer see'
  }
  const cancel = (id: string) => void api.forget(id).then(() => store.upsertScheduled({ ...all.find((s) => s.id === id)!, status: 'cancelled' }), (e: Error) => setError(e.message))
  return (
    <Panel title="Scheduled" icon="clock" count={list.length + reminders.length + routineCount} onClose={onClose}>
      <div className="panel-body scheduled-list">
        {error && <div className="error panel-pad">{error}</div>}
        {list.length > 0 && (
          <div className="panel-section">
            Messages <span className="num">{list.length}</span>
          </div>
        )}
        {list.map((s) => (
          <div key={s.id} className={`reminder-row scheduled${s.status === 'failed' ? ' failed' : ''}`}>
            <button className="reminder-main" onClick={() => onOpen(s.channel_id)}>
              <span className="reminder-when num">
                <Icon name={s.cron ? 'repeat' : 'clock'} size={14} />
                {s.status === 'failed' ? 'Not sent' : s.cron ? cronLabel(s.cron, s.next_at) : s.next_at ? remindTime(s.next_at) : ''}
                {!channelId && <span className="reminder-where">{where(s.channel_id)}</span>}
              </span>
              <span className="reminder-text">{plain(s.content)}</span>
              {s.status === 'failed' && s.last_result && <span className="reminder-error">{s.last_result}</span>}
            </button>
            <button className="icon-button reminder-cancel" onClick={() => cancel(s.id)} aria-label="Cancel scheduled message" title="Cancel">
              <Icon name="close" size={16} />
            </button>
          </div>
        ))}
        {reminders.length > 0 && (
          <div className="panel-section">
            Reminders <span className="num">{reminders.length}</span>
          </div>
        )}
        {reminders.map((r) => (
          <ReminderRow key={r.id} reminder={r} due={false} fullText onJump={onJump} onOpen={onOpen} />
        ))}
        {routines.map((m) => (
          <Fragment key={m.machine}>
            <div className="panel-section">
              Routines on {machineName(m.machine)} <span className="num">{m.routines.length}</span>
            </div>
            {m.routines.map((r) => {
              const target = r.thread_id ?? r.channel_id
              const next = r.next_run ? Date.parse(r.next_run) : NaN
              // Kimaki's usual states say nothing; any other (paused, failed…) is said on the row.
              const state = r.status && !USUAL_ROUTINE.has(r.status) ? r.status : null
              return (
                <div key={r.id} className={`reminder-row routine${state ? ` ${state === 'paused' ? 'paused' : 'flagged'}` : ''}`}>
                  <button className="reminder-main" onClick={() => target && onOpen(target)} disabled={!target}>
                    <span className="reminder-when num">
                      <Icon name={r.schedule.startsWith('at ') ? 'clock' : 'repeat'} size={14} />
                      {Number.isFinite(next) ? remindTime(next) : r.schedule}
                      {!channelId && target && <span className="reminder-where">{where(target)}</span>}
                    </span>
                    <span className="reminder-text">{r.prompt}</span>
                    <span className="routine-meta" title={r.schedule}>
                      {cadence(r.schedule)}
                      {state && (
                        <span className="routine-state">
                          {state === 'paused' && <Icon name="pause" size={10} />}
                          {state}
                        </span>
                      )}
                    </span>
                  </button>
                </div>
              )
            })}
          </Fragment>
        ))}
        {routineCount > 0 && <p className="panel-note">Routines are edited in Kimaki.</p>}
        {list.length === 0 && reminders.length === 0 && routineCount === 0 && (
          <Empty icon="clock" title="Nothing scheduled">
            Right-click Send, or hold it on a phone, to post a message later.
          </Empty>
        )}
      </div>
    </Panel>
  )
}

// One change an agent asked for. The summary is shown verbatim (it says when a role can
// give a shell); approving takes a fresh passkey on this device.
const DECIDED: Record<HubRequest['status'], string> = { pending: '', approved: 'Approved', denied: 'Denied', failed: 'Failed', expired: 'Expired' }
// "at 14:05", "tomorrow 09:00", "Mon 09:00": when a request lapses, inside a sentence.
const expiry = (ms: number) => {
  const t = remindTime(ms)
  return /^\d/.test(t) ? `at ${t}` : t.replace(/^(Tomorrow|Yesterday)/, (w) => w.toLowerCase())
}

// An approved "invite a person": the new person's first pairing code, for the owner to send.
// The hub gives the code only to the owner's own devices, and only while it can be used.
type InviteResult = { user?: { username: string; global_name?: string | null }; code?: string | null; expires_at?: number; pairing?: 'ready' | 'used' | 'expired' }
function inviteOf(request: HubRequest) {
  if (request.status !== 'approved' || !/^\/client\/guilds\/\d+\/invites$/.test(request.route ?? '')) return null
  return (request.result as InviteResult | null) ?? null
}

function InviteOutcome({ request, invite }: { request: HubRequest; invite: InviteResult }) {
  const guilds = useStore((d) => d.state?.guilds)
  const name = invite.user ? (invite.user.global_name ?? invite.user.username) : 'They'
  const guild = guilds?.find((g) => request.route?.includes(`/guilds/${g.id}/`))?.name ?? 'the server'
  if (invite.code && invite.expires_at) return <CodeCard code={invite.code} expires={invite.expires_at} qr note={`Send it to ${name}. They open Vocorum on their device and enter it under New device, or scan the code.`} />
  return (
    <div className="request-outcome">
      {invite.pairing === 'used' ? `${name} has joined.` : invite.pairing === 'expired' ? 'This code expired. Make a new one in Members.' : `${name} was added to ${guild}. Nothing to send.`}
    </div>
  )
}

export function RequestCard({ request }: { request: HubRequest }) {
  const [busy, setBusy] = useState<'approve' | 'deny' | 'undo' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const act = (kind: 'approve' | 'deny' | 'undo') => {
    setBusy(kind)
    setError(null)
    void (async () => {
      if (kind === 'deny') await api.deny(request.id)
      else if (kind === 'undo') store.upsertRequest(await api.undo(request.id))
      else if (native) await approveInApp(request.id)
      else {
        const { challengeId, options } = await api.approveOptions(request.id)
        await api.approve(request.id, challengeId, await startAuthentication({ optionsJSON: options }))
      }
      await store.loadRequests()
    })()
      .catch((e: unknown) => setError(approvalError(e)))
      .finally(() => setBusy(null))
  }
  const pending = request.status === 'pending'
  const invite = inviteOf(request)
  const failure = request.status !== 'failed' ? null : typeof request.result === 'string' ? request.result : ((request.result as { error?: string } | null)?.error ?? null)
  return (
    <div className={`request-card ${request.status}`}>
      <div className="request-summary">{request.summary}</div>
      {/* The summary above is the hub's own account of the change; the reason is the asker's. */}
      {request.reason && (
        <div className="request-reason">
          <span className="request-reason-label">In their words</span>
          {request.reason}
        </div>
      )}
      <div className="request-meta">
        from {request.origin}
        {pending ? ` · expires ${expiry(request.expires_at)}` : ` · ${DECIDED[request.status]}${failure ? `: ${failure}` : ''}`}
      </div>
      {error && <div className="error">{error}</div>}
      {invite && <InviteOutcome request={request} invite={invite} />}
      {pending && (
        <div className="request-actions">
          <button className="button" disabled={busy !== null} onClick={() => act('deny')}>
            Deny
          </button>
          <button className="button success" disabled={busy !== null} onClick={() => act('approve')}>
            <Icon name="key" size={16} />
            Approve
          </button>
        </div>
      )}
      {request.status === 'approved' && request.undoable && (
        <div className="request-actions">
          <button className="button" disabled={busy !== null} onClick={() => act('undo')}>
            Undo
          </button>
        </div>
      )}
    </div>
  )
}

// The relation, in a word or two, beside each linked session.
const KIND_TEXT: Record<LinkKind, string> = {
  liaison: 'liaison',
  parent: 'started this session',
  spawned: 'started from here',
  mentions: 'named here',
  mentioned: 'names this session',
}

type LinkGroup = 'you' | 'each' | 'active' | 'quiet'
const LINK_GROUPS: Array<{ id: LinkGroup; title: string }> = [
  { id: 'you', title: 'Needs you' },
  { id: 'each', title: 'Waiting on each other' },
  { id: 'active', title: 'Working' },
  { id: 'quiet', title: 'Quiet' },
]
const msOf = (iso?: string) => (iso ? Date.parse(iso) : 0)
// "12m ago", or "just now".
const before = (iso: string) => (since(iso) === 'just now' ? 'just now' : `${since(iso)} ago`)
const bare = (text: string) => text.replace(/^(question|error):\s*/i, '')
const sentAt = (id?: string | null) => (id ? Number((BigInt(id) >> 22n) + 1420070400000n) : 0)

// What a person wants from a linked session: whether it, or the two of them, wait on someone,
// since when and on what, and the last thing that passed between them, with a way to open it.
// Who waits on whom comes from the sessions' states and the threads' own messages today; an
// agent's request ledger, once it publishes one, adds what each side asked of the other.
function linkStatus(link: SessionLink, session: SessionSummary | undefined, mine: SessionSummary | undefined, other: Channel | undefined, own: Channel | undefined, name: string, lasts: Record<string, string>) {
  if (session?.state === 'waiting') return { group: 'you' as const, tone: 'waiting', text: `Waiting on you for ${since(session.since)}${session.ask?.text ? `: ${bare(session.ask.text)}` : ''}`, jump: session.ask ? { channelId: link.id, messageId: session.ask.messageId, label: 'Open to answer' } : undefined }
  if (session?.state === 'failed') return { group: 'you' as const, tone: 'failed', text: `${waitsToRetry(session) ? 'Waiting to retry since' : 'Failed'} ${before(session.since)}${session.error ? `: ${bare(session.error)}` : ''}`, jump: undefined }
  const wait = link.waits?.[0]
  if (wait) return { group: 'each' as const, tone: 'each', text: wait.side === 'here' ? `This session has waited on ${name} for ${since(wait.since)}: ${wait.text}` : `${name} has waited on this session for ${since(wait.since)}: ${wait.text}`, ledger: true }
  if (session?.state === 'busy') {
    const run = elapsedRun(session)
    return { group: 'active' as const, tone: 'busy', text: [`Working${run !== null ? ` for ${since(new Date(Date.now() - run).toISOString())}` : ''}`, session.lastStep].filter(Boolean).join(': ') }
  }
  const out = msOf(link.out), back = msOf(link.in)
  // This session wrote to it last, and it has not posted anything since.
  if (out > back && sentAt(other && lasts[other.id]) <= out) return { group: 'each' as const, tone: 'each', text: `No reply yet: this session wrote to it ${before(link.out!)}, and it has not posted since` }
  // It wrote here last, and nothing has been posted here since.
  if (back > out && mine?.state !== 'busy' && sentAt(own && lasts[own.id]) <= back) return { group: 'each' as const, tone: 'each', text: `Not answered here: it wrote to this session ${before(link.in!)}, and nothing has been posted here since` }
  return { group: 'quiet' as const, tone: '', text: '' }
}

// Sessions this one works with, grouped by who waits on whom: the ones waiting on you first,
// then the pairs waiting on each other, then those at work, then quiet ones.
export function LinksPanel({ channelId, onClose, onOpen, onJump }: { channelId: string; onClose: () => void; onOpen: (id: string) => void; onJump: Jump }) {
  const links = useStore((d) => d.linked[channelId])
  const machineName = useMachineName()
  const threads = useStore((d) => d.state?.threads)
  const channels = useStore((d) => d.state?.channels)
  const users = useStore((d) => d.state?.users)
  const me = useStore((d) => d.state?.me.id)
  const mine = useStore((d) => d.sessions[channelId])
  const sessions = useLinkedSessions(channelId)
  const [error, setError] = useState<string | null>(null)
  // The last exchange and who answered move with every message in these threads: read again then.
  const lasts = useLasts()
  const activity = [channelId, ...(links ?? []).map((l) => l.id)].map((id) => (threads?.some((t) => t.id === id) && lasts[id]) || '').join()
  useEffect(() => {
    store.loadLinks(channelId).catch((e: Error) => setError(e.message))
  }, [channelId, activity])
  const own = threads?.find((t) => t.id === channelId)
  const names = (text: string) =>
    sessionLine(
      text,
      channelId,
      (id) => {
        const user = users?.find((u) => u.id === id)
        return user ? displayName(user) : null
      },
      (id) => (threads?.find((t) => t.id === id) ?? channels?.find((c) => c.id === id))?.name ?? null,
    )
  const items = (links ?? []).map((link) => {
    const thread = threads?.find((t) => t.id === link.id)
    const name = thread ? plain(thread.name ?? '') : 'A thread not on this hub'
    const session = sessions[link.id]
    return { link, thread, name, session, status: linkStatus(link, session, mine, thread, own, name, lasts) }
  })
  const order = (a: (typeof items)[number], b: (typeof items)[number]) => (a.status.group === 'you' ? msOf(a.session?.since) - msOf(b.session?.since) : msOf(b.link.last) - msOf(a.link.last))
  return (
    <Panel title="Linked sessions" icon="link" count={links?.length} onClose={onClose}>
      <div className="panel-body links-body">
        {error && <div className="error panel-pad">{error}</div>}
        {links?.length === 0 && <Empty icon="link" title="No linked sessions">Sessions that name this one show here.</Empty>}
        {LINK_GROUPS.map(({ id, title }) => {
          const group = items.filter((i) => i.status.group === id).sort(order)
          if (!group.length) return null
          return (
            <Fragment key={id}>
              <div className="panel-section">
                {title} <span className="num">{group.length}</span>
              </div>
              {group.map(({ link, thread, name, session, status }) => {
                const project = thread?.parent_id ? channels?.find((c) => c.id === thread.parent_id)?.name : null
                const x = link.exchange
                const who = x && (x.authorId === me ? 'You' : x.channelId === channelId ? 'This session' : 'It')
                // A question or an error is itself the last message: said once, in the status.
                const said = x && !(status.group === 'you' && x.channelId === link.id && x.at === session?.since)
                const jump = status.jump ?? (x && { channelId: x.channelId, messageId: x.messageId, label: said ? 'Open at this message' : 'Open at the error' })
                return (
                  <div key={link.id} className="result link-item" data-tone={status.tone || undefined}>
                    <button className="link-open" onClick={() => onOpen(link.id)}>
                      <span className="link-title">
                        <i className={`st ${session?.state ?? 'idle'}`} />
                        <b>{name}</b>
                      </span>
                      <span className="link-where">{[project && `#${project}`, session?.machine && machineName(session.machine), KIND_TEXT[link.kind], queuedOf(session) ? `${queuedOf(session)} queued` : null, (sleepOf(session)?.until ?? 0) > Date.now() ? `asleep until ${clock(new Date(sleepOf(session)!.until).toISOString())}` : null].filter(Boolean).join(' · ')}</span>
                      {status.text && (
                        <span className="link-status">
                          {names(status.text)}
                          {'ledger' in status && <span className="link-source"> · from its request ledger</span>}
                        </span>
                      )}
                      {x ? (
                        said && (
                          <span className="link-last">
                            <span className="link-who">{who} wrote, {before(x.at)}:</span> <span className="link-said">{names(bare(x.text))}</span>
                          </span>
                        )
                      ) : (
                        <span className="link-last">Linked in Kimaki; no message between them on this hub.</span>
                      )}
                    </button>
                    {jump && (
                      <button className="link-button link-jump" onClick={() => onJump(jump.channelId, jump.messageId)}>
                        {jump.label}
                      </button>
                    )}
                  </div>
                )
              })}
            </Fragment>
          )
        })}
      </div>
    </Panel>
  )
}


const SERVICE_LABEL: Record<Service['status'], string> = { running: 'Running', waiting: 'Waiting', stopped: 'Stopped', failed: 'Failed', restarting: 'Crash loop', starting: 'Starting' }
const SERVICE_DOT: Record<Service['status'], string> = { running: 'ok', waiting: 'idle', stopped: 'idle', failed: 'failed', restarting: 'failed', starting: 'busy' }
const short = (unit: string) => unit.replace(/\.(service|timer)$/, '')

function since(iso: string | null): string {
  if (!iso) return ''
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)}m`
  if (s < 86_400) return `${Math.round(s / 3600)}h`
  return `${Math.round(s / 86_400)}d`
}

function until(iso: string | null): string {
  if (!iso) return ''
  const s = (Date.parse(iso) - Date.now()) / 1000
  if (s < 60) return 'next in <1m'
  if (s < 3600) return `next in ${Math.round(s / 60)}m`
  return `next ${new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
}

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000)
  if (s < 60) return 'just now'
  const [n, word] = s < 3600 ? [Math.round(s / 60), 'min'] : s < 86_400 ? [Math.round(s / 3600), 'hour'] : [Math.round(s / 86_400), 'day']
  return `${n} ${word}${n === 1 || word === 'min' ? '' : 's'} ago`
}

// A scheduled job in one line: how often, and how its last run went ("Runs every 2 hours · last
// run failed 24 min ago: <why>"). An older hub sends neither the schedule nor the run, so the
// job's own state stands in for the last run then, without a reason.
function scheduleLine(timer: Service, job: Service | undefined) {
  const head = timer.status === 'stopped' ? 'Schedule paused' : timer.schedule ? `Runs ${timer.schedule}` : 'Runs on a schedule'
  if (job?.status === 'running' || job?.status === 'starting') return { tone: 'ok', text: `${head} · running now` }
  const last = job?.lastRun ?? (job && job.since && (job.status === 'failed' || job.status === 'waiting' || job.status === 'stopped') ? { at: job.since, ok: job.status !== 'failed', error: null } : null)
  if (!last) return { tone: timer.status === 'stopped' ? 'warn' : 'ok', text: `${head} · has not run yet` }
  const tail = last.ok ? `last run passed ${ago(last.at)}` : `last run failed ${ago(last.at)}${last.error ? `: ${last.error}` : ''}`
  return { tone: !last.ok ? 'bad' : timer.status === 'stopped' ? 'warn' : 'ok', text: `${head} · ${tail}` }
}

// Version changes come several to a run (each step of a sync moves the checkout): those of one
// unit within half an hour of each other read as one row, "4 new versions · a → e".
type HistoryRow = ServiceEvent & { count: number }
function historyRows(events: ServiceEvent[]): HistoryRow[] {
  const rows: HistoryRow[] = []
  for (const e of events) {
    const last = rows.at(-1)
    if (last && e.kind === 'version' && last.kind === 'version' && last.unit === e.unit && last.at - e.at < 30 * 60_000) {
      const from = e.detail?.split(' → ')[0], to = last.detail?.split(' → ').at(-1)
      rows[rows.length - 1] = { ...last, count: last.count + 1, detail: from && to ? `${from} → ${to}` : last.detail }
    } else rows.push({ ...e, count: 1 })
  }
  return rows
}

// A timer and the service it runs read as one scheduled job.
function scheduled(timer: Service, all: Service[]): Service['status'] {
  const job = all.find((s) => s.unit === timer.runs)
  if (job && (job.status === 'failed' || job.status === 'restarting')) return job.status
  if (job?.status === 'running' || job?.status === 'starting') return 'running'
  return timer.status
}

function ServiceRow({ service, status, onOpen }: { service: Service; status: Service['status']; onOpen: () => void }) {
  return (
    <button className="result service-row" onClick={onOpen}>
      <span className="link-title">
        <i className={`st ${SERVICE_DOT[status]}`} role="img" aria-label={SERVICE_LABEL[status]} />
        <b>{short(service.unit)}</b>
        <span className="service-meta num">{service.kind === 'timer' ? until(service.next) : status === 'running' ? since(service.since) : SERVICE_LABEL[status].toLowerCase()}</span>
      </span>
      {service.description && <span className="result-where">{service.description}</span>}
    </button>
  )
}

// A web app an agent launched: its state, where it is, and a click shows it in its thread's Workspace.
function SiteRow({ site }: { site: LaunchedSite }) {
  const state = site.site.status === 'running' ? 'Running' : site.site.status === 'stopped' ? 'Stopped' : 'Not checked'
  return (
    <button className="result service-row" onClick={() => openSiteInWorkspace(site.thread, site.id)}>
      <span className="link-title">
        <i className={`st ${site.site.status === 'running' ? 'ok' : 'idle'}`} role="img" aria-label={state} />
        <b>{site.title}</b>
        <span className="service-meta num">{state.toLowerCase()} · port {site.site.port}</span>
      </span>
      <span className="result-where">{[site.thread_name, site.machine].filter(Boolean).join(' · ')}</span>
    </button>
  )
}

// Services on the hub's machine that agents started: what runs, what failed, what is scheduled;
// and the web apps agents launched, shown live in the Workspace.
export function ServicesPanel({ onClose, onOpen, threadId }: { onClose: () => void; onOpen: (id: string) => void; threadId?: string }) {
  const all = useStore((d) => d.services)
  const services = threadId && all ? all.filter((s) => s.threads.includes(threadId) || all.some((t) => t.threads.includes(threadId) && t.runs === s.unit)) : all
  const [unit, setUnit] = useState<string | null>(null)
  const [showStopped, setShowStopped] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    store.loadServices().then(() => setError(null), (e: Error) => setError(e.message))
  }, [])
  const allSites = useLaunchedSites()
  const sites = allSites && (threadId ? allSites.filter((x) => x.thread === threadId) : allSites)
  const selected = unit ? services?.find((s) => s.unit === unit) : undefined
  if (unit && services) return <ServiceDetail unit={unit} service={selected} all={services} onBack={() => setUnit(null)} onClose={onClose} onOpen={onOpen} />
  const list = (services ?? []).filter((s) => !s.timer)
  const status = (s: Service) => (s.kind === 'timer' ? scheduled(s, services ?? []) : s.status)
  const attention = list.filter((s) => ['failed', 'restarting'].includes(status(s)))
  const running = list.filter((s) => s.kind === 'service' && ['running', 'starting'].includes(s.status))
  const timers = list.filter((s) => s.kind === 'timer' && !attention.includes(s))
  const stopped = list.filter((s) => s.kind === 'service' && !attention.includes(s) && !running.includes(s))
  const section = (title: string, items: Service[], extra?: ReactNode) =>
    items.length > 0 && (
      <>
        <div className="panel-section">
          {title} <span className="num">{items.length}</span>
          {extra}
        </div>
        {items.map((s) => (
          <ServiceRow key={s.unit} service={s} status={status(s)} onOpen={() => setUnit(s.unit)} />
        ))}
      </>
    )
  return (
    <Panel title="Services" icon="server" count={running.length} onClose={onClose}>
      <div className="panel-body">
        {error && <div className="error panel-pad">{error}</div>}
        {sites && sites.length > 0 && (
          <>
            <div className="panel-section">
              Sites <span className="num">{sites.length}</span>
            </div>
            {sites.map((x) => <SiteRow key={`${x.thread}:${x.id}`} site={x} />)}
          </>
        )}
        {services?.length === 0 && !sites?.length &&
          (threadId ? (
            <Empty icon="server" title="No services">Services this agent runs show here.</Empty>
          ) : (
            <Empty icon="server" title="No services">User services on this machine show here.</Empty>
          ))}
        {section('Needs attention', attention)}
        {section('Running', running)}
        {section('Scheduled', timers)}
        {stopped.length > 0 && (
          <>
            <button className="panel-section fold" onClick={() => setShowStopped(!showStopped)} aria-expanded={showStopped}>
              Stopped <span className="num">{stopped.length}</span>
              <Icon name="chevron" size={14} />
            </button>
            {showStopped && stopped.map((s) => <ServiceRow key={s.unit} service={s} status={s.status} onOpen={() => setUnit(s.unit)} />)}
          </>
        )}
      </div>
    </Panel>
  )
}

// What an older hub put after "Failed": systemd's own word for it, the same thing said twice.
const SYSTEMD_RESULT = /^(?:failed|exit-code|signal|core-dump|timeout|watchdog|resources|start-limit-hit|dead)$/
const EVENT_TEXT: Record<string, string> = { started: 'Started', stopped: 'Stopped', failed: 'Failed', crashed: 'Crashed', restarted: 'Restarted', version: 'New version', appeared: 'First seen', removed: 'Removed', 'unit file changed': 'Unit file changed', 'start requested': 'Start requested', 'stop requested': 'Stop requested', 'restart requested': 'Restart requested' }

function ServiceDetail({ unit, service, all, onBack, onClose, onOpen }: { unit: string; service?: Service; all: Service[]; onBack: () => void; onClose: () => void; onOpen: (id: string) => void }) {
  const [events, setEvents] = useState<ServiceEvent[] | null>(null)
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const threads = useStore((d) => d.state?.threads)
  const job = service?.runs ? all.find((s) => s.unit === service.runs) : undefined
  const key = `${service?.status}-${service?.since}-${job?.status}`
  useEffect(() => {
    Promise.all([api.serviceEvents(unit), job ? api.serviceEvents(job.unit) : Promise.resolve({ events: [] })]).then(
      ([a, b]) => setEvents([...a.events, ...b.events].sort((x, y) => y.at - x.at)),
      (e: Error) => setError(e.message),
    )
  }, [unit, key, job?.unit])
  // A timer's own words: Run now starts its job once, Pause and Resume stop and start the timer.
  const words = (verb: 'start' | 'stop' | 'restart', target: string) =>
    service?.kind === 'timer'
      ? target !== unit
        ? { title: `Run ${short(unit)} now?`, label: 'Run now', subtitle: 'Runs it once, now. The schedule stays as it is.' }
        : verb === 'stop'
          ? { title: `Pause the schedule of ${short(unit)}?`, label: 'Pause schedule', subtitle: 'It does not run again until you resume it. A run in progress finishes.' }
          : { title: `Resume the schedule of ${short(unit)}?`, label: 'Resume schedule', subtitle: 'It runs on its schedule again.' }
      : { title: `${verb[0]!.toUpperCase()}${verb.slice(1)} ${short(unit)}?`, label: `${verb[0]!.toUpperCase()}${verb.slice(1)}`, subtitle: unit === 'vocorum.service' && verb !== 'start' ? 'This is the hub itself: the app reconnects when it is back.' : 'Runs systemctl --user on the hub machine.' }
  const act = (verb: 'start' | 'stop' | 'restart', at: { x: number; y: number }, target = unit) =>
    setSheet({
      at,
      title: words(verb, target).title,
      confirm: true,
      subtitle: words(verb, target).subtitle,
      groups: [
        [
          {
            label: words(verb, target).label,
            icon: verb === 'stop' ? (service?.kind === 'timer' ? 'pause' : 'stop') : verb === 'start' ? 'play' : 'unarchive',
            red: verb === 'stop' && service?.kind !== 'timer',
            run: () => {
              setBusy(true)
              setError(null)
              store
                .controlService(target, verb)
                .catch((e: Error) => setError(e.message))
                .finally(() => setBusy(false))
            },
          },
        ],
      ],
    })
  const at = (e: React.MouseEvent) => ({ x: e.clientX, y: e.clientY })
  const live = service && ['running', 'starting', 'restarting', 'waiting'].includes(service.status)
  return (
    <Panel
      title={
        <span className="service-title">
          <button className="icon-button" onClick={onBack} aria-label="All services">
            <Icon name="back" size={18} />
          </button>
          {short(unit)}
        </span>
      }
      onClose={onClose}
    >
      <div className="panel-body service-detail">
        {!service ? (
          <Empty icon="server" title="Service removed">Its history is below.</Empty>
        ) : (
          <>
            {service.description && <p className="service-desc">{service.description}</p>}
            <div className="status-rows">
              {service.kind === 'timer' ? (
                <div className={`status-row ${scheduleLine(service, job).tone}`}>
                  <i />
                  <span>{scheduleLine(service, job).text}</span>
                </div>
              ) : (
              <div className={`status-row ${service.status === 'failed' || service.status === 'restarting' ? 'bad' : service.status === 'running' ? 'ok' : 'warn'}`}>
                <i />
                <span>
                  <b>{SERVICE_LABEL[service.status]}</b>
                  {service.since && ` since ${new Date(service.since).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}`}
                  {service.status === 'failed' && service.sub ? ` (${service.sub})` : ''}
                </span>
              </div>
              )}
            </div>
            <dl className="facts num">
              {service.pid ? (
                <>
                  <dt>PID</dt>
                  <dd>{service.pid}</dd>
                </>
              ) : null}
              {service.kind === 'timer' && (
                <>
                  <dt>Next run</dt>
                  <dd>{service.status === 'stopped' ? 'paused' : service.next ? new Date(service.next).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : 'none'}</dd>
                </>
              )}
              {service.kind === 'service' && (
                <>
                  <dt>Restarts</dt>
                  <dd>{service.restarts}</dd>
                </>
              )}
              {(service.version ?? job?.version) && (
                <>
                  <dt>Version</dt>
                  <dd>{service.version ?? job?.version}</dd>
                </>
              )}
              <dt>Boot</dt>
              <dd>{service.transient ? 'one-off (systemd-run)' : service.enabled ? 'starts on boot' : 'manual'}</dd>
            </dl>
            {service.kind === 'timer' ? (
              <div className="service-actions">
                {job && (
                  <button className="button success" disabled={busy || job.status === 'running' || job.status === 'starting'} onClick={(e) => act('start', at(e), job.unit)}>
                    {job.status === 'running' || job.status === 'starting' ? 'Running' : 'Run now'}
                  </button>
                )}
                <button className="button" disabled={busy} onClick={(e) => act(service.status === 'stopped' ? 'start' : 'stop', at(e))}>
                  {service.status === 'stopped' ? 'Resume schedule' : 'Pause schedule'}
                </button>
              </div>
            ) : (
            <div className="service-actions">
              {live && service.kind === 'service' && (
                <button className="button" disabled={busy} onClick={(e) => act('restart', at(e))}>
                  Restart
                </button>
              )}
              {live ? (
                <button className="button" disabled={busy} onClick={(e) => act('stop', at(e))}>
                  Stop
                </button>
              ) : (
                <button className="button success" disabled={busy} onClick={(e) => act('start', at(e))}>
                  Start
                </button>
              )}
            </div>
            )}
            {error && <div className="error">{error}</div>}
            {service.threads.length > 0 && (
              <>
                {service.threads.map((id, i) => {
                  const thread = threads?.find((t) => t.id === id)
                  return (
                    <Fragment key={id}>
                      {i < 2 && <div className="panel-section">{i === 0 ? 'Responsible agent' : 'Also worked on it'}</div>}
                      <button className="channel linked-row" onClick={() => onOpen(id)} title={i === 0 ? 'The agent that last started, restarted or changed this service' : undefined}>
                        <Icon name="thread" size={14} />
                        <span className="channel-name">{thread ? plain(thread.name ?? '') : id}</span>
                      </button>
                    </Fragment>
                  )
                })}
              </>
            )}
          </>
        )}
        <div className="panel-section">History</div>
        {events?.length === 0 && <p className="panel-note">Nothing recorded yet.</p>}
        <ol className="history">
          {events && historyRows(events).map((e, i) => (
            <li key={i} className={e.kind === 'failed' || e.kind === 'crashed' ? 'bad' : ''}>
              <span className="num">{new Date(e.at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}</span>
              <span>
                {e.count > 1 ? `${e.count} new versions` : (EVENT_TEXT[e.kind] ?? e.kind)}
                {e.unit !== unit && e.unit !== service?.runs ? ` (${short(e.unit)})` : ''}
                {e.kind === 'failed' ? (e.detail && !SYSTEMD_RESULT.test(e.detail) ? `: ${e.detail}` : null) : e.detail ? <span className="muted"> · {e.detail}</span> : null}
              </span>
            </li>
          ))}
        </ol>
      </div>
      {sheet && <Sheet spec={sheet} onClose={() => setSheet(null)} />}
    </Panel>
  )
}

// A thread's first prompt, when the channel isn't loaded that far back: one small request,
// a few at a time, asked for only once its card is near the screen.
const starters = new Map<string, Promise<Message | null>>()
const starterQueue: Array<() => void> = []
let starterSlots = 4
function fetchStarter(threadId: string, channelId: string) {
  let job = starters.get(threadId)
  if (!job) {
    job = new Promise<void>((go) => (starterSlots > 0 ? (starterSlots--, go()) : starterQueue.push(go)))
      .then(() => call<{ messages: Message[] }>(`/client/channels/${channelId}/messages?limit=1&before=${BigInt(threadId) + 1n}`))
      .then(
        (page) => page.messages.find((m) => m.id === threadId) ?? null,
        () => (starters.delete(threadId), null),
      )
      .finally(() => {
        const next = starterQueue.shift()
        if (next) next()
        else starterSlots++
      })
    starters.set(threadId, job)
  }
  return job
}
function useStarter(card: React.RefObject<HTMLElement | null>, threadId: string, loaded: Message | undefined, from: string | null) {
  const [fetched, setFetched] = useState<Message | null>(null)
  const wanted = !loaded && from
  useEffect(() => {
    const el = card.current
    if (!wanted || !el) return
    let live = true
    const load = () => void fetchStarter(threadId, wanted).then((m) => live && setFetched(m))
    if (typeof IntersectionObserver === 'undefined') return load()
    const near = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && (near.disconnect(), load()), { rootMargin: '400px' })
    near.observe(el)
    return () => {
      live = false
      near.disconnect()
    }
  }, [card, threadId, wanted])
  return loaded ?? fetched ?? undefined
}

// The buttons of a mirrored question, as on the Overview: the answer goes without opening.
function ThreadAnswer({ session, onOpen }: { session: SessionSummary; onOpen: (id: string) => void }) {
  const [chose, setChose] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const ask = session.ask
  if (chose) return <span className="ov-line num">{chose}</span>
  if (!ask?.choices) return null
  const choose = async (customId: string, label: string) => {
    if (busy) return
    setBusy(true)
    setFailed(null)
    try {
      const result = await api.interaction({ type: 'button', customId, channelId: session.id, messageId: ask.messageId })
      if (result.type === 9) onOpen(session.id)
      else if (!result.acknowledged) setFailed("The bot didn't answer. Try again, or type your reply.")
      else setChose(`Chose ${label} · ${clock(new Date().toISOString())}`)
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="action-row">
        {ask.choices.map((c) => (
          <button key={c.customId} className={`button${STYLE[c.style] ?? ''}${busy ? ' busy' : ''}`} disabled={busy} onClick={() => void choose(c.customId, c.label)}>
            {c.label}
          </button>
        ))}
      </div>
      {failed && <span className="ov-line error">{failed}</span>}
    </>
  )
}

const EDGES = ['busy', 'waiting', 'failed'] as const
const RANK: Partial<Record<SessionSummary['state'], number>> = { waiting: 0, failed: 1, busy: 2 }

// One thread as a card (on phones a row of one grouped list per section). Its left edge is the status: working, waiting for you, failed, or white
// for unread when nothing is active. The title is bright only when unread.
function ThreadCard({ thread, session, unread, starter, from, names, onOpen }: { thread: Channel; session?: SessionSummary; unread: boolean; starter?: Message; from: string | null; names: (text: string) => string; onOpen: (id: string) => void }) {
  const root = useRef<HTMLDivElement>(null)
  const first = useStarter(root, thread.id, starter, from)
  const newest = useLast(thread.id)
  const state = session?.state
  const edge = EDGES.find((e) => e === state) ?? (unread ? 'unread' : undefined)
  const raw = state === 'waiting' ? session?.ask?.text : state === 'failed' ? session?.error : state === 'busy' ? session?.lastStep : undefined
  const bareLine = names(raw || first?.content || '').replace(/^(question|error):\s*/i, '')
  const line = state === 'failed' ? (failureLine(session, bareLine) ?? '') : bareLine
  const run = state === 'busy' ? elapsedRun(session) : null
  const at = Number((BigInt(newest ?? thread.id) >> 22n) + 1420070400000n)
  const mark = [edge && edge !== 'unread' && (waitsToRetry(session) ? 'Waiting to retry' : MARKS[EDGES.indexOf(edge)]), unread && 'Unread messages'].filter(Boolean).join(', ')
  return (
    <div ref={root} className="result thread-row panel-thread" data-thread={thread.id} data-edge={edge} data-unread={unread || undefined}>
      <button className="link-title thread-open" aria-description={mark || undefined} onClick={() => onOpen(thread.id)}>
        <b>{plain(thread.name ?? '')}</b>
        {thread.lifecycle && <span className={`life ${thread.lifecycle}`} title={LIFECYCLE_NOTE[thread.lifecycle]}>{LIFECYCLE_TEXT[thread.lifecycle]}</span>}
      </button>
      {thread.role_line && <span className="ov-line thread-role">{thread.role_line}</span>}
      {line && <span className="ov-line">{line}</span>}
      {session?.state === 'waiting' && <ThreadAnswer key={session.ask?.messageId} session={session} onOpen={onOpen} />}
      <span className="result-where">
        <span className="thread-count num">
          <Icon name="chat" size={14} />
          {thread.message_count ?? 0}
        </span>
        <span className="num">{since(new Date(run !== null ? Date.now() - run : at).toISOString())}</span>
      </span>
      <Icon name="chevron" size={20} className="thread-chevron" />
    </div>
  )
}

// Up and Down walk the cards, from the search field too; Enter on one opens it.
function threadKeys(e: React.KeyboardEvent<HTMLElement>) {
  if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
  const target = e.target as HTMLElement
  const panel = target.closest('.side-panel, .threads-modal')
  const field = panel?.querySelector<HTMLElement>('.thread-search-tools .search input')
  const cards = [...(panel?.querySelectorAll<HTMLElement>('.thread-open') ?? [])]
  const at = cards.indexOf(target.closest('.panel-thread')?.querySelector<HTMLElement>('.thread-open') as HTMLElement)
  if (at < 0 && target !== field) return
  const next = at < 0 ? (e.key === 'ArrowDown' ? cards[0] : undefined) : (cards[at + (e.key === 'ArrowDown' ? 1 : -1)] ?? (e.key === 'ArrowUp' ? field : undefined))
  if (!next) return
  e.preventDefault()
  next.focus()
}

// The threads of a channel, newest activity first, like Discord's Threads popout.
// The same list as a centred dialog over the darkened app (See all in the channel list), as
// Discord's thread browser: the header holds the search, the filter, Create and the close button.
export function ThreadsPanel({ channelId, modal, onClose, onOpen, onCreate }: { channelId: string; modal?: boolean; onClose: () => void; onOpen: (id: string) => void; onCreate: () => void }) {
  const state = useStore((d) => d.state)
  const sessions = useStore((d) => d.sessions)
  const seen = useStore((d) => d.seen)
  const lasts = useLasts()
  const entry = useStore((d) => d.messages[channelId])
  const [query, setQuery] = useState('')
  // The same status filter as the channel list, kept for this channel's panel alone.
  const [mask, setMask] = useThreadFilter(state?.me.id ?? '', `panel:${channelId}`)
  // Ages and the run clock move on while the panel stays open.
  const [, tick] = useState(0)
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 30_000)
    return () => window.clearInterval(id)
  }, [])
  const channel = state?.channels.find((c) => c.id === channelId)
  // Threads start from a message in an agent's project channel, so that is where Create Thread goes.
  const creates = Boolean(state && channel && channel.type === 0 && machineOf(state, channel) && can(P.SEND_MESSAGES, channel) && can(P.CREATE_PUBLIC_THREADS, channel))
  const q = query.trim().toLowerCase()
  const unread = (t: Channel) => snowflakeGt(lasts[t.id], seen[t.id])
  const named = (state?.threads ?? []).filter((t) => t.parent_id === channelId && (!q || plain(t.name ?? '').toLowerCase().includes(q)))
  const threads = named
    .filter((t) => mask & markBit(sessions[t.id]?.state, unread(t)))
    .sort((a, b) => (BigInt(lasts[b.id] ?? b.id) > BigInt(lasts[a.id] ?? a.id) ? 1 : -1))
  const rank = (t: Channel) => RANK[sessions[t.id]?.state ?? 'idle'] ?? 3
  const open = threads.filter((t) => !t.thread_metadata?.archived).sort((a, b) => rank(a) - rank(b))
  const older = threads.filter((t) => t.thread_metadata?.archived)
  const names = (text: string) =>
    plain(
      text,
      (id) => {
        const user = state?.users.find((u) => u.id === id)
        return user ? displayName(user) : null
      },
      (id) => state?.channels.find((c) => c.id === id)?.name ?? null,
    )
  // A thread's first prompt is the channel message it was started from.
  const loaded = new Map<string, Message>()
  for (const m of entry?.list ?? []) loaded.set((m as Message & { thread?: { id: string } }).thread?.id ?? m.id, m)
  const from = entry?.loading || (entry && !entry.hasMore) ? null : channelId
  const desk = useDesk()
  const search = (
    <div className="thread-search-tools">
      <label className="search">
        <Icon name="search" size={18} />
        <input autoFocus={!window.matchMedia('(pointer: coarse)').matches} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search thread names" aria-label="Search thread names" />
      </label>
      <ThreadFilter mask={mask} change={setMask} />
    </div>
  )
  const row = (t: Channel) => <ThreadCard key={t.id} thread={t} session={sessions[t.id]} unread={unread(t)} starter={loaded.get(t.id)} from={from} names={names} onOpen={onOpen} />
  const body = (
    <div className="panel-body" onKeyDown={threadKeys}>
      {threads.length === 0 &&
        (named.length > 0 ? (
          <div className="mark-empty" role="status">
            No matching threads. <button onClick={() => setMask(ALL_MARKS)}>Show all statuses</button>
          </div>
        ) : q ? (
          <Empty icon="search" title="No matching threads" />
        ) : (
          <Empty icon="threads" title="No threads yet">A message in{channel ? ` #${channel.name}` : ' this channel'} starts one.</Empty>
        ))}
      {open.length > 0 && (
        <div className="panel-section">
          Active <span className="num">{open.length}</span>
        </div>
      )}
      {open.length > 0 && <div className="thread-group">{open.map(row)}</div>}
      {older.length > 0 && (
        <div className="panel-section">
          Archived <span className="num">{older.length}</span>
        </div>
      )}
      {older.length > 0 && <div className="thread-group">{older.map(row)}</div>}
    </div>
  )
  if (modal)
    return (
      <Dialog title="Threads" className="modal threads-modal" bare onClose={onClose}>
        {(close) => (
          <>
            <header className="threads-modal-head">
              <Icon name="threads" size={24} />
              <h2>Threads</h2>
              <div className="panel-search" onKeyDown={threadKeys}>
                {search}
              </div>
              {creates && (
                <button className="button success thread-create" onClick={onCreate}>
                  Create
                </button>
              )}
              <button type="button" className="icon-button" onClick={close} aria-label="Close">
                <Icon name="close" size={18} />
              </button>
            </header>
            {body}
          </>
        )}
      </Dialog>
    )
  return (
    <Panel
      title="Threads"
      icon="threads"
      kind="threads"
      onClose={onClose}
      action={creates ? { label: 'Create Thread', icon: 'plus', run: onCreate } : undefined}
      anchor=".chat-header [aria-label='Threads']"
      extra={
        desk ? (
          <>
            <div className="panel-search" onKeyDown={threadKeys}>
              {search}
            </div>
            {creates && (
              <button className="button success thread-create" onClick={onCreate}>
                Create
              </button>
            )}
          </>
        ) : undefined
      }
    >
      {creates && !desk && (
        <button className="create-thread" onClick={onCreate}>
          <Icon name="threads" size={24} />
          <span>Create Thread</span>
          <Icon name="chevron" size={20} />
        </button>
      )}
      {!desk && (
        <div className="panel-search" onKeyDown={threadKeys}>
          {search}
        </div>
      )}
      {body}
    </Panel>
  )
}

// Who is in this channel's server (a direct message: its two people): people with their
// devices and where they are, each machine's bot.
export function MembersPanel({ channelId, onClose }: { channelId: string; onClose: () => void }) {
  const state = useStore((d) => d.state)
  const typing = useTyping(channelId)
  const machineName = useMachineName()
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const [opened, setOpened] = useState<string | null>(null)
  const presence = usePresences()
  if (!state) return null
  // A member's profile card, beside the list as Discord's; the row stays lit while it is open.
  const profile = (e: React.MouseEvent, key: string, of: ProfileOf) => {
    const row = e.currentTarget.getBoundingClientRect()
    const edge = e.currentTarget.closest('.side-panel')?.getBoundingClientRect().left ?? row.left
    setOpened(key)
    setSheet(profileSheet(of, { rect: new DOMRect(edge, row.top, row.right - edge, row.height), side: 'left' }, channelId))
  }
  const all = [...state.channels, ...state.threads]
  const where = (id: string | null) => {
    if (!id) return 'Overview'
    if (id === channelId) return 'here'
    const c = all.find((x) => x.id === id)
    return c ? (state.threads.some((t) => t.id === id) ? plain(c.name ?? '') : `#${c.name}`) : 'elsewhere'
  }
  const now = Date.now()
  const isTyping = (id: string) => (typing?.[id] ?? 0) > now
  const status = (id: string) => (id === state.me.id ? ownStatus(state, presence[id]) : (presence[id]?.status ?? 'offline'))
  const row = (u: (typeof state.users)[number]) => {
    const p = presence[u.id]
    const st = status(u.id)
    const notes: string[] = []
    if (u.pending) notes.push('Not joined yet')
    const custom = !u.bot && liveCustom(u.id === state.me.id ? state.user_status?.custom_status : p?.custom_status)
    if (custom && !isTyping(u.id)) notes.push(custom.text)
    if (u.bot && p?.activity && !p.machines?.length) notes.push(p.activity)
    if (isTyping(u.id)) notes.push(u.bot ? 'working here' : 'typing here')
    for (const d of p?.devices ?? []) notes.push(`${d.name}${d.visible ? '' : ' (away)'} · ${where(d.channel_id)}`)
    if (u.bot && p?.machines?.length) notes.push(p.machines.map((m) => `${machineName(m.machine)}${m.online ? '' : ' (offline)'}`).join(', '))
    return (
      <button key={u.id} className={`member${st === 'offline' || st === 'invisible' ? ' away' : ''}${opened === u.id ? ' open' : ''}`} onClick={(e) => profile(e, u.id, { user: u })}>
        <span className="member-avatar">
          <Avatar id={u.id} name={u.global_name ?? u.username} size="panel" version={u.avatar} />
          <i className={`presence ${st}`} role="img" aria-label={STATUS_TEXT[st]} />
        </span>
        <span className="member-name">
          <span className="member-line">
            <b style={{ color: nameColor(state, here, u.id) }}><E>{u.global_name ?? u.username}</E></b>
            {u.bot && <span className="bot-tag">BOT</span>}
          </span>
          {notes.length > 0 && <span className="member-note">{notes[0]}{notes.length > 1 ? `, +${notes.length - 1}` : ''}</span>}
        </span>
      </button>
    )
  }
  // The shared bot shows as one member per machine, each with its own Discord picture.
  type Row = { key: string; user: (typeof state.users)[number]; machine?: { machine: string; online: boolean; activity?: string | null } }
  const rows: Row[] = peopleIn(state, all.find((c) => c.id === channelId)).flatMap((u) => {
    const machines = u.bot ? presence[u.id]?.machines : undefined
    return machines?.length ? machines.map((m) => ({ key: `${u.id}:${m.machine}`, user: u, machine: m })) : [{ key: u.id, user: u }]
  })
  const isOn = (r: Row) => (r.machine ? r.machine.online : !['offline', 'invisible'].includes(status(r.user.id)))
  const render = (r: Row) => {
    if (!r.machine) return row(r.user)
    const u = r.user
    return (
      <button key={r.key} className={`member${r.machine.online ? '' : ' away'}${opened === r.key ? ' open' : ''}`} onClick={(e) => profile(e, r.key, { user: u, machine: r.machine!.machine })}>
        <span className="member-avatar">
          <Avatar id={u.id} name={machineName(r.machine.machine)} size="panel" src={machineIcon(state.machine_icons, r.machine.machine, 'avatar')} />
          <i className={`presence ${r.machine.online ? 'online' : 'offline'}`} role="img" aria-label={r.machine.online ? 'online' : 'offline'} />
        </span>
        <span className="member-name">
          <span className="member-line">
            <b>{machineName(r.machine.machine)}</b>
            <span className="bot-tag">BOT</span>
          </span>
          {isTyping(u.id) ? <span className="member-note">working here</span> : r.machine.activity && <span className="member-note">{r.machine.activity}</span>}
        </span>
      </button>
    )
  }
  const offline = rows.filter((r) => !isOn(r))
  // As Discord: a role shown separately heads the online people whose highest such role it is;
  // everyone else online follows under Online. Machines stay with Online.
  const here = all.find((c) => c.id === channelId)
  const groupOf = (r: Row) => (r.machine ? undefined : rolesOf(state, here, r.user.id).find((role) => role.hoist))
  const grouped = rows.filter(isOn).map((r) => ({ r, role: groupOf(r) }))
  const hoisted = [...new Map(grouped.flatMap((g) => (g.role ? [[g.role.id, g.role] as const] : []))).values()].sort((a, b) => b.position - a.position)
  const online = grouped.filter((g) => !g.role).map((g) => g.r)
  return (
    <Panel title="Members" icon="members" kind="members" onClose={onClose}>
      <div className="panel-body">
        {hoisted.map((role) => {
          const held = grouped.filter((g) => g.role?.id === role.id).map((g) => g.r)
          return (
            <Fragment key={role.id}>
              <div className="panel-section">
                {role.name} <span className="num">{held.length}</span>
              </div>
              {held.map(render)}
            </Fragment>
          )
        })}
        {(online.length > 0 || hoisted.length === 0) && (
          <div className="panel-section">
            Online <span className="num">{online.length}</span>
          </div>
        )}
        {online.map(render)}
        {offline.length > 0 && (
          <>
            <div className="panel-section">
              Offline <span className="num">{offline.length}</span>
            </div>
            {offline.map(render)}
          </>
        )}
      </div>
      {sheet && <Sheet spec={sheet} onClose={() => (setSheet(null), setOpened(null))} />}
    </Panel>
  )
}
