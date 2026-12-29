import { useLayoutEffect, useMemo, useRef, type DragEvent, type HTMLAttributes } from 'react'
import type { Channel } from './api.ts'
import { agentless } from './ConnectComputer.tsx'
import { Icon } from './icons.tsx'
import type { SheetAction } from './Sheet.tsx'
import { isGuest } from './guests/frames.ts'
import { grantGuard, isDm, store, THREAD_TYPES, useGrant, useStore } from './store.ts'
import { useDesktop } from './viewport.ts'
import { W } from './menu-words.ts'
import { isMac, modOf } from './shortcut-keys.ts'

export type Pin = { props: HTMLAttributes<HTMLButtonElement>; moves: SheetAction[] }

export function PinMark() {
  return <span className="channel-pin" role="img" aria-label="Pinned" title="Pinned"><Icon name="pin" size={13} /></span>
}

// What keeping a row at the top of its list is called: for a channel, Discord's Pin Channel to Top
// (the same thing); threads and conversations keep Favorites.
export function pinItem(place: Pick<Channel, 'type'>, on: boolean): Pick<SheetAction, 'label' | 'icon'> {
  if (!THREAD_TYPES.has(place.type) && !isDm(place)) return { label: on ? W.unpinChannel : W.pinChannelToTop, icon: 'pin' }
  return { label: on ? W.removeFromFavorites : W.addToFavorites, icon: 'star' }
}

/** How a chat is shown: as a conversation, or an agent's as a feed of what it puts out. Not offered where no agent is. */
export function outputActions(chat: Channel, run: (act: () => void) => () => void = (act) => act): SheetAction[] {
  const output = store.isOutput(chat)
  if (!output && (agentless(store.data) || isGuest(store.data.state))) return []
  return [{ label: output ? 'Show as Conversation' : 'Show as Output Feed', icon: output ? 'chat' : 'feed', run: run(() => void store.setOutput(chat, !output)) }]
}

export function favouriteActions(place: Channel, pin?: Pin): SheetAction[] {
  if (isGuest(store.data.state)) return []
  const granted = grantGuard(), id = place.id
  return [{ ...pinItem(place, Boolean(pin)), run: () => {
    if (granted() && store.data.favourites.includes(id) === Boolean(pin)) void store.toggleFavourite(id).catch(store.failed)
  } }, ...(pin?.moves ?? [])]
}

// Only permute the existing slots of these siblings. The hub order can also
// contain other parents, other servers and conversations closed on this device.
function move(previous: string[], peers: string[], id: string, target: string, after: boolean) {
  if (id === target || !peers.includes(id) || !peers.includes(target)) return
  const next = peers.filter(p => p !== id)
  next.splice(next.indexOf(target) + Number(after), 0, id)
  if (next.every((p, i) => p === peers[i])) return
  const slots = new Set(peers)
  let i = 0
  void store.reorderFavourites(previous.map(p => slots.has(p) ? next[i++]! : p), previous)
}

export function usePinnedRows(previous: string[], scope: string, editable: boolean) {
  const desktop = useDesktop()
  const grant = useGrant()
  const viewerVersion = useStore(d => d.viewerVersion)
  useLayoutEffect(store.watchFavourites, [viewerVersion])
  const rank = useMemo(() => new Map(previous.map((id, i) => [id, i])), [previous])
  const drag = useRef<{ id: string; peers: string[]; current: () => boolean; line?: HTMLElement } | null>(null)
  const clear = () => {
    if (drag.current?.line) delete drag.current.line.dataset.pinDrop
    drag.current = null
  }
  useLayoutEffect(() => clear, [previous.join(), scope, grant, editable, desktop])
  const made = useRef(new Map<string, { of: unknown[]; pin: Pin }>())

  // Ordinary siblings retain their own order. Use this after the list's
  // visibility and folding rules, never as an independent source of rows.
  function first<T extends Channel>(items: T[]) {
    if (!rank.size) return items
    const pins: T[] = [], rest: T[] = []
    for (const item of items) (rank.has(item.id) ? pins : rest).push(item)
    if (!pins.length) return items
    pins.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!)
    return pins.concat(rest)
  }

  function forList(items: Channel[]) {
    if (!rank.size) return () => undefined
    const pinned = items.filter(c => rank.has(c.id))
    const peers = pinned.map(c => c.id)
    const granted = grantGuard()
    const current = () => granted() && previous.join() === store.data.favourites.join() && pinned.every(c => {
      const live = store.channel(c.id)
      return live && live.parent_id === c.parent_id && live.guild_id === c.guild_id && live.type === c.type
    })
    // A pin stays the same object while it stands for the same, so a memoised row is not drawn for another's change.
    const of = [previous, grant, editable, desktop, ...pinned.flatMap(c => [c.id, c.parent_id, c.guild_id, c.type])]
    return (id: string): Pin | undefined => {
      if (!rank.has(id)) return
      const kept = made.current.get(id)
      if (kept?.of.length === of.length && kept.of.every((x, i) => x === of[i])) return kept.pin
      const pin = pinFor(id)
      made.current.set(id, { of, pin })
      return pin
    }
    function pinFor(id: string): Pin {
      const at = peers.indexOf(id)
      const moves: SheetAction[] = []
      const props: HTMLAttributes<HTMLButtonElement> = {}
      if (!editable || at < 0 || peers.length < 2) return { props, moves }
      const step = (dir: number) => {
        const target = peers[at + dir]
        if (target && current()) move(store.data.favourites, peers, id, target, dir > 0)
      }
      if (at) moves.push({ label: 'Move Pin Up', icon: 'arrowUp', run: () => step(-1) })
      if (at < peers.length - 1) moves.push({ label: 'Move Pin Down', icon: 'arrowDown', run: () => step(1) })
      props['aria-keyshortcuts'] = `${isMac ? 'Meta' : 'Control'}+Shift+ArrowUp ${isMac ? 'Meta' : 'Control'}+Shift+ArrowDown`
      props.onKeyDown = e => {
        if (!modOf(e) || !e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
        e.preventDefault()
        e.stopPropagation()
        step(e.key === 'ArrowUp' ? -1 : 1)
      }
      if (desktop) {
        const accepts = () => {
          const from = drag.current
          return from && from.id !== id && from.peers.length === peers.length && peers.every((p, i) => p === from.peers[i])
        }
        const after = (e: DragEvent<HTMLButtonElement>) => {
          const box = e.currentTarget.getBoundingClientRect()
          return e.clientY > box.top + box.height / 2
        }
        props.draggable = true
        props.onDragStart = e => {
          e.stopPropagation()
          if (!current()) return e.preventDefault()
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('application/x-vocorum-pin', id)
          drag.current = { id, peers, current }
        }
        props.onDragEnd = clear
        props.onDragOver = e => {
          if (!accepts()) return
          e.preventDefault()
          e.stopPropagation()
          e.dataTransfer.dropEffect = 'move'
          drag.current!.line = e.currentTarget
          e.currentTarget.dataset.pinDrop = after(e) ? 'after' : 'before'
        }
        props.onDragLeave = e => { delete e.currentTarget.dataset.pinDrop }
        props.onDrop = e => {
          if (!accepts()) return
          e.preventDefault()
          e.stopPropagation()
          const from = drag.current!
          clear()
          if (from.current() && current() && e.dataTransfer.getData('application/x-vocorum-pin') === from.id) move(store.data.favourites, peers, from.id, id, after(e))
        }
      }
      return { props, moves }
    }
  }
  return { first, forList, rank }
}
