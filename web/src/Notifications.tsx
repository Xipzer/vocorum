// A phone's Inbox as Discord's iPhone Notifications page: Recent Activity, one
// row each: a round avatar, one sentence (who, what they did in bold, where), how long ago at the
// end, and what was said as a quote under it, clamped. No buttons on the row: a tap opens it, and a
// hold opens its menu (Remove Notification first, then the row's own actions), as every row's (HoldRow).
import { memo, useLayoutEffect, useRef, type ReactNode } from 'react'
import type { Mention } from './api.ts'
import { AuthorAvatar } from './Avatar.tsx'
import { HoldRow, type RowAction } from './HoldRow.tsx'
import { usePreviewedMessage } from './Notice.tsx'
import { Markdown, type MarkdownContext } from './markdown.tsx'
import { DM_GUILD, dmName, isDm, shownAuthor, store, THREAD_TYPES, useStore } from './store.ts'
import { plain, summary } from './text.ts'
import { takeReturn } from './focus-return.ts'
import { W } from './menu-words.ts'
import { useMessageAge } from './message-age.ts'
import { drawn } from './perf.ts'
export { focusWhenBack } from './focus-return.ts'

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

/** As Discord's Messages list: shortAgo for a month, then months (2mo) and years (1y). */
export function listAgo(at: number, now = Date.now()) {
  const days = (now - at) / 86_400_000
  if (days < 30) return shortAgo(at, now)
  return days < 365 ? `${Math.floor(days / 30)}mo` : `${Math.floor(days / 365)}y`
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
  /** Nothing was said that can be shown: the sentence stands alone, with no colon and no quote. */
  wordless?: boolean
  onOpen: () => void
  /** The chat a press opens, asked for as the finger goes down (App.tsx). */
  opens?: string
  /** The hold's menu: Remove Notification first, then the row's own actions. */
  actions: RowAction[]
}

export function NotificationItem({ id, avatar, who, did, where, at, children, wordless, onOpen, opens, actions }: NotificationProps) {
  const face = useRef<HTMLDivElement>(null)
  const age = useMessageAge(at, shortAgo)
  useLayoutEffect(() => {
    if (takeReturn(id)) face.current?.focus({ preventScroll: true })
  }, [id])
  // A hold focuses the row before its menu opens (HoldRow), so the menu's way back is the row, or the
  // list once the row is removed, never what had focus before: the bell behind the page.
  const sentence = `${who} ${did}${where ? ` ${where}` : ''}`
  return (
    <div className="notif" data-mention={id}>
      <HoldRow label={sentence} title={sentence} headless actions={actions}>
        <div ref={face} className="notif-open" data-opens={opens} role="button" tabIndex={0} aria-label={`${sentence}${age ? `, ${age}` : ''}`}
          onClick={(e) => { if (!(e.target as HTMLElement).closest('a, button, [role=button]:not(.notif-open)')) onOpen() }}
          onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpen() } }}>
          <span className="notif-avatar" aria-hidden="true">{avatar}</span>
          <span className="notif-head">
            <span className="notif-line">{who} <b>{did}</b>{where ? <> {where}</> : null}{wordless ? '' : ':'}</span>
            {age && <time className="notif-ago num" dateTime={typeof at === 'number' ? new Date(at).toISOString() : at}>{age}</time>}
          </span>
          {wordless ? children : <span className="notif-quote">{children}</span>}
        </div>
      </HoldRow>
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

/** Inside a row that shows this message whole: its notice goes, and no notice comes for it. */
export function Previewed({ id }: { id: string }) {
  usePreviewedMessage(id)
  return null
}

export const readOrNot = (m: Mention, unread: boolean): RowAction => unread
  ? { id: 'read', label: W.markAsRead, icon: 'check', run: () => store.markSeen(m.channel.id, m.message.id) }
  : { id: 'unread', label: W.markUnread, icon: 'markUnread', run: () => store.markUnread(m.channel.id, m.message.id) }

/** A mention as a notification row. Memoised: its page draws itself again for every few rows that go in and every read
 *  that lands, and a row that is the same keeps its words as they are. So what it is given must be steady (stable.ts). */
export const MentionNotification = memo(function MentionNotification({ m, ctx, unread, onOpen, onRemove }: { m: Mention; ctx: MarkdownContext; unread: boolean; onOpen: (m: Mention) => void; onRemove?: (m: Mention) => void }) {
  drawn('notification')
  const state = useStore((d) => d.state)
  const author = shownAuthor(state, m.channel.id, m.message.author)
  // On screen here, as on the Inbox's cards: its notice goes, and no notice comes for it.
  usePreviewedMessage(m.message.id)
  return (
    <NotificationItem id={m.message.id} opens={m.channel.id} avatar={<AuthorAvatar author={m.message.author} channel={store.channel(m.channel.id)} name={author} size="panel" />}
      who={author} did="mentioned you in" where={mentionPlace(m)} at={m.message.timestamp} onOpen={() => onOpen(m)}
      actions={[...(onRemove ? [{ id: 'remove', label: 'Remove Notification', icon: 'trash', tone: 'neutral', run: () => onRemove(m) } satisfies RowAction] : []), readOrNot(m, unread)]}>
      <Markdown text={m.message.content} ctx={ctx} />
      {!m.message.content && summary(m.message, ctx.userName)}
    </NotificationItem>
  )
})
