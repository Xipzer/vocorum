// Search, as Discord's: full screen on a phone with the field focused, scoped to where it was
// opened (a server: "Search in <server>"; a channel: an "in: #name" chip, × widens it to the
// server). Tabs under the field: a server's Recent, Members, Channels, Media, Pins, Links, Files;
// a channel's Members, Media, Pins, Threads, Links, Files. Recent keeps his past searches on this
// device, each with ×, and Clear all, then Suggested channels. Members and Channels narrow as he
// types and pick a from: or in: filter; Media, Pins, Links and Files are the hub's has: searches;
// any other tab with words shows the messages that match.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { below, Sheet, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { api, type Channel, type SearchResult } from './api.ts'
import { Avatar } from './Avatar.tsx'
import { Icon } from './icons.tsx'
import { kindOf } from './Media.tsx'
import { Empty, Panel, Snippet, useWhere, when, type Jump } from './Panels.tsx'
import { messageAuthorColor, peopleIn } from './scope.ts'
import { authorName, DM_GUILD, dmName, isDm, machineOf, store, THREAD_TYPES, useLasts, useStore } from './store.ts'
import { focusBack, focusNow } from './layers.ts'
import { plain } from './text.ts'
import { isPhone } from './viewport.ts'
import { snowflakeTime } from './thread-list.ts'

export type SearchScope = { guildId?: string | null; channelId?: string | null }
type Tab = 'recent' | 'members' | 'channels' | 'media' | 'pins' | 'threads' | 'links' | 'files'
const LABEL: Record<Tab, string> = { recent: 'Recent', members: 'Members', channels: 'Channels', media: 'Media', pins: 'Pins', threads: 'Threads', links: 'Links', files: 'Files' }
const SERVER_TABS: Tab[] = ['recent', 'members', 'channels', 'media', 'pins', 'links', 'files']
const CHANNEL_TABS: Tab[] = ['members', 'media', 'pins', 'threads', 'links', 'files']
const HAS: Partial<Record<Tab, string>> = { media: 'has:image', pins: 'has:pin', links: 'has:link', files: 'has:file' }
// A hub with search-media knows videos and keeps Files to the other files, as Discord's tabs.
const hasOf = (tab: Tab, media: boolean) => (tab === 'media' && media ? 'has:media' : HAS[tab])
const PREVIEW = 6

// Past searches, newest first, on this device only.
const RECENT_KEY = 'recent-searches'
const RECENT_MAX = 20
export const recentSearches = {
  list: (): string[] => {
    try {
      const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  },
  save(list: string[]) {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX)))
  },
  add(q: string) {
    const t = q.trim()
    if (t) this.save([t, ...this.list().filter((x) => x !== t)])
  },
}

function active(iso: number) {
  const days = Math.floor((Date.now() - iso) / 86_400_000)
  if (days < 1) return 'Active today'
  if (days < 30) return `Active ${days} ${days === 1 ? 'day' : 'days'} ago`
  const months = Math.floor(days / 30)
  if (months < 12) return `Active ${months} ${months === 1 ? 'month' : 'months'} ago`
  const years = Math.floor(days / 365)
  return `Active ${years} ${years === 1 ? 'year' : 'years'} ago`
}

export function SearchPanel({ onClose, onJump, onOpen, initial = '', scope = {} }: { onClose: () => void; onJump: Jump; onOpen?: (id: string) => void; initial?: string; scope?: SearchScope }) {
  const state = useStore((d) => d.state)
  const lasts = useLasts()
  const where = useWhere()
  const [inChannel, setInChannel] = useState<string | null>(scope.channelId ?? null)
  const channel = inChannel ? (store.channel(inChannel) ?? null) : null
  // A direct message is its own place: the field names the person, as Discord's "Search in @name".
  const dm = channel ? isDm(channel) : false
  const guildId = scope.guildId && scope.guildId !== DM_GUILD ? scope.guildId : null
  const guildName = guildId ? (store.guilds().find((g) => g.id === guildId)?.name ?? (state?.guild.id === guildId ? state.guild.name : null)) : null
  const tabs = channel ? CHANNEL_TABS : SERVER_TABS
  const [tab, setTab] = useState<Tab>(tabs[0]!)
  // On a computer, as Discord's: the header's search field is the one typed in, and the panel holds
  // the results. Where there is no header field (no chat open), the panel keeps it.
  const [slot, setSlot] = useState<Element | null>(null)
  useLayoutEffect(() => {
    if (!isPhone()) setSlot(document.querySelector('section.chat .header-search'))
  }, [])
  useEffect(() => {
    if (!tabs.includes(tab)) setTab(tabs[0]!)
  }, [channel?.id])
  const [q, setQ] = useState(initial)
  const [recent, setRecent] = useState(recentSearches.list)
  const [order, setOrder] = useState<'newest' | 'oldest'>('newest')
  const [results, setResults] = useState<SearchResult[]>([])
  const [total, setTotal] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const seq = useRef(0)
  const [retries, setRetries] = useState(0)
  const text = q.trim()

  // The server's channels, readable ones with messages, the most recently active first.
  const guildChannels = useMemo(
    () =>
      (state?.channels ?? [])
        .filter((c) => (!guildId || c.guild_id === guildId) && c.guild_id !== DM_GUILD && (c.type === 0 || c.type === 5 || c.type === 15))
        .sort((a, b) => Number(BigInt(lasts[b.id] ?? '0') - BigInt(lasts[a.id] ?? '0'))),
    [state?.channels, guildId, lasts],
  )
  const people = useMemo(() => (state ? peopleIn(state, channel ?? guildChannels[0]) : []), [state, channel, guildChannels])
  const threads = useMemo(() => (channel ? (state?.threads ?? []).filter((t) => t.parent_id === channel.id && THREAD_TYPES.has(t.type)) : []), [state?.threads, channel])
  const like = (s: string) => !text || s.toLowerCase().includes(text.toLowerCase())
  const matchedPeople = people.filter((u) => like(`${u.global_name ?? ''} ${u.username}`))

  // What goes to the hub: his words, the tab's has:, and where: the channel, else the server's
  // channels (and their threads), else everything he can see (Ctrl+Shift+F).
  const mediaFeature = useStore((d) => d.state?.features?.includes('search-media') === true)
  const scoped = (words: string, on: Tab = tab) => {
    const where = channel ? [`in:${channel.id}`] : guildId ? guildChannels.map((c) => `in:${c.id}`) : []
    return [words, hasOf(on, mediaFeature), ...where].filter(Boolean).join(' ')
  }
  // The filter being typed (its key and what follows), for its suggestions.
  const typing = /(?:^|\s)(from|in|has|mentions|pinned|during|before|after):(\S*)$/i.exec(q)
  // Words search messages on every tab (Members and Channels list their matches above them); a
  // filter with nothing after its colon yet waits for its value.
  const searching = !(typing && !typing[2]) && (Boolean(HAS[tab]) || Boolean(text))
  const words = text.replace(/(^|\s)pinned:true(?=\s|$)/gi, '$1has:pin')
  const query = searching ? scoped(words) : ''

  // The field takes focus as search opens, and gives it back to what had it as search goes (the
  // layers' one rule): Escape from a search started in the message box types there again.
  const [opener] = useState(focusNow)
  useEffect(() => () => focusBack(opener), [opener])
  useEffect(() => input.current?.focus(), [slot])
  useEffect(() => {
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
  }, [query, order, retries])

  // Recent, with nothing typed: the newest pictures and videos here, as Discord's Photos & Media.
  const previewQuery = tab === 'recent' && !text ? scoped('', 'media') : ''
  const [preview, setPreview] = useState<SearchResult[]>([])
  useEffect(() => {
    if (!previewQuery) return
    let live = true
    api.search(previewQuery, 0, 'newest').then((page) => live && setPreview(page.results), () => {})
    return () => void (live = false)
  }, [previewQuery])

  // Suggestions for the filter being typed: people, channels, what a message has, days.
  const day = (back: number) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10)
  // A person (from:, mentions:) carries their id for the avatar, as Discord's rows: picture, display name, username.
  const suggestions: Array<{ value: string; label: string; hint?: string; user?: string }> = (() => {
    if (!typing) return []
    const [, key, part] = typing as unknown as [string, string, string]
    const like = (s: string) => s.toLowerCase().includes(part.toLowerCase())
    switch (key.toLowerCase()) {
      case 'from':
        return people.filter((u) => like(`${u.global_name ?? ''} ${u.username}`)).slice(0, 8).map((u) => ({ value: u.username, label: u.global_name ?? u.username, hint: u.username, user: u.id }))
      case 'in':
        return guildChannels.filter((c) => like(c.name ?? '')).slice(0, 8).map((c) => ({ value: c.name ?? c.id, label: `#${plain(c.name ?? '')}` }))
      case 'has':
        return (mediaFeature ? ['link', 'file', 'image', 'video', 'media', 'pin'] : ['link', 'file', 'image', 'pin']).filter(like).map((v) => ({ value: v, label: v }))
      case 'mentions':
        return [{ value: 'me', label: 'me' }]
      case 'pinned':
        return [{ value: 'true', label: 'true', hint: 'pinned messages' }]
      default:
        return [{ value: day(0), label: 'today', hint: day(0) }, { value: day(1), label: 'yesterday', hint: day(1) }, { value: day(7), label: 'a week ago', hint: day(7) }].filter((d) => like(d.hint) || like(d.label))
    }
  })()
  const takeSuggestion = (value: string) => {
    setQ(q.replace(/(\S*)$/, (token) => `${token.slice(0, token.indexOf(':') + 1)}${value} `))
    input.current?.focus()
  }
  // The filters as a sheet (the button in the field), each starting its key in the field.
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const addKey = (key: string) => {
    setQ((v) => `${v.trimEnd() ? `${v.trimEnd()} ` : ''}${key}`)
    input.current?.focus()
  }
  const FILTERS: Array<[string, string]> = [['From a member', 'from:'], ['In a channel', 'in:'], ['Has a link, file or image', 'has:'], ['Mentions me', 'mentions:me '], ['Pinned', 'pinned:true '], ['During a day', 'during:'], ['Before a day', 'before:'], ['After a day', 'after:']]
  const filters = (at: SheetAt) =>
    setSheet({ at, title: 'Search options', groups: [FILTERS.map(([label, key]) => ({ label, run: () => addKey(key) }))] })
  const retry = () => setRetries((n) => n + 1)

  const more = async () => {
    setBusy(true)
    const page = await api.search(query, results.length, order).catch(() => null)
    setBusy(false)
    if (page) setResults([...results, ...page.results])
  }
  const remember = (s = text) => {
    recentSearches.add(s)
    setRecent(recentSearches.list())
  }
  const forget = (s: string | null) => {
    recentSearches.save(s === null ? [] : recent.filter((x) => x !== s))
    setRecent(recentSearches.list())
  }
  // A picked person or channel narrows the words: from:<name> or the channel's own scope.
  const addFilter = (token: string) => {
    setQ(`${token} `)
    input.current?.focus()
  }

  const userName = (raw: string) => {
    const user = state?.users.find((u) => u.id === (state.user_aliases?.[raw] ?? raw))
    return user ? (user.global_name ?? user.username) : null
  }
  const channelName = (id: string) => (state?.channels.find((c) => c.id === id) ?? state?.threads.find((c) => c.id === id))?.name ?? null
  const author = (r: SearchResult) => authorName(state?.machine_bots, r.message.author, machineOf(state, store.channel(r.channel.id) ?? ({ ...r.channel, name: r.channel.name ?? undefined } as Channel)))
  const open = (r: SearchResult) => {
    remember(q.trim() || undefined)
    onJump(r.channel.id, r.message.id)
  }

  const field = (
    <label className="search search-page-field">
      <Icon name="search" size={18} />
      {channel && !dm && (
        <span className="search-chip">
          <span>in:</span>
          <span className="search-chip-name">{where({ id: channel.id, name: channel.name ?? null, type: channel.type, parent_id: channel.parent_id ?? null })}</span>
          <button className="icon-button" onClick={() => setInChannel(null)} aria-label="Search the whole server" title="Search the whole server">
            <Icon name="close" size={14} />
          </button>
        </span>
      )}
      <input
        ref={input}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') remember()
          if (e.key === 'Backspace' && !q && channel && !dm) setInChannel(null)
        }}
        placeholder={dm ? `Search in @${dmName(channel!, state?.me.id ?? '')}` : channel ? 'Search' : guildName ? `Search in ${guildName}` : 'Search messages'}
        aria-label="Search messages"
        enterKeyHint="search"
      />
      {busy && <i className="search-spinner" role="status" aria-label="Searching" />}
      {q ? (
        <button className="icon-button" onClick={() => setQ('')} aria-label="Clear search">
          <Icon name="close" size={16} />
        </button>
      ) : slot ? (
        <button className="icon-button" onClick={onClose} aria-label="Close search">
          <Icon name="close" size={16} />
        </button>
      ) : null}
      <button className="icon-button" onClick={(e) => filters(below(e.currentTarget, 'end'))} aria-label="Search options" title="Search options">
        <Icon name="filter" size={18} />
      </button>
    </label>
  )

  const tiles = (rs: SearchResult[]) => rs.flatMap((r) => (r.message.attachments ?? []).filter((a) => kindOf(a) === 'image' || kindOf(a) === 'video').map((a) => ({ a, r })))
  const media = tab === 'media' ? tiles(results) : []
  const previewTiles = tiles(preview).slice(0, PREVIEW)
  const grid = (items: ReturnType<typeof tiles>) => (
    <div className="search-media">
      {items.map(({ a, r }) => (
        <button key={a.id} className="search-media-tile" onClick={() => open(r)} aria-label={`${a.filename}, from ${author(r)}`}>
          {kindOf(a) === 'video' ? <video src={a.url} muted preload="metadata" /> : <img src={a.proxy_url ?? a.url} alt={a.description ?? a.filename} loading="lazy" />}
        </button>
      ))}
    </div>
  )
  const suggested = guildChannels.filter((c) => lasts[c.id]).slice(0, 3)

  return (
    <Panel title={slot ? null : field} kind="search" onClose={onClose}>
      {slot && createPortal(field, slot)}
      <div className="search-tabs" role="tablist" aria-label="Search in">
        {tabs.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={`search-tab${tab === t ? ' on' : ''}`} onClick={() => setTab(t)}>
            {LABEL[t]}
          </button>
        ))}
      </div>
      <div className="panel-body search-body">
        {error && (
          <div className="error panel-pad search-error">
            <span>{error}</span>
            <button className="button" onClick={retry}>
              Retry
            </button>
          </div>
        )}
        {typing && suggestions.length > 0 && (
          <div className="search-suggest" role="listbox" aria-label="Search options">
            <div className="search-head">{`${typing[1]!.toLowerCase()}:`}</div>
            {suggestions.map((s) => (
              <button key={s.value} role="option" aria-selected={false} className={`search-place${s.user ? ' search-person' : ''}`} onClick={() => takeSuggestion(s.value)}>
                {s.user && <Avatar id={s.user} name={s.label} size="inline" />}
                <span>
                  <b>{s.label}</b>
                  {s.hint && <span className="search-sub">{s.hint}</span>}
                </span>
              </button>
            ))}
          </div>
        )}
        {tab === 'recent' && !text && (
          <>
            {recent.length > 0 && (
              <>
                <div className="search-head">
                  <span>Recent</span>
                  <button className="link-button" onClick={() => forget(null)}>
                    Clear all
                  </button>
                </div>
                {recent.map((s) => (
                  <div key={s} className="search-recent">
                    <button className="search-recent-text" onClick={() => setQ(s)}>
                      <Icon name="clock" size={18} />
                      <span>{s}</span>
                    </button>
                    <button className="icon-button" onClick={() => forget(s)} aria-label={`Remove ${s}`} title="Remove">
                      <Icon name="close" size={16} />
                    </button>
                  </div>
                ))}
              </>
            )}
            {suggested.length > 0 && <div className="search-head">Suggested</div>}
            {suggested.map((c) => (
              <button key={c.id} className="search-place" onClick={() => setInChannel(c.id)}>
                <Icon name="hash" size={22} />
                <span>
                  <b>{plain(c.name ?? '')}</b>
                  <span className="search-sub">{active(snowflakeTime(lasts[c.id]!))}</span>
                </span>
              </button>
            ))}
            {previewTiles.length > 0 && (
              <>
                <div className="search-head">
                  <span>Photos & Media</span>
                  <button className="link-button" onClick={() => setTab('media')}>
                    View all
                  </button>
                </div>
                {grid(previewTiles)}
              </>
            )}
          </>
        )}
        {/* A group with nothing in it is not shown, its heading neither (as Discord's). */}
        {tab === 'members' && matchedPeople.length > 0 && (
          <>
            <div className="search-head">{`Members — ${matchedPeople.length}`}</div>
            {matchedPeople
              .slice(0, text ? 5 : 100)
              .map((u) => (
                <button key={u.id} className="search-place" onClick={() => addFilter(`from:${u.username}`)}>
                  <Avatar id={u.id} name={u.global_name ?? u.username} size="panel" />
                  <span>
                    <b>{u.global_name ?? u.username}</b>
                    {u.global_name && u.global_name.toLowerCase() !== u.username.toLowerCase() && <span className="search-sub">{u.username}</span>}
                  </span>
                </button>
              ))}
          </>
        )}
        {tab === 'channels' && (
          <>
            {guildChannels
              .filter((c) => like(c.name ?? ''))
              .slice(0, text ? 5 : undefined)
              .map((c) => (
                <button key={c.id} className="search-place" onClick={() => (setInChannel(c.id), setQ(''))}>
                  <Icon name="hash" size={22} />
                  <span>
                    <b>{plain(c.name ?? '')}</b>
                    {lasts[c.id] && <span className="search-sub">{active(snowflakeTime(lasts[c.id]!))}</span>}
                  </span>
                </button>
              ))}
          </>
        )}
        {tab === 'threads' && !text && (
          <>
            {threads.length === 0 && <Empty icon="thread" title="No threads">Threads in this channel show here.</Empty>}
            {threads.map((t) => (
              <button key={t.id} className="search-place" onClick={() => onOpen?.(t.id)}>
                <Icon name="thread" size={20} />
                <span>
                  <b>{plain(t.name ?? '')}</b>
                  {lasts[t.id] && <span className="search-sub">{active(snowflakeTime(lasts[t.id]!))}</span>}
                </span>
              </button>
            ))}
          </>
        )}
        {searching && (
          <>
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
            {tab === 'media' ? (
              grid(media)
            ) : (
              results.map((r) => (
                <button key={r.message.id} className="result" onClick={() => open(r)}>
                  <span className="result-where">{where(r.channel)}</span>
                  <span className="result-head">
                    <Avatar id={r.message.author.id} name={author(r)} size="inline" />
                    <b style={{ color: messageAuthorColor(state, store.channel(r.channel.id), r.message.author) }}>{author(r)}</b>
                    <span className="num">{when(r.message.timestamp)}</span>
                  </span>
                  <Snippet text={r.snippet ?? plain(r.message.content, userName, channelName).slice(0, 200)} userName={userName} channelName={channelName} />
                </button>
              ))
            )}
            {total !== null && results.length < total && (
              <button className="button more" disabled={busy} onClick={() => void more()}>
                Load more
              </button>
            )}
            {total === 0 && !busy && <Empty icon="search" title="No results">Try fewer words or another tab.</Empty>}
          </>
        )}
      </div>
      {sheet && <Sheet spec={sheet} onClose={() => setSheet(null)} />}
    </Panel>
  )
}
