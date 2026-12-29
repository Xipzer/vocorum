// Search, as Discord's: full screen on a phone with the field focused, scoped to where it was
// opened (a server: "Search in <server>"; a channel: an "in: #name" chip, × widens it to the
// server). On an iPad it is a whole page as there, however it was opened (Panels.tsx panelForm).
// Tabs under the field: a server's Recent, Members, Channels, Media, Pins, Links, Files; a channel's
// Members, Media, Pins, Threads, Links, Files (no Threads in a thread; a computer's have Recent before them). Once he
// types, Messages (n) comes first and is chosen. Recent, where a server's Search opens as Discord's does, keeps his past
// searches on this device, each with ×, and Clear all, then the Suggested channels and threads and the newest Photos &
// Media. Members and Channels narrow as he types and pick a from: or in: filter; a thread among the channels opens.
// Media, Pins, Links and Files are the hub's has: searches.

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { below, Sheet, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { writtenAt } from './per-message.ts'
import { ApiError, type Channel, type SearchOrder, type SearchResult, type SearchWithin, type User } from './api.ts'
import { can, channelIcon, P } from './perms.ts'
import { AuthorAvatar, Avatar } from './Avatar.tsx'
import { BotTag } from './BotTag.tsx'
import { Icon } from './icons.tsx'
import { HoldRow } from './HoldRow.tsx'
import { TextRow, wordsOf } from './copy-menu.tsx'
import { CHANNEL_TABS as CHANNEL_ORDER, EMPTY, FileRows, hasOf as findsHas, LinkRows, MediaGrid, ResultPages, SearchPaging, tilesOf, useFinds, useMediaSearch, useResultAuthor } from './Finds.tsx'
import { SearchFilters, filterValue, hasSearchWords, searchPlaces, searchWords } from './SearchFilters.tsx'
import { Empty } from './Empty.tsx'
import { byMemberName, memberGroup, memberName, memberStatus, Panel, Snippet, RosterNote, useThreadRoster, UNKNOWN_SIDES, useWhere, withMachines, type Jump, type MemberRow } from './Panels.tsx'
import { PanelTabs, revealTab } from './PanelTabs.tsx'
import { STATUS_TEXT } from './Status.tsx'
import { messageAuthorColor, peopleIn } from './scope.ts'
import { parentName } from './guests/frames.ts'
import { byId, DM_GUILD, dmName, firstPageIn, grantGuard, grantOf, isDm, nameOfUser, store, THREAD_TYPES, useGrant, useLasts, useMachineName, usePresences, useSearchState, useStore } from './store.ts'
import { called, titled } from './thread-names.ts'
import { found as named } from '../../src/finder.ts'
import { focusBack, focusNow } from './layers.ts'
import { listedFiles, shownFileName } from './spoiler-file.ts'
import { displayName, fromTime, handleOf, messageWords, numberText, plain } from './text.ts'
import { dayKey } from './time-format.ts'
import { useTimes } from './day-turn.ts'
import { useDesktop } from './viewport.ts'
import { listen } from './perf.ts'
import { snowflakeTime } from './thread-list.ts'
import { keepPlace, takePlace } from './list-place.ts'
import { useLineGlide } from './line-glide.ts'
import { restTop, useRowsGlide } from './rows-glide.ts'
import { inSentence, sideBySide } from './direction.ts'
import { cutTo } from '../../src/signs.ts'
import { asTyped } from '../../src/letters.ts'

export type SearchScope = { guildId?: string | null; channelId?: string | null }
type Tab = 'messages' | 'recent' | 'members' | 'channels' | 'media' | 'pins' | 'threads' | 'links' | 'files'
/** What finds what somebody wrote. A friend with a Vocorum of their own goes by the name he sees. */
const writerValue = (u: User) => handleOf(u) ?? displayName(u)
const LABEL: Record<Tab, string> = { messages: 'Messages', recent: 'Recent', members: 'Members', channels: 'Channels', media: 'Media', pins: 'Pins', threads: 'Threads', links: 'Links', files: 'Files' }
// A channel's tabs are its page's, in its page's order (CHANNEL_TABS); a server's are the same with
// its channels after its members, its threads among them. It opens on Recent, as Discord's Search does; with
// words typed, Messages takes its place (with its count) and is chosen. Recent is only for no words.
const CHANNEL_TABS: Tab[] = ['recent', ...CHANNEL_ORDER]
// Discord's iPhone and iPad open a channel's Search on its Members, with no Recent.
const TOUCH_CHANNEL_TABS: Tab[] = [...CHANNEL_ORDER]
const SERVER_TABS: Tab[] = ['recent', ...CHANNEL_ORDER.flatMap((t): Tab[] => (t === 'threads' ? [] : t === 'members' ? ['members', 'channels'] : [t]))]
const CHANNEL_TYPED: Tab[] = ['messages', ...CHANNEL_ORDER]
const SERVER_TYPED: Tab[] = ['messages', ...SERVER_TABS.filter((t) => t !== 'recent')]
const HAS: Partial<Record<Tab, string>> = { media: 'has:image', pins: 'has:pin', links: 'has:link', files: 'has:file' }
// Media, Links and Files ask what a channel page's tabs ask (Finds.tsx).
const hasOf = (tab: Tab, media: boolean) => (tab === 'media' || tab === 'links' || tab === 'files' ? findsHas(tab, media) : HAS[tab])
const PREVIEW = 6
const SORT = { newest: 'Newest', oldest: 'Oldest', relevance: 'Most Relevant' } as const

// Past searches, newest first, on this device only.
// Unscoped entries from older versions have no verifiable owner.
import { navigationViewer } from './navigation-viewer.ts'
import { FormError } from './ErrorNote.tsx'
import { because } from './failure.ts'
import { hubNow } from './hub-clock.ts'
import { Outlines } from './Outlines.tsx'
import { WaitLine } from './WaitRing.tsx'
import { when } from './time-format.ts'
import { FINDS } from './keyboard-asks.ts'
const recentKey = () => {
  const state = store.data.state
  return state && `recent-searches:${navigationViewer(state)}`
}
const RECENT_MAX = 20
export const recentSearches = {
  list: (): string[] => {
    try {
      const key = recentKey()
      if (!key) return []
      const v = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  },
  save(list: string[]) {
    const key = recentKey()
    if (key) localStorage.setItem(key, JSON.stringify(list.slice(0, RECENT_MAX)))
  },
  add(q: string) {
    const t = q.trim()
    if (t) this.save([t, ...this.list().filter((x) => x !== t)])
  },
}

function active(iso: number) {
  const minutes = Math.floor((hubNow() - iso) / 60_000), days = Math.floor(minutes / 1440)
  if (minutes < 1) return 'Active just now'
  if (minutes < 60) return `Active ${minutes}m ago`
  if (days < 1) return `Active ${Math.floor(minutes / 60)}h ago`
  if (days < 30) return `Active ${days} ${days === 1 ? 'day' : 'days'} ago`
  const months = Math.floor(days / 30)
  if (months < 12) return `Active ${months} ${months === 1 ? 'month' : 'months'} ago`
  const years = Math.floor(days / 365)
  return `Active ${years} ${years === 1 ? 'year' : 'years'} ago`
}

type ResultPlace = { id: string; y: number; top: number; focused: boolean; parked?: boolean; restored?: number; through?: number; loaded?: number }
// A phone jump unmounts Search. Keep only the intent and coordinates for
// one return to this route and grant. The results stand as they were (Finds.tsx kept) while they are read anew.
// One row for each author: a bot with more than one machine row becomes the bot itself.
function byAuthor(rows: MemberRow[]): MemberRow[] {
  const count = new Map<string, number>()
  for (const r of rows) count.set(r.user.id, (count.get(r.user.id) ?? 0) + 1)
  const seen = new Set<string>()
  return rows.flatMap((r) => {
    if ((count.get(r.user.id) ?? 0) < 2) return [r]
    if (seen.has(r.user.id)) return []
    seen.add(r.user.id)
    return [{ key: r.user.id, user: r.user }]
  })
}

// What Search was showing when a result was opened, for Back to reopen it so (list-place.ts).
type SearchReturn = { from: string; scope: SearchScope; q: string; tab: Tab; sort: SearchOrder; inChannel: string | null; at: ResultPlace }

// What takes the in: chip off, on its × and where nothing in the channel matched.
const WIDEN = 'Search the whole server'

export function SearchPanel({ onClose, onJump, onOpen, initial = '', scope = {} }: { onClose: () => void; onJump: Jump; onOpen?: (id: string) => void; initial?: string; scope?: SearchScope }) {
  const [resume] = useState(() => {
    const r = takePlace<SearchReturn>('search')?.extra
    if (!initial && r && r.from === location.hash && r.scope.guildId === scope.guildId && r.scope.channelId === scope.channelId) return r
  })
  const state = useSearchState()
  const lasts = useLasts()
  const where = useWhere()
  const [inChannel, setInChannel] = useState<string | null>(resume ? resume.inChannel : scope.channelId ?? null)
  const channel = inChannel ? (store.channel(inChannel) ?? null) : null
  // A direct message is its own place: the field names the person, as Discord's "Search in @name".
  const dm = channel ? isDm(channel) : false
  // A desktop result can take the reader to another server without closing
  // this search. Only an explicit new search scope may redirect the query.
  const [origin] = useState(scope.guildId)
  const guildId = scope.guildId === null || !origin || origin === DM_GUILD ? null : origin
  const guildName = guildId ? (store.guilds().find((g) => g.id === guildId)?.name ?? (state?.guild.id === guildId ? state.guild.name : null)) : null
  const [q, setQ] = useState(resume?.q ?? initial)
  const text = q.trim()
  // The results and their field share a lifetime. A jump replaces the chat
  // header, and a narrow window can cover it with the results themselves.
  const desktop = useDesktop()
  const inThread = Boolean(channel && THREAD_TYPES.has(channel.type))
  const tabs = (text ? (channel ? CHANNEL_TYPED : SERVER_TYPED) : !channel ? SERVER_TABS : desktop ? CHANNEL_TABS : TOUCH_CHANNEL_TABS).filter((t) => t !== 'threads' || !(inThread || dm))
  // The tab he picked, while it is one of these; else Messages once he types, else the first. (The
  // first tab was chosen for him and kept as he typed: a channel's Members, its words' messages under it.)
  const [picked, setTab] = useState<Tab | null>(resume?.tab ?? null)
  const tab: Tab = picked && tabs.includes(picked) ? picked : tabs[0]!
  // The chosen tab is in view in its strip, also when the strip changed under it (revealTab).
  const strip = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { if (strip.current) revealTab(strip.current) }, [tab, tabs.join()])
  useLineGlide(strip, '.search-tab')
  const toolbar = useRef<HTMLDivElement>(null)
  useLineGlide(toolbar, 'button')
  const [history, setRecent] = useState(recentSearches.list)
  // A recent in: filter can itself name a private thread. Resolve every
  // directed term against this viewer's listed places, including on reload.
  const recent = useMemo(() => {
    if (tab !== 'recent' || !state) return []
    const places = [...state.channels, ...state.threads]
    return history.filter(s => searchPlaces(s).every(key => places.some(c => called(c, key))))
  }, [history, tab, state])
  const [sort, setSort] = useState<SearchOrder>(resume?.sort ?? 'newest')
  const [filtering, setFiltering] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const recalled = useRef<{ value: string; y: number; guildId: string | null } | null>(null)
  // A second shortcut can widen an existing channel search without losing its text.
  const entryScope = useRef({ channel: scope.channelId, guildId })
  useLayoutEffect(() => {
    if (scope.channelId !== entryScope.current.channel || guildId !== entryScope.current.guildId) setInChannel(scope.channelId ?? null)
    entryScope.current = { channel: scope.channelId, guildId }
  }, [scope.channelId, guildId])
  // A place picked inside Search can disappear independently of the chat.
  // Never reissue its words against a wider scope. Release it once cleared.
  useLayoutEffect(() => {
    if (inChannel && !channel && !q) setInChannel(null)
  }, [inChannel, channel, q])

  // The server's channels, readable ones with messages, the most recently active first.
  const guildChannels = useMemo(
    () =>
      (dm || (inChannel && !channel) ? [] : state?.channels ?? [])
        .filter((c) => (!guildId || c.guild_id === guildId) && c.guild_id !== DM_GUILD && (c.type === 0 || c.type === 5 || c.type === 15))
        .sort((a, b) => Number(BigInt(lasts[b.id] ?? '0') - BigInt(lasts[a.id] ?? '0'))),
    [state?.channels, guildId, lasts, dm, inChannel, channel],
  )
  // Its threads stand among its channels, as in Discord's Suggested and Channels, the most recently active first: the
  // open ones, and once he types the closed ones named so too.
  const guildPlaces = useMemo(() => {
    const own = new Set(guildChannels.map((c) => c.id))
    return [...guildChannels, ...(state?.threads ?? []).filter((t) => t.parent_id && own.has(t.parent_id) && THREAD_TYPES.has(t.type))]
      .sort((a, b) => Number(BigInt(lasts[b.id] ?? '0') - BigInt(lasts[a.id] ?? '0')))
  }, [guildChannels, state?.threads, lasts])
  // Activity can reorder the channel suggestions. It cannot choose which
  // server's members appear, or widen an empty/refreshing server to everyone.
  const people = useMemo(() => {
    if (!state) return []
    if (inChannel) {
      const listed = byId(state.channels, inChannel) ?? byId(state.threads, inChannel)
      return listed ? peopleIn(state, listed) : []
    }
    if (guildId) return guildChannels[0] ? peopleIn(state, guildChannels[0]) : []
    if (!state.members) return state.users
    const ids = new Set([state.me.id])
    const guilds = new Set(guildChannels.map(c => c.guild_id ?? state.guild.id))
    for (const id of guilds) for (const m of state.members[id] ?? []) ids.add(m.user_id)
    for (const dm of state.private_channels ?? []) for (const u of dm.recipients ?? []) ids.add(u.id)
    return state.users.filter(u => ids.has(u.id))
  }, [state, inChannel, guildId, guildChannels])
  const threads = useMemo(() => (channel ? (state?.threads ?? []).filter((t) => t.parent_id === channel.id && THREAD_TYPES.has(t.type)) : []), [state?.threads, channel])
  const matchedThreads = tab === 'threads' ? named(threads, text, (t) => titled(t)) : []
  const matchedPlaces = tab !== 'channels' && tab !== 'recent' ? [] : text ? named(guildPlaces, text, (c) => titled(c)) : guildPlaces.filter((c) => !c.thread_metadata?.archived)
  // Each person under the name every list gives them: a machine's own bot is that machine (memberName).
  // A pick filters by author (from:), so a bot shared by several machines is one row under its own
  // name: a row per machine would search every machine's messages under one machine's name.
  const presence = usePresences()
  const machineName = useMachineName()
  // A thread's members are who is in it, as its own page lists them; from: still offers everyone,
  // since who wrote here may have left.
  const left = Boolean(channel && state?.left_threads?.includes(channel.id))
  const { ids: roster, retry: readRoster } = useThreadRoster(inThread && tab === 'members' ? channel!.id : undefined, left)
  const matchedPeople = named((state ? byAuthor(withMachines(state, inThread ? people.filter(u => roster?.has(u.id)) : people, presence, inThread && channel ? channel : undefined)) : []).sort(byMemberName(machineName)), text, (r) => ({ names: [memberName(r, machineName), r.user.global_name, r.user.username] }))
  const memberCards = state && tab === 'members' && !desktop
    ? matchedPeople.slice(0, 100).map(r => ({ r, st: memberStatus(state, r, presence) }))
    : []

  // The place stays separate from the words: multiple explicit in: terms mean
  // any of those channels. Older hubs only understand the in: form.
  const mediaFeature = useMediaSearch()
  const tools = state?.features?.includes('search-tools') === true
  const rankable = desktop && tools && hasSearchWords(text)
  const order = sort === 'relevance' && !rankable ? 'newest' : sort
  const canScope = state?.features?.includes('search-scope')
  const within = useMemo<SearchWithin | undefined>(() => {
    if (!canScope) return
    if (inChannel) return { channel_id: inChannel }
    if (guildId) return { guild_id: guildId }
  }, [canScope, inChannel, guildId])
  // Activity reorders suggestions, but only membership changes a legacy
  // server query. No readable channels must never mean search everywhere.
  const legacy = useMemo(() => {
    if (canScope) return ''
    if (inChannel) return `in:${inChannel}`
    if (!guildId) return ''
    return guildChannels.map(c => `in:${c.id}`).sort().join(' ') || null
  }, [canScope, inChannel, guildId, guildChannels])
  const scoped = (words: string, on: Tab = tab) => legacy === null ? '' : [words, hasOf(on, mediaFeature), legacy].filter(Boolean).join(' ')
  // The filter being typed (its key and what follows), for its suggestions.
  const typing = /(?:^|\s)(from|in|has|mentions|pinned|during|before|after):("[^"]*|\S*)$/i.exec(q)
  // Words search messages on Messages, and narrow Media, Pins, Links and Files; Members, Channels and
  // Threads list what matches. A filter with nothing after its colon yet waits for its value.
  const searching = !(typing && !typing[2]) && (Boolean(HAS[tab]) || (tab === 'messages' && Boolean(text)))
  const words = searchWords(text)
  const query = searching ? scoped(words) : ''
  const cards = desktop && (tab === 'messages' || tab === 'pins')
  const found = useFinds(query, order, 250, within, cards && tools, true, tab, () => rememberResult())
  const { busy, error } = found
  const grant = useGrant(), granted = grantGuard()
  // The search response can predate a deletion, move or change of access.
  // Never borrow a title from a hit whose destination is no longer listed.
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set())
  const [denied, setDenied] = useState<ReadonlySet<string>>(() => new Set())
  const paging = useRef<{ visible: Set<string>; changed: boolean } | null>(null)
  useLayoutEffect(() => () => { paging.current = null }, [query, order, within, tab, grant])
  useLayoutEffect(() => setDenied(new Set()), [grant])
  useLayoutEffect(() => {
    const off = store.onEvent((type, data) => {
      // Its rows go with a chat: who stood on one is in the field again.
      if (type === 'CHANNEL_DELETE' || type === 'THREAD_DELETE') return rememberResult()
      const ids: string[] = type === 'MESSAGE_DELETE' ? [data.id] : type === 'MESSAGE_DELETE_BULK' ? data.ids : []
      if (!ids.length) return
      const pending = paging.current
      if (pending && ids.some(id => pending.visible.has(id))) pending.changed = true
      const focused = body.current?.querySelector<HTMLElement>('[data-result]:focus')?.dataset.result
      if (focused && ids.includes(focused)) input.current?.focus({ preventScroll: true })
      setGone(old => new Set([...old, ...ids]))
    })
    return () => void off()
  }, [])
  const destination = (r: SearchResult) => {
    const id = r.channel.id
    if (!state || id !== r.message.channel_id || gone.has(r.message.id) || denied.has(id)) return
    const c = byId(state.threads, id) ?? byId(state.channels, id)
    if (!c || !can(P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY, c)) return
    if (inChannel ? id !== inChannel && !(THREAD_TYPES.has(c.type) && c.parent_id === inChannel)
      : guildId && (c.guild_id ?? state.guild.id) !== guildId) return
    return c
  }
  // Offset pages can overlap when a newer hit arrives. Keep the first
  // object for each ID, but let the pager count every consumed wire row.
  const unique = useMemo(() => {
    const seen = new Set<string>()
    return found.results.filter(({ message }) => {
      if (seen.has(message.id)) return false
      seen.add(message.id)
      return true
    })
  }, [found.results])
  const results = unique.filter(destination)
  const total = legacy === null && searching ? 0 : found.total === null ? null : Math.max(0, found.total - (unique.length - results.length))
  const numbered = desktop && found.numbered
  const shape = tab === 'media' ? 'tile' : tab === 'links' || tab === 'files' ? 'find' : 'found'
  const resultPlace = useRef<ResultPlace | null>(null)
  // Focus parked in Search belongs to the old hit only until the reader
  // uses or leaves the field. Even a caret move or an edit that trims to
  // the same query counts. Keep the scroll anchor independently.
  const claimField = () => {
    const at = resultPlace.current
    if (at?.parked) at.focused = false
  }
  useLayoutEffect(() => {
    resultPlace.current = null
    const el = body.current
    if (!el) return
    el.scrollTop = 0
    if (tab !== 'recent') return
    const at = recalled.current
    recalled.current = null
    if (!at || at.guildId !== guildId) return
    const row = el.querySelectorAll('.search-recent-text')[recent.indexOf(at.value)]
    if (row) el.scrollTop = restTop(row) - el.getBoundingClientRect().top - at.y
  }, [query, order, within, tab, found.page])
  useLayoutEffect(() => {
    if (resume) resultPlace.current = { ...resume.at }
  }, [resume])
  // Messages' count on its tab, kept while another tab is looked at for the same words.
  const checking = useStore(d => Boolean(d.pendingAccess))
  const rememberResult = () => {
    const el = body.current
    if (!el) return
    const focused = el.querySelector<HTMLElement>('[data-result]:focus')
    if (!focused && !el.scrollTop) return
    const top = el.getBoundingClientRect().top
    const row = focused ?? Array.from(el.querySelectorAll<HTMLElement>('[data-result]')).find(r => r.getBoundingClientRect().bottom > top)
    if (row) resultPlace.current = { id: row.dataset.result!, y: restTop(row) - top, top: el.scrollTop, focused: !!focused }
  }
  const turnPage = async (load: () => Promise<void>) => {
    if (busy || paging.current) return
    const pending = { visible: new Set(results.map(r => r.message.id)), changed: false }
    paging.current = pending
    // The numbered controls unmount while loading. Keep typing in Search.
    if (document.activeElement?.closest('.search-pages, .search-error, .search-body .more')) input.current?.focus({ preventScroll: true })
    await load()
    if (paging.current !== pending) return
    paging.current = null
    if (!pending.changed || !granted()) return
    // A visible deletion invalidates this offset. Restart once for this
    // explicit page turn, never in response to the refresh itself.
    rememberResult()
    await found.go(0)
  }
  const pager = { ...found, go: (n: number) => turnPage(() => found.go(n)), more: () => turnPage(found.more) }
  useLayoutEffect(() => {
    // Read geometry before useFinds removes the old grant's rows. Keep
    // only the message ID, never the old result or its list index.
    let had = grantOf(store.data)
    const off = store.subscribe(() => {
      if (had === grantOf(store.data)) return
      had = grantOf(store.data)
      rememberResult()
    })
    return () => void off()
  }, [])
  // Discard the uncommitted picker, which may still name withdrawn choices.
  const offered = useRef(guildChannels)
  useLayoutEffect(() => {
    const withdrawn = offered.current.some(c => !byId(guildChannels, c.id))
    offered.current = guildChannels
    if (withdrawn) setFiltering(false)
  }, [guildChannels])
  useLayoutEffect(() => setFiltering(false), [grant])
  useLayoutEffect(() => {
    // The final hit on a numbered page can disappear while reading it.
    // Offset zero is terminal, including if no matches remain anywhere.
    if (found.page && !busy && !error && !results.length && !checking) {
      if (document.activeElement === document.body) input.current?.focus({ preventScroll: true })
      void found.go(0)
    }
  }, [found.page, busy, error, results.length, checking])
  useLayoutEffect(() => {
    const el = body.current, at = resultPlace.current
    if (!at || !el) return
    const row = el.querySelector<HTMLElement>(`[data-result="${CSS.escape(at.id)}"]`)
    if (!row && (busy || checking)) {
      // Results are absent while permissions settle. Typing must still go
      // to Search. A change to the query cancels this saved place above.
      if (at.focused && document.activeElement === document.body) {
        input.current?.focus({ preventScroll: true })
        at.parked = true
      }
      return
    }
    // Rebuild at most the range the reader had loaded. Stop on a short,
    // failed or non-advancing page; a different query clears this place.
    const loaded = found.results.length
    if (at.through && !error && loaded > (at.loaded ?? 0) && loaded < Math.min(at.through, found.total ?? 0)) {
      at.loaded = loaded
      void found.more()
      return
    }
    resultPlace.current = null
    if (at.focused && (document.activeElement === document.body || (at.parked && document.activeElement === input.current))) {
      (row ?? input.current)?.focus({ preventScroll: true })
    }
    if (!row) { el.scrollTop = at.top; return }
    if (at.restored !== undefined && el.scrollTop !== at.restored) return
    el.scrollTop += restTop(row) - el.getBoundingClientRect().top - at.y
    // What it held last stands before it is read anew, and fresh results can arrive before the directory supplies
    // full labels. Recheck their geometry once, unless the reader has moved in between.
    if (busy || checking) resultPlace.current = { ...at, restored: el.scrollTop }
  }, [results, busy, checking])
  const [counted, setCounted] = useState<{ query: string; within?: SearchWithin; grant: string; n: string } | null>(null)
  const messagesQuery = text ? scoped(words, 'messages') : ''
  const messagesCount = counted && counted.grant === grant && counted.query === messagesQuery && counted.within === within ? counted.n : null
  // While he types on, the tabs beside it keep the room of the last count.
  const countRoom = messagesCount ?? (tab === 'messages' && counted && counted.grant === grant ? counted.n : null)

  // The field takes focus as search opens, and gives it back to what had it as search goes (the
  // layers' one rule): Escape from a search started in the message box types there again.
  const [opener] = useState(focusNow)
  useEffect(() => () => focusBack(opener), [opener])
  useEffect(() => input.current?.focus(), [])
  useEffect(() => {
    if (total !== null && !found.held && query === messagesQuery) setCounted({ query, within, grant, n: `${numberText(total)}${found.capped ? '+' : ''}` })
  }, [query, messagesQuery, within, grant, total, found.capped, found.held])

  // Recent, with nothing typed: the newest pictures and videos here, as Discord's Photos & Media.
  const previewQuery = tab === 'recent' && !text ? scoped('', 'media') : ''
  const previewed = useFinds(previewQuery, 'newest', 0, within), preview = previewed.results.filter(destination)

  // Suggestions for the filter being typed: people, channels, what a message has, days.
  const day = (back: number) => { const d = new Date(); return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - back, 12)) }
  // A person (from:, mentions:) carries their id for the avatar, as Discord's rows: picture, display name, username.
  const suggestions: Array<{ value: string; label: string; hint?: string; user?: string }> = (() => {
    if (!typing) return []
    const [, key, raw] = typing as unknown as [string, string, string]
    const part = raw.replace(/^"|"$/g, '')
    const like = (s: string) => asTyped(s).includes(asTyped(part))
    switch (key.toLowerCase()) {
      case 'from':
        return named(people, part, (u) => ({ names: [u.global_name, u.username] })).slice(0, 8).map((u) => ({ value: writerValue(u), label: u.global_name ?? u.username, hint: handleOf(u), user: u.id }))
      case 'in': {
        const channels = named(guildChannels, part, (c) => ({ names: [c.name] })).slice(0, 8).map(c => ({ value: c.name ?? c.id, label: `#${plain(c.name ?? '')}` }))
        if (!part || !state || dm || channels.length === 8) return channels
        const options = named(state.threads.filter(t => (!guildId || t.guild_id === guildId) &&
          (!inChannel || t.parent_id === inChannel || t.id === inChannel)), part, (t) => titled(t))
        // A name can also select a channel or another thread's earlier
        // title. Only use the ID when a readable literal cannot pin the choice.
        const places = [...state.channels, ...state.threads]
        return [...channels, ...options.slice(0, 8 - channels.length).map(t => {
          const name = t.name ?? '', key = name.toLowerCase()
          const unique = name && !/^#|"/.test(name) && !places.some(c => c.id !== t.id && called(c, key))
          const parent = parentName(state, t)
          const server = !guildId && store.guilds().find(g => g.id === t.guild_id)?.name
          return { value: unique ? name : t.id, label: plain(name), hint: sideBySide([parent, server]) }
        })]
      }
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
  // A filter searches messages, not the names in the picker it came from.
  // Media, Links, Files and Pins already show filtered messages.
  const applyFilter = (value: string) => {
    if (tab === 'members' || tab === 'channels' || tab === 'threads') setTab('messages')
    setQ(value)
    input.current?.focus()
  }
  const takeSuggestion = (value: string) => {
    if (typing) applyFilter(`${q.slice(0, q.length - typing[2]!.length)}${filterValue(value)} `)
  }
  // The filters as a sheet (the button in the field), each starting its key in the field.
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const addKey = (key: string) => applyFilter(`${q.trimEnd() ? `${q.trimEnd()} ` : ''}${key}`)
  const FILTERS: Array<[string, string]> = [['From a member', 'from:'], ['In a channel', 'in:'], ['Has a link, file or image', 'has:'], ['Mentions me', 'mentions:me '], ['Pinned', 'pinned:true '], ['During a day', 'during:'], ['Before a day', 'before:'], ['After a day', 'after:']]
  const filters = (at: SheetAt) =>
    setSheet({ at, title: 'Search options', groups: [FILTERS.map(([label, key]) => ({ label, run: () => addKey(key) }))] })
  const sortMenu = (at: SheetAt) => {
    const orders: SearchOrder[] = rankable ? ['newest', 'oldest', 'relevance'] : ['newest', 'oldest']
    setSheet({ at, title: 'Sort', groups: [orders.map(o => ({ label: SORT[o], radio: true, checked: o === order, run: () => setSort(o) }))] })
  }
  const remember = (s = text) => {
    recentSearches.add(s)
    setRecent(recentSearches.list())
  }
  const forget = (s: string | null) => {
    const was = recentSearches.list()
    recentSearches.save(s === null ? [] : was.filter((x) => x !== s))
    store.offerBack(s === null ? 'Search history cleared' : 'Removed from Search History', async () => {
      // What he searched since stays on top.
      recentSearches.save([...recentSearches.list().filter((x) => !was.includes(x)), ...was])
      setRecent(recentSearches.list())
    }, 'Your searches are not back.')
    setRecent(recentSearches.list())
    input.current?.focus({ preventScroll: true })
  }

  // From the state Search may show: a chat whose access is being checked again has no name here.
  const channelName = (id: string) => (state?.channels.find((c) => c.id === id) ?? state?.threads.find((c) => c.id === id))?.name ?? null
  const author = useResultAuthor()
  // A cold jump belongs to the search until the first page is ready. Reuse
  // the reader's cache without selecting the channel or marking it read.
  const [opening, setOpening] = useState<{ hit: SearchResult; from: string; ready: boolean } | null>(null)
  const [retry, setRetry] = useState<SearchResult | null>(null)
  // By its message: the list he picked it in may be read anew while its chat is.
  const opens = (r: SearchResult) => r.message.id === opening?.hit.message.id
  const request = useRef(0)
  const page = useStore(d => opening ? d.messages[opening.hit.channel.id] : undefined)
  useLayoutEffect(() => {
    const off = store.onEvent((type, data) => {
      if (type !== 'MESSAGE_UPDATE' || !query || !granted()) return
      const hit = results.find(r => r.message.id === data.id)
      if (!hit) return
      // Even a matching edit needs a fresh snippet and ranking. An old
      // jump must not open a row that has since stopped matching.
      request.current++
      setOpening(null)
      setRetry(null)
      rememberResult()
      if (resultPlace.current && !found.offset) resultPlace.current.through = found.results.length
      paging.current = null
      void found.go(found.page)
    })
    return () => void off()
  }, [query, grant, results])
  useLayoutEffect(() => {
    const cancel = () => {
      request.current++
      setOpening(null)
      setRetry(null)
    }
    cancel()
    window.addEventListener('hashchange', cancel)
    return () => { window.removeEventListener('hashchange', cancel); request.current++ }
  }, [q, tab, order, within, found.page, grant])
  const open = (r: SearchResult) => {
    if (!destination(r) || !granted() || opens(r)) return
    const mine = ++request.current, from = location.hash
    setRetry(null)
    const id = r.channel.id
    const existing = store.data.messages[id]
    const ready = firstPageIn(existing) && !existing.staleFrom
    setOpening({ hit: r, from, ready })
    if (ready) return
    const read = store.loadMessages(id, { refresh: !!existing?.initialFailed, inPlace: true })
    store.windowAhead(id, r.message.id)
    void read.then(() => {
      if (mine === request.current) setOpening({ hit: r, from, ready: true })
      else store.dropAhead(id, r.message.id)
    }, e => {
      store.dropAhead(id, r.message.id)
      if (mine !== request.current || !granted()) return
      setOpening(null)
      if (e instanceof ApiError && [401, 403, 404].includes(e.status)) {
        setDenied(old => new Set(old).add(id))
        store.fail(because('Could not open that message.', e))
      } else setRetry(r)
    })
  }
  useLayoutEffect(() => {
    if (!opening) return
    const { hit, from, ready } = opening
    const valid = from === location.hash && destination(hit) && (results.some(opens) || preview.some(opens))
    if (valid && !ready) return
    if (valid && (!page || page.loading || page.initialPending)) return
    request.current++
    setOpening(null)
    if (!valid || !granted()) return store.dropAhead(hit.channel.id, hit.message.id)
    if (page?.initialFailed || page?.staleFrom) return setRetry(hit)
    if (!page?.hasMore && !page?.list.some(m => m.id === hit.message.id && m.channel_id === hit.channel.id)) {
      setGone(old => new Set(old).add(hit.message.id))
      store.fail('Could not open that message. It is no longer there.')
      return
    }
    remember(q.trim() || undefined)
    const el = body.current, row = el?.querySelector<HTMLElement>(`[data-result="${CSS.escape(hit.message.id)}"]`)
    if (el && row && q) {
      keepPlace<SearchReturn>('search', el, row, hit.message.id, { from, scope, q, tab, sort, inChannel,
        at: { id: hit.message.id, y: restTop(row) - el.getBoundingClientRect().top,
          top: el.scrollTop, focused: true, parked: true, through: found.results.length } })
    }
    onJump(hit.channel.id, hit.message.id)
  }, [opening, page, results, preview, grant])

  // The field is one line that scrolls sideways, as Discord's: the in: chip is its start and goes off
  // to the left as he types, so the caret and his last words always show. The input is as wide as
  // what it holds (its placeholder when empty), so the line scrolls rather than the input in it.
  const line = useRef<HTMLSpanElement>(null)
  const glides = useLineGlide(line, '.search-chip, input')
  useRowsGlide(body, `${tab}:${query}`)
  const measure = useRef<CanvasRenderingContext2D | null>(null)
  const placeholder = dm ? `Search in @${dmName(channel!, state?.me.id ?? '')}` : channel ? 'Search' : guildName ? `Search in ${inSentence(guildName)}` : 'Search messages'
  const chip = Boolean(inChannel && !dm)
  const bare = text ? undefined : tab === 'pins' ? { icon: 'pin' as const, title: 'No pinned messages', line: 'Pin a message to keep it here.' } : tab === 'media' || tab === 'links' || tab === 'files' ? EMPTY[tab] : undefined
  // The letter and the caret behind it are told apart: the second finds all as it is.
  const fitted = useRef('')
  const fit = (anew = true) => {
    const el = input.current, row = line.current
    if (!el || !row) return
    const now = `${el.selectionStart} ${el.value}`
    if (!anew && now === fitted.current) return
    fitted.current = now
    const style = getComputedStyle(el)
    const ctx = (measure.current ??= document.createElement('canvas').getContext('2d'))
    if (!ctx) return
    ctx.font = style.font
    const pad = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
    // A caret's width past the end, so the last letter is not under it.
    el.style.width = `${Math.ceil(ctx.measureText(el.value || el.placeholder).width + pad) + 2}px`
    el.scrollLeft = 0
    const at = el.selectionStart ?? el.value.length
    const left = el.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft + parseFloat(style.paddingLeft)
    const caret = left + (el.value ? ctx.measureText(el.value.slice(0, at)).width : 0)
    const room = row.clientWidth
    // Empty: the placeholder whole; else the caret in view, a little in from the edge.
    if (!el.value) row.scrollLeft = Math.max(0, left + ctx.measureText(el.placeholder).width + 2 - room)
    else if (caret + 2 > row.scrollLeft + room) row.scrollLeft = caret + 2 - room
    else if (caret - 2 < row.scrollLeft) row.scrollLeft = Math.max(0, caret - 2)
    row.toggleAttribute('data-scrolled', row.scrollLeft > 0)
  }
  // Words he typed stand there at once, as in any field. Words he chose come with the whole line, and it glides there.
  const typed = useRef(true)
  useLayoutEffect(() => {
    fit()
    if (!typed.current) glides.current?.glide()
    typed.current = false
  }, [q, placeholder, chip])
  useEffect(() => {
    const row = line.current
    void document.fonts?.ready.then(() => fit())
    const resized = new ResizeObserver(() => fit())
    if (row) resized.observe(row)
    const off = row ? listen(row, 'scroll', () => row.toggleAttribute('data-scrolled', row.scrollLeft > 0)) : undefined
    return () => (resized.disconnect(), off?.())
  }, [])
  // Clearing the words or scope is separate from closing the whole panel.
  const clear = q
    ? { label: 'Clear search', run: () => (setQ(''), setTab(null), setSort('newest'), input.current?.focus()) }
    : chip
      ? { label: WIDEN, run: () => (setInChannel(null), input.current?.focus()) }
      : null
  const options = (
    <button className="icon-button search-options" onClick={(e) => filters(below(e.currentTarget, 'end'))} aria-label="Search options" title="Search options">
      <Icon name="filter" />
    </button>
  )
  const field = (
    <label className={`search search-page-field${q ? '' : ' blank'}`}>
      <span className={`search-mark${busy ? ' busy' : ''}`}>
        <Icon name="search" size={18} />
        {busy && <span role="status" aria-label="Searching"><WaitLine /></span>}
      </span>
      <span className="search-line" ref={line}><span className="search-words">
        {chip && (
          <span className="search-chip">
            <span>in:</span>
              <span className="search-chip-name" dir="auto">{channel ? where({ id: channel.id, name: channel.name ?? null, type: channel.type, parent_id: channel.parent_id ?? null }) : 'Unknown channel'}</span>
          </span>
        )}
        <input
          dir="auto"
          {...FINDS}
          ref={input}
          value={q}
          onPointerDown={claimField}
          onBlur={claimField}
          onCompositionStart={claimField}
          onInput={claimField}
          onChange={(e) => { typed.current = true; setQ(e.target.value) }}
          onSelect={() => fit(false)}
          onKeyDown={(e) => {
            claimField()
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) remember()
            if (e.key === 'Backspace' && !q && chip) setInChannel(null)
          }}
          placeholder={placeholder}
          aria-label="Search messages"
        />
      </span></span>
      {clear && (
        <button className="icon-button search-clear" onClick={clear.run} aria-label={clear.label} title={clear.label}>
          <Icon name="clear" />
        </button>
      )}
    </label>
  )

  const previewTiles = tilesOf(preview).slice(0, PREVIEW)
  const grid = (items: ReturnType<typeof tilesOf>, more?: () => unknown) => <MediaGrid items={items} onOpen={open} author={author} more={more} />
  // Not the channel searched already: a suggestion moves the search there.
  const suggested = matchedPlaces.filter((c) => lasts[c.id] && c.id !== inChannel).slice(0, 3)
  const placeRow = (c: Channel) => {
    const thread = THREAD_TYPES.has(c.type)
    return (
      <button key={c.id} data-opens={thread ? c.id : undefined} data-chat-of={c.id} className="search-place" onClick={() => thread ? onOpen?.(c.id) : (setInChannel(c.id), setQ(''), input.current?.focus())}>
        <Icon name={thread ? 'thread' : channelIcon(c)} />
        <span>
          <b dir="auto">{plain(c.name ?? '')}</b>
          {lasts[c.id] && <span className="search-sub">{active(snowflakeTime(lasts[c.id]!))}</span>}
        </span>
      </button>
    )
  }
  const count = total !== null ? `${numberText(total)}${found.capped ? '+' : ''} ${total === 1 ? 'result' : 'results'}` : null
  // A find is drawn once, not again with each letter typed over it: its words are masked, read for tags and lit.
  const times = useTimes()
  const drawn = useMemo(() => new Map<SearchResult, ReactNode>(), [state, cards, opening, times])
  const press = useRef(open)
  press.current = open
  const result = (r: SearchResult) => {
    if (!drawn.has(r)) drawn.set(r, find(r))
    return drawn.get(r)
  }
  const find = (r: SearchResult) => {
    const { message: m } = r
    // Search may have started before a rename. The current directory owns
    // the title both when the response arrives and on subsequent updates.
    const latest = destination(r)!
    const place = { id: latest.id, name: latest.name ?? null, type: latest.type, parent_id: latest.parent_id ?? null }
    const name = author(r)
    const thread = THREAD_TYPES.has(place.type)
    const parent = thread && place.parent_id ? channelName(place.parent_id) : null
    const above = thread && place.parent_id ? store.channel(place.parent_id) : undefined
    const context = where(place)
    // plain() has already resolved live names and restored literal tags.
    // Only server hits carry highlight delimiters. Neither shows a spoiler's words (the hub's
    // snippet and plain() say Spoiler), and a spoilered file's name reads the same.
    const excerpt = r.snippet
      ? <Snippet text={r.snippet} source={m.content} userName={nameOfUser} channelName={channelName} />
      : <span className="snippet" dir="auto">{cutTo(plain(messageWords(m), nameOfUser, channelName), cards ? 600 : 200) || listedFiles(m).map(shownFileName).join(', ') || 'View message'}</span>
    const avatar = <AuthorAvatar author={m.author} channel={latest} size="inline" />
    return <TextRow as="button" key={m.id} says={() => wordsOf(m)} data-result={m.id} data-opens={r.channel.id} className="result" aria-busy={opens(r)} onClick={() => press.current(r)}>
      <span className="result-where" title={context}>{cards ? <>
        <Icon name={thread ? 'thread' : isDm(latest) ? 'at' : channelIcon(latest)} size={16} />
        <b dir="auto">{isDm(latest) ? dmName(latest, state?.me.id ?? '') : plain(place.name ?? '') || 'Conversation'}</b>
        {parent && <span><Icon name={above ? channelIcon(above) : 'hash'} size={14} />{plain(parent)}</span>}
      </> : context}</span>
      <span className="search-message">
        {cards && avatar}
        <span className="result-head">
          {!cards && avatar}
          <b dir="auto" style={{ color: messageAuthorColor(state, store.channel(place.id), m.author) }}>{name}</b>
          {cards && m.author.bot && <BotTag />}
          <time className="num" dateTime={writtenAt(m)}>{cards ? fromTime(Date.parse(writtenAt(m))) : when(writtenAt(m))}</time>
          {cards && m.pinned && <Icon name="pin" size={14} />}
        </span>
        {excerpt}
        {cards && <span className="button search-jump">Jump</span>}
      </span>
    </TextRow>
  }

  return (
    <Panel title={field} extra={desktop ? null : options} kind="search" whole onClose={onClose}>
      <div ref={strip} className="search-tabs" role="tablist" aria-label="Search in">
        {tabs.map((t) => {
          const button = <button key={t} role="tab" aria-selected={tab === t} aria-label={desktop && t === 'messages' && messagesCount !== null ? `Messages (${messagesCount})` : undefined} className={`search-tab${tab === t ? ' on' : ''}`} onClick={() => setTab(t)}>
            {LABEL[t]}
            {!desktop && t === 'messages' && messagesCount !== null && <span className="search-tab-count num">{` (${messagesCount})`}</span>}
            <i className="reach" aria-hidden="true" />
          </button>
          return desktop || t !== 'messages' ? button : <span key={t} role="presentation" className="search-tab-room">{countRoom !== null && <span aria-hidden="true">{LABEL[t]} ({countRoom})</span>}{button}</span>
        })}
      </div>
      {desktop && <div ref={toolbar} className="search-toolbar">
        <b className="num" role="status">{searching ? count : 'Search'}</b>
        <button className="button" aria-haspopup="dialog" onClick={() => setFiltering(true)}><Icon name="filter" size={16} />Filters</button>
        {/* It stays where there is nothing to sort: Filters stands beside it. */}
        <button className="button" disabled={!searching} aria-haspopup="menu" title={`Sort: ${SORT[order]}`} onClick={e => sortMenu(below(e.currentTarget, 'end'))}>
          <Icon name="arrowDown" size={16} className={order === 'oldest' ? 'reverse' : undefined} />{order === 'newest' ? 'Sort' : SORT[order]}
        </button>
      </div>}
      <div className="panel-body search-body" aria-busy={found.held || undefined} ref={body}>
        {retry && destination(retry) && <FormError retry={() => open(retry)}>Could not open that message.</FormError>}
        {typing && suggestions.length > 0 && (
          <div className="search-suggest" role="listbox" aria-label="Search options">
            <div className="search-head">{`${typing[1]!.toLowerCase()}:`}</div>
            {suggestions.map((s) => (
              <button key={s.value} role="option" aria-selected={false} className={`search-place${s.user ? ' search-person' : ''}`} onClick={() => takeSuggestion(s.value)}>
                {s.user && <Avatar id={s.user} size="inline" />}
                <span>
                  <b dir="auto">{s.label}</b>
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
                  <span>Search History</span>
                  <button className="link-button" onClick={() => forget(null)}>
                    Clear all
                  </button>
                </div>
                {recent.map((s) => (
                  <HoldRow key={s} className="search-recent" label={s} title={s} actions={[{ id: 'remove', label: 'Remove from Recent', name: `Remove ${s}`, icon: 'close', tone: 'destructive', quick: true, run: () => forget(s) }]}>
                  <button className="search-recent-text" onClick={e => {
                    const el = body.current
                    if (el) recalled.current = { value: s, y: restTop(e.currentTarget) - el.getBoundingClientRect().top, guildId }
                    // Focus synchronously while this activation still owns the keyboard.
                    input.current?.focus({ preventScroll: true })
                    setQ(s)
                  }}>
                      <i className="search-recent-mark"><Icon name="search" size={16} /></i>
                      <span dir="auto">{s}</span>
                    </button>
                  </HoldRow>
                ))}
              </>
            )}
            {suggested.length > 0 && <div className="search-head">Suggested</div>}
            {suggested.map(placeRow)}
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
            {!recent.length && !suggested.length && !previewTiles.length && previewed.total === 0 && !previewed.busy && <Empty icon="search" title="No recent searches" />}
          </>
        )}
        {/* A group with nothing in it is not shown, its heading neither (as Discord's). */}
        {tab === 'members' && matchedPeople.length > 0 && (desktop ? (
          <>
            <div className="search-head">{`Members — ${matchedPeople.length}`}</div>
            {matchedPeople
              .slice(0, 100)
              .map((r) => {
                const u = r.user, name = memberName(r, machineName)
                return (
                  <button key={r.key} className="search-place" onClick={() => applyFilter(`from:${filterValue(writerValue(u))} `)}>
                    <Avatar id={u.id} size="panel" machine={r.machine?.machine} />
                    <span>
                      <b dir="auto">{name}</b>
                      {!r.machine && handleOf(u) && u.global_name && u.global_name.toLowerCase() !== u.username.toLowerCase() && <span className="search-sub" dir="auto">{handleOf(u)}</span>}
                    </span>
                  </button>
                )
              })}
          </>
        ) : (
          // Group by the same presence that draws the dot in the channel's member list.
          (['Online', ...UNKNOWN_SIDES, 'Offline'] as const).map((side) => {
            const these = memberCards.filter(({ r, st }) => memberGroup(st, r.user.id) === side)
            if (!these.length) return null
            return (
              <Fragment key={side}>
                <div className="search-head">{`${side} — ${these.length}`}</div>
                <div className="member-card">
                  {these.map(({ r, st }) => {
                    const u = r.user, name = memberName(r, machineName)
                    return (
                      <button key={r.key} className={`member${side === 'Offline' ? ' away' : ''}`} onClick={() => applyFilter(`from:${filterValue(writerValue(u))} `)}>
                        <span className="member-avatar">
                          <Avatar id={u.id} size="panel" machine={r.machine?.machine} />
                          {st && <i className={`presence ${st}`} role="img" aria-label={STATUS_TEXT[st]} />}
                        </span>
                        <span className="member-name">
                          <span className="member-line"><b dir="auto">{name}</b>{(u.bot || r.machine) && <BotTag />}</span>
                          {!r.machine && handleOf(u) && u.global_name && u.global_name.toLowerCase() !== u.username.toLowerCase() && <span className="member-note" dir="auto">{handleOf(u)}</span>}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </Fragment>
            )
          })
        ))}
        {inThread && tab === 'members' && !roster?.size && <RosterNote read={left || Boolean(roster)} retry={readRoster} />}
        {(tab === 'members' ? !inThread || roster?.size : tab === 'channels') && text && !typing && (tab === 'members' ? matchedPeople.length : matchedPlaces.length) === 0 && (
          <Empty icon="search" title="No results">{`No ${tab} match these words.`}</Empty>
        )}
        {tab === 'channels' && (
          <>
            {matchedPlaces.length > 0 && <div className="search-head">Text Channels</div>}
            {matchedPlaces.slice(0, 100).map(placeRow)}
          </>
        )}
        {tab === 'threads' && !suggestions.length && (
          <>
            {matchedThreads.length === 0 && <Empty icon="thread" title="No threads">{text ? 'No thread here is named so.' : 'Threads in this channel show here.'}</Empty>}
            {matchedThreads.map(placeRow)}
          </>
        )}
        {searching && (
          <>
            {!desktop && <div className="panel-meta">
              <span className="num">{count}</span>
              <PanelTabs radio label="Order" value={order} onChange={setSort} tabs={[{ id: 'newest', label: 'Newest' }, { id: 'oldest', label: 'Oldest' }]} />
            </div>}
            {tab === 'media' ? (
              grid(tilesOf(results), !desktop && !busy && !error && found.results.length < (found.total ?? 0) ? found.more : undefined)
            ) : tab === 'links' ? (
              <LinkRows results={results} onOpen={open} />
            ) : tab === 'files' ? (
              <FileRows results={results} onOpen={open} />
            ) : (
              results.map(result)
            )}
            {busy && total === null && !error && <Outlines of={shape} label="Loading results" />}
            {!numbered && <SearchPaging found={pager} of={shape} />}
            {total === 0 && !busy && !error && (
              // With no words typed the list is simply empty: there are none here.
              <Empty icon={bare?.icon ?? 'search'} title={bare?.title ?? 'No results'}>
                {bare ? bare.line : 'Try fewer words or another tab.'}
                {chip && <button className="link-button" onClick={() => setInChannel(null)}>{WIDEN}</button>}
              </Empty>
            )}
          </>
        )}
      </div>
      {numbered && <ResultPages found={pager} />}
      {filtering && <SearchFilters query={q} advanced={tools} media={mediaFeature}
        people={people.map(u => ({ value: writerValue(u), label: u.global_name && handleOf(u) ? `${u.global_name} (@${u.username})` : displayName(u) }))}
        channels={guildChannels.flatMap(c => c.name ? [{ value: c.name, label: `#${plain(c.name)}` }] : [])}
        onApply={value => { setTab(null); setQ(value) }} onClose={() => setFiltering(false)} />}
      {sheet && <Sheet spec={sheet} onClose={() => setSheet(null)} />}
    </Panel>
  )
}
