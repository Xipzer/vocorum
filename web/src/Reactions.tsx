// Who reacted, as Discord shows it: a reaction's tooltip names the first few people, and the
// Reactions list (a dialog on desktop, a sheet on phones) lists everyone under each emoji.

import { Fetching } from './LoadingRows.tsx'
import { Outlines } from './Outlines.tsx'
import { emojiData } from './emoji-data.ts'
import { NotLoaded } from './NotLoaded.tsx'
import { BotTag } from './BotTag.tsx'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, type User } from './api.ts'
import { Avatar } from './Avatar.tsx'
import { customName, emojify } from './emoji.tsx'
import type { SheetSpec } from './Sheet.tsx'
import { authorName, store, useStore } from './store.ts'
import { botMachine } from './scope.ts'
import { isPhone } from './viewport.ts'
import { handling } from './perf.ts'
import { handleOf, together } from './text.ts'
import { couldNotRead } from './failure.ts'
import { inSentence } from './direction.ts'

export type ReactionSummary = { emoji: string; count: number; me: boolean }

const TIP_NAMES = 3
const PAGE = 100

// Discord names an emoji by its shortcode; standard ones here take their Unicode name.
let names: Map<string, string> | null = null
export async function emojiName(emoji: string): Promise<string> {
  const custom = customName(emoji)
  if (custom) return `:${custom}:`
  names ??= new Map((await emojiData()).groups.flatMap((g) => g.emoji))
  const name = names.get(emoji) ?? names.get(emoji.replace(/\uFE0F/g, ''))
  return name ? `:${name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}:` : emoji
}

// A bot reacts as its machine: that machine's name and picture.
function useWho() {
  const bots = useStore((d) => d.state?.machine_bots)
  const users = useStore((d) => d.state?.users)
  return (u: User) => {
    const machine = u.bot ? botMachine(store.data.state, u.id) : undefined
    const known = users?.find((x) => x.id === u.id)
    return { name: authorName(bots, known ?? u, machine), avatar: known?.avatar ?? u.avatar, machine: u.bot ? machine : null }
  }
}

// The first names per message and emoji, kept until that message's reactions change.
const tipCache = new Map<string, Promise<User[]>>()
store.onEvent((t, d) => {
  if (t === 'RESYNC') tipCache.clear()
  else if (t.startsWith('MESSAGE_REACTION')) for (const key of tipCache.keys()) if (key.startsWith(`${d.message_id} `)) tipCache.delete(key)
})

export function ReactionTip({ channelId, messageId, reaction, anchor }: { channelId: string; messageId: string; reaction: ReactionSummary; anchor: DOMRect }) {
  const who = useWho()
  const [users, setUsers] = useState<User[] | null>(null)
  const [name, setName] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true
    const key = `${messageId} ${reaction.emoji}`
    let list = tipCache.get(key)
    if (!list) tipCache.set(key, (list = api.reactors(channelId, messageId, reaction.emoji, undefined, TIP_NAMES)))
    list.then((u) => live && setUsers(u), () => tipCache.get(key) === list && tipCache.delete(key))
    void emojiName(reaction.emoji).then((n) => live && setName(n), () => {})
    return () => void (live = false)
    // The summary is a new object whenever this emoji's reactions change.
  }, [channelId, messageId, reaction])
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const half = el.offsetWidth / 2
    const x = anchor.left + anchor.width / 2
    const left = Math.min(Math.max(x, half + 8), window.innerWidth - half - 8)
    el.style.left = `${left}px`
    el.style.setProperty('--arrow', `${x - left}px`)
  })
  if (!users || !name) return null
  const shown = users.map((u) => who(u).name)
  const others = reaction.count - shown.length
  const people = together((others > 0 ? [...shown, `${others} other${others === 1 ? '' : 's'}`] : shown).map(inSentence))
  return createPortal(
    <div ref={ref} className="tip reaction-tip" role="tooltip" style={{ left: anchor.left + anchor.width / 2, top: anchor.top }}>
      <span className="reaction-tip-emoji">{emojify(reaction.emoji, 't')}</span>
      <span>
        {people} reacted with {inSentence(name)}
      </span>
    </div>,
    document.body,
  )
}

/** `shown`: the reactions as the message shows them, with one just pressed that the hub has not told of. */
export function reactionsSheet(channelId: string, messageId: string, first: string, shown: ReactionSummary[]): SheetSpec {
  return {
    title: 'Reactions',
    groups: [],
    cardClass: 'reactions-sheet',
    at: isPhone() ? undefined : { x: window.innerWidth / 2 - 220, y: window.innerHeight / 2 - 200 },
    card: () => <ReactionsList channelId={channelId} messageId={messageId} first={first} shown={shown} />,
  }
}

const NONE: ReactionSummary[] = []

function ReactionsList({ channelId, messageId, first, shown: pressed }: { channelId: string; messageId: string; first: string; shown: ReactionSummary[] }) {
  const who = useWho()
  // From the store, so the tabs and counts follow reactions as they change.
  const told = useStore((d) => d.messages[channelId]?.list.find((m) => m.id === messageId)?.reactions_summary) ?? NONE
  const [atOpen] = useState(told)
  const reactions = told === atOpen ? pressed : told
  const [picked, setPicked] = useState(first)
  const current = reactions.find((r) => r.emoji === picked) ?? reactions[0]
  const [shown, setShown] = useState<{ of: string; emoji: string; users: User[] } | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const job = useRef(0)
  const busy = useRef(false)
  const list = shown && shown.of === messageId && shown.emoji === current?.emoji ? shown.users : null
  // Only the request made last is shown: a tab switch or a live change supersedes one in flight.
  const load = (emoji: string, after?: string) => {
    const mine = ++job.current
    busy.current = true
    setFailed(null)
    api.reactors(channelId, messageId, emoji, after, PAGE).then(
      (page) => mine === job.current && setShown((s) => ({ of: messageId, emoji, users: after && s?.of === messageId && s.emoji === emoji ? [...s.users, ...page] : page })),
      (e: Error) => mine === job.current && setFailed(couldNotRead("Couldn't load who reacted.", e)),
    ).finally(() => mine === job.current && (busy.current = false))
  }
  // The summary is a new object whenever this emoji's reactions change: its people are read again.
  useLayoutEffect(() => {
    // Commit the fallback tab. A removed emoji may be added again by someone
    // else later; that is not a request to switch back to it.
    setPicked(current?.emoji ?? '')
    // The same emoji's people stay until the new list is there.
    setShown((s) => (s?.of === messageId && s.emoji === current?.emoji ? s : null))
    setFailed(null)
    if (current) load(current.emoji)
    return () => { job.current++; busy.current = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, channelId, messageId])
  const further = Boolean(current && list?.length && list.length < current.count && list.length % PAGE === 0)
  const scrolled = (e: React.UIEvent<HTMLElement>) => {
    const el = e.currentTarget
    if (current && list && further && !busy.current && el.scrollTop + el.clientHeight > el.scrollHeight - 200) load(current.emoji, list.at(-1)!.id)
  }
  return (
    <div className="reactions-list">
      <div className="reactions-tabs" role="tablist" aria-label="Reactions">
        {reactions.map((r) => (
          <button key={r.emoji} role="tab" aria-selected={r === current} className={`reactions-tab${r === current ? ' on' : ''}`} onClick={() => setPicked(r.emoji)}>
            <span className="reaction-emoji">{emojify(r.emoji, 'r')}</span>
            <span className="num">{r.count}</span>
          </button>
        ))}
      </div>
      <ul className="reactions-users" role="tabpanel" onScroll={handling('scroll', scrolled)} onPointerDown={(e) => e.stopPropagation()}>
        {!current && <li className="reactions-user" role="status">No reactions left</li>}
        {list?.map((u) => {
          const { name, avatar, machine } = who(u)
          return (
            <li key={u.id} className="reactions-user">
              <Avatar id={u.id} size="inline" version={avatar} machine={machine} />
              <span className="reactions-name" dir="auto">{name}</span>
              {u.bot ? <BotTag /> : name !== u.username && handleOf(u) && <span className="reactions-username" dir="auto">{u.username}</span>}
            </li>
          )
        })}
        {failed ? (
          <li><NotLoaded line reads={() => current && load(current.emoji)} meanwhile={list || !current ? null : <Outlines of="reactor" rows={Math.min(current.count, 8)} label="Loading reactions" />}>{failed}</NotLoaded></li>
        ) : (
          current && !list && (
            <Outlines of="reactor" rows={Math.min(current.count, 8)} label="Loading reactions" />
          )
        )}
        {!failed && current && list && further && <li key={list.length} className="fetching-room"><Fetching /></li>}
      </ul>
    </div>
  )
}
