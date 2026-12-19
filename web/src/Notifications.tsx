// A phone's Inbox as Discord's iPhone Notifications page (his shots, 19 Dec): Recent Activity, one
// row each: a round avatar, one sentence (who, what they did in bold, where), how long ago at the
// end, and what was said as a quote under it, clamped. No buttons on the row: a tap opens it, and a
// hold opens its sheet (Remove Notification first, then the row's own actions).
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Mention } from './api.ts'
import { Avatar } from './Avatar.tsx'
import { parkOnList } from './live-rows.ts'
import { Markdown, type MarkdownContext } from './markdown.tsx'
import { Sheet, usePress, type SheetAction, type SheetAt } from './Sheet.tsx'
import { DM_GUILD, dmName, isDm, shownAuthor, store, THREAD_TYPES, useStore } from './store.ts'
import { plain, summary } from './text.ts'

/** How long ago, as Discord's list says it: 5m, 2h, 3d, then the date. */
export function shortAgo(at: number | string, now = Date.now()) {
  const t = typeof at === 'number' ? at : Date.parse(at)
  const m = Math.floor((now - t) / 60_000)
  if (m < 1) return 'now'
  if (m < 60) return `${m}m`
  if (m < 1440) return `${Math.floor(m / 60)}h`
  if (m < 30 * 1440) return `${Math.floor(m / 1440)}d`
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

export type NotificationProps = {
  /** A stable key of what it is about (a mention's message id), for a place to come back to. */
  id: string
  avatar: ReactNode
  who: string
  /** What they did, in bold: "mentioned you in". */
  did: string
  where?: string
  at?: number | string
  /** What was said, drawn in the quote. */
  children: ReactNode
  onOpen: () => void
  /** The hold's sheet: Remove Notification first, then the row's own actions. */
  actions: () => SheetAction[][]
}

export function NotificationItem({ id, avatar, who, did, where, at, children, onOpen, actions }: NotificationProps) {
  const [menu, setMenu] = useState<SheetAt | null>(null)
  const press = usePress(setMenu)
  const sentence = `${who} ${did}${where ? ` ${where}` : ''}`
  // A live update can take the row (and the sheet it opened) while focus is on them: the list
  // takes it, as from any row's action (live-rows.ts). React's focus events cross the sheet's portal.
  const row = useRef<HTMLDivElement>(null)
  const focused = useRef(false)
  useLayoutEffect(() => {
    const el = row.current
    return () => {
      const list = el?.closest<HTMLElement>('.panel-body')
      if (list && focused.current) queueMicrotask(() => parkOnList(list))
    }
  }, [])
  return (
    <div className="notif" data-mention={id} ref={row} onFocus={() => { focused.current = true }} onBlur={() => { focused.current = false }}>
      <div className="notif-open" role="button" tabIndex={0} aria-label={`${sentence}${at ? `, ${shortAgo(at)}` : ''}`} {...press}
        onClick={(e) => { if (!(e.target as HTMLElement).closest('a, button, [role=button]:not(.notif-open)')) onOpen() }}
        onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpen() } }}>
        <span className="notif-avatar" aria-hidden="true">{avatar}</span>
        <span className="notif-head">
          <span className="notif-line">{who} <b>{did}</b>{where ? <> {where}</> : null}:</span>
          {at !== undefined && <time className="notif-ago num" dateTime={typeof at === 'number' ? new Date(at).toISOString() : at}>{shortAgo(at)}</time>}
        </span>
        <span className="notif-quote">{children}</span>
      </div>
      {menu && <Sheet spec={{ title: sentence, headless: true, at: menu, groups: actions() }} onClose={() => setMenu(null)} />}
    </div>
  )
}

/** Where a mention was: its server, then its thread or channel, as Discord's sentence says it. */
export function mentionPlace(m: Mention) {
  if (isDm(m.channel)) {
    const dm = store.channel(m.channel.id)
    return dm ? `a DM with ${dmName(dm, store.data.state?.me.id ?? '')}` : 'a DM'
  }
  const guild = store.guilds().find((g) => g.id === store.guildOf(m.channel.id))
  const name = plain(m.channel.name ?? '')
  const place = THREAD_TYPES.has(m.channel.type) ? name : `#${name}`
  return guild && guild.id !== DM_GUILD ? `${guild.name} - ${place}` : place
}

/** A mention as a notification row. */
export function MentionNotification({ m, ctx, onJump, extra }: { m: Mention; ctx: MarkdownContext; onJump: () => void; extra: () => SheetAction[][] }) {
  const state = useStore((d) => d.state)
  const author = shownAuthor(state, m.channel.id, m.message.author)
  return (
    <NotificationItem id={m.message.id} avatar={<Avatar id={m.message.author.id} name={author} size="panel" version={m.message.author.avatar} />}
      who={author} did="mentioned you in" where={mentionPlace(m)} at={m.message.timestamp} onOpen={onJump} actions={extra}>
      <Markdown text={m.message.content} ctx={ctx} />
      {!m.message.content && summary(m.message, ctx.userName)}
    </NotificationItem>
  )
}
