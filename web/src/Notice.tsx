// In-app notifications, as Discord's: a message elsewhere that would notify you drops in at
// the top while the app is open. Who sent it (in their colour) · where, then the message;
// a bar runs down for 5 seconds (paused while touched or hovered). Tap opens it; swipe it
// up or aside to dismiss. A newer one replaces it.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Avatar } from './Avatar.tsx'
import type { HubState, Message } from './api.ts'
import { SUPPRESS_NOTIFICATIONS } from './Composer.tsx'
import { emojify } from './emoji.tsx'
import { Icon } from './icons.tsx'
import { bellSheet, effective } from './notify.ts'
import { Sheet, usePress, type SheetSpec } from './Sheet.tsx'
import { authorName, dmName, isDm, machineOf, mentionsUser, onIncoming, rolesHere, store, THREAD_TYPES } from './store.ts'
import { plain } from './text.ts'
import { handling } from './perf.ts'
import { focusHome } from './live-rows.ts'

const SHOWN_MS = 5000

type Shown = { message: Message; key: number }

// An inbox preview can mount after its notice. Retire only that message's
// banner, including when a live event arrives after the preview was fetched.
const previewed = new Set<string>()
const dismissPreview = new Set<(id: string) => void>()
export function usePreviewedMessage(id: string) {
  useLayoutEffect(() => {
    previewed.add(id)
    for (const dismiss of dismissPreview) dismiss(id)
    return () => { previewed.delete(id) }
  }, [id])
}

// Whether this message raises a notice. Never: on Do Not Disturb; your own message; its place
// open in view; sent silent; or its place muted (a channel, thread, server or direct message,
// by the mute the sidebar shows). Otherwise a direct message always does, as the hub's push,
// and elsewhere the place's level decides: all, or mentions and it mentions you (the store's rule).
function wanted(state: HubState, message: Message, current: string | null) {
  if (state.user_status?.status === 'dnd') return false
  if (message.author.id === state.me.id) return false
  if (message.channel_id === current || document.visibilityState !== 'visible') return false
  if ((message.flags ?? 0) & SUPPRESS_NOTIFICATIONS) return false
  const channel = state.channels.find((c) => c.id === message.channel_id) ?? state.threads.find((c) => c.id === message.channel_id)
  if (!channel) return false
  const { level, mutedUntil } = effective(state, channel)
  if (mutedUntil) return false
  if (isDm(channel)) return true
  if (level === 'all') return true
  if (level === 'nothing') return false
  return mentionsUser(message, state.me.id, rolesHere(state, message.channel_id))
}

export function Notice({ state, current, onOpen }: { state: HubState; current: string | null; onOpen: (channelId: string, messageId: string) => void }) {
  const [shown, setShown] = useState<Shown | null>(null)
  useLayoutEffect(() => {
    const dismiss = (id: string) => setShown(current => current?.message.id === id ? null : current)
    dismissPreview.add(dismiss)
    return () => { dismissPreview.delete(dismiss) }
  }, [])
  const latest = useRef({ state, current })
  latest.current = { state, current }
  useEffect(
    () =>
      onIncoming((message) => {
        const { state, current } = latest.current
        if (!previewed.has(message.id) && wanted(state, message, current)) setShown({ message, key: Date.now() })
      }),
    [],
  )
  // A long press on the banner: that place's notification settings, as Discord's (NAV0217).
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  return (
    <>
      {shown && <Card key={shown.key} state={state} message={shown.message} onOpen={onOpen} onClose={() => setShown(null)} onSheet={setSheet} />}
      {sheet && createPortal(<Sheet spec={sheet} onClose={() => setSheet(null)} />, document.body)}
    </>
  )
}

function Card({ state, message, onOpen, onClose, onSheet }: { state: HubState; message: Message; onOpen: (channelId: string, messageId: string) => void; onClose: () => void; onSheet: (spec: SheetSpec) => void }) {
  const [paused, setPaused] = useState(false)
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  const left = useRef(SHOWN_MS)
  // The countdown, paused while held. What is left of it is counted on the page's own clock
  // (performance.now): counted on the wall clock, a clock set forward while the banner showed (a
  // network time correction) used it all up, and the banner went the moment a pause ended.
  useEffect(() => {
    if (paused) return
    const began = performance.now()
    const timer = setTimeout(onClose, left.current)
    return () => {
      clearTimeout(timer)
      left.current -= performance.now() - began
    }
  }, [paused])

  const channel = state.channels.find((c) => c.id === message.channel_id) ?? state.threads.find((c) => c.id === message.channel_id)!
  const thread = THREAD_TYPES.has(channel.type)
  const parent = thread ? state.channels.find((c) => c.id === channel.parent_id) : undefined
  const guildName = state.guilds?.find((g) => g.id === channel.guild_id)?.name ?? state.guild.name
  const machine = message.author.bot ? machineOf(state, channel) : null
  const name = authorName(state.machine_bots, message.author, machine)
  const color = state.users.find((u) => u.id === message.author.id)?.color
  const userName = (id: string) => state.users.find((u) => u.id === id)?.global_name ?? state.users.find((u) => u.id === id)?.username ?? null
  const channelName = (id: string) => state.channels.find((c) => c.id === id)?.name ?? state.threads.find((c) => c.id === id)?.name ?? null
  const text = plain(message.content ?? '', userName, channelName) || (message.attachments?.length ? 'Sent a file' : message.embeds?.[0]?.title ?? message.embeds?.[0]?.description ?? 'Sent a message')
  const where = isDm(channel) ? null : thread ? (
    <>
      <Icon name="thread" size={14} />
      <span className="notice-clip">{emojify(plain(channel.name ?? ''))}</span>
    </>
  ) : (
    <span className="notice-clip">
      #{channel.name}, {guildName}
    </span>
  )

  const open = () => {
    onClose()
    onOpen(message.channel_id, message.id)
  }
  // Held: the place's notification settings, through the one long press (its haptic, and the
  // release that ends it opens nothing); the banner goes as the sheet comes.
  const press = usePress((at) => {
    onClose()
    onSheet(bellSheet(state, channel, at, (said) => store.notice(said), onSheet))
  })
  const dragged = useRef(false)
  return (
    <div
      className={`notice${paused ? ' paused' : ''}`}
      {...focusHome}
      data-row-action=""
      data-edge="info"
      role="status"
      aria-live="polite"
      style={drag ? { transform: `translate(${drag.x}px, ${Math.min(0, drag.y)}px)`, opacity: Math.max(0.2, 1 - (Math.abs(drag.x) + Math.abs(Math.min(0, drag.y))) / 200), transition: 'none' } : undefined}
      onPointerEnter={(e) => e.pointerType === 'mouse' && setPaused(true)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && setPaused(false)}
      onPointerDown={(e) => {
        press.onPointerDown(e)
        start.current = { x: e.clientX, y: e.clientY }
        dragged.current = false
        setPaused(true)
      }}
      onPointerMove={handling('pointermove', (e) => {
        press.onPointerMove(e)
        start.current && e.buttons && setDrag({ x: e.clientX - start.current.x, y: e.clientY - start.current.y })
      })}
      onPointerUp={() => {
        press.onPointerUp()
        const moved = drag && (Math.abs(drag.x) > 60 || drag.y < -30)
        dragged.current = Boolean(drag && (Math.abs(drag.x) >= 6 || Math.abs(drag.y) >= 6))
        start.current = null
        setDrag(null)
        setPaused(false)
        if (moved) onClose()
      }}
      // A tap opens it: a click, so the release of a long press (swallowed) opens nothing.
      onClick={() => { if (!dragged.current) open() }}
      onClickCapture={press.onClickCapture}
      onContextMenu={press.onContextMenu}
      onPointerCancel={() => {
        press.onPointerCancel()
        start.current = null
        setDrag(null)
        setPaused(false)
      }}
    >
      <span className="notice-avatar">
        <Avatar id={message.author.id} name={name} size="panel" version={state.users.find((u) => u.id === message.author.id)?.avatar} machine={machine} />
      </span>
      <span className="notice-body">
        <span className="notice-head">
          <b style={color != null ? { color: `#${color.toString(16).padStart(6, '0')}` } : undefined}>{isDm(channel) ? dmName(channel, state.me.id) : emojify(name)}</b>
          {where && (
            <>
              <span className="notice-dot">·</span>
              <span className="notice-where">{where}</span>
            </>
          )}
        </span>
        <span className="notice-text">{emojify(text)}</span>
      </span>
      <button
        className="notice-close"
        aria-label="Dismiss"
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          onClose()
        }}
      >
        <Icon name="close" size={16} />
      </button>
      <i className="notice-bar" style={{ animationDuration: `${SHOWN_MS}ms` }} />
    </div>
  )
}
