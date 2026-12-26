// A draft belongs to one chat pane. Ranges follow its rendered rows, not the
// backing history: one folded group can stand for many different messages.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { api, ApiError, type Message } from './api.ts'
import { store } from './store.ts'
import { useDeleteState } from './deferred-delete.ts'
import { Confirm } from './Confirm.tsx'
import { Icon, Tick } from './icons.tsx'
import { listedFiles, shownFileName } from './spoiler-file.ts'
import { messageWords, plain } from './text.ts'
import { ErrorNote } from './ErrorNote.tsx'
import { because } from './failure.ts'
import { WaitLine } from './WaitRing.tsx'

const LIMIT = 100
const rows = (root: Element | null) => [...(root?.querySelectorAll<HTMLButtonElement>('button[data-pick-id]') ?? [])]

export function useMessageSelection(channelId: string, onDeleted: (ids: readonly string[]) => void) {
  const pane = useRef<HTMLElement>(null)
  const anchor = useRef<string | null>(null)
  const [picked, setPicked] = useState<Set<string> | null>(null)
  const [review, setReview] = useState<readonly string[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const active = picked !== null

  const start = (id?: string) => {
    if (active || !pane.current) return
    anchor.current = id ?? null
    setError('')
    setPicked(new Set(id ? [id] : []))
  }
  const exit = () => {
    setReview(null); setPicked(null); setError(''); anchor.current = null
    pane.current?.querySelector<HTMLElement>('.chat-history')?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (!active) return
    const first = rows(pane.current).find((el) => el.dataset.pickId === anchor.current)
    ;(first ?? pane.current?.querySelector<HTMLElement>('.pick-cancel'))?.focus({ preventScroll: true })
  }, [active])

  // A live edit can replace the words under a checked row without changing
  // its id. Combine concurrent changes and never silently submit a subset.
  const invalidate = (keep: (id: string) => boolean) => {
    if (sending.current) return
    if (anchor.current && !keep(anchor.current)) anchor.current = null
    setPicked(current => current && new Set([...current].filter(keep)))
    setReview(null)
    setError('The selection changed. Review the remaining messages.')
  }
  const valid = (ids: Set<string> | readonly string[]) => {
    const available = new Set(rows(pane.current).map((el) => el.dataset.pickId))
    if ([...ids].every(id => available.has(id))) return true
    invalidate(id => available.has(id))
    return false
  }
  useLayoutEffect(() => { if (picked?.size && !sending.current) valid(picked) })

  const toggle = (button: HTMLButtonElement, range: boolean) => {
    if (!picked || review || sending.current) return
    const id = button.dataset.pickId!
    const next = new Set(picked)
    const ordered = range ? rows(button.closest('.chat-history, .output-panel')).map((el) => el.dataset.pickId!) : []
    const a = anchor.current ? ordered.indexOf(anchor.current) : -1
    const b = ordered.indexOf(id)
    if (a !== -1 && b !== -1) {
      for (const mid of ordered.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(mid)
    } else if (!next.delete(id)) next.add(id)
    if (next.size > LIMIT) { setError(`Select up to ${LIMIT} messages at a time.`); return }
    if (a === -1) anchor.current = id
    setError(''); setPicked(next)
  }
  const ask = () => {
    if (!picked?.size || sending.current || !valid(picked)) return
    setError(''); setReview([...picked])
  }
  const submit = async () => {
    if (!review || sending.current || !pane.current || !valid(review)) return
    const ids = review
    sending.current = true; setBusy(true); setReview(null)
    try {
      const result = await api.bulkDelete(channelId, ids)
      if (!Array.isArray(result?.deleted_ids) || result.deleted_ids.length !== ids.length || !ids.every((id) => result.deleted_ids.includes(id))) throw new ApiError(409, 'Look at what is still here.')
      onDeleted(result.deleted_ids)
      exit()
    } catch (e) {
      setError(because('Deletion not confirmed.', e))
      // The hub has the chat otherwise than it stands here: read again, what is gone leaves the selection.
      if (e instanceof ApiError && e.status === 409) void store.loadMessages(channelId, { refresh: true }).catch(() => {})
    } finally { sending.current = false; setBusy(false) }
  }
  return { pane, picked, review, error, busy, start, toggle, ask, submit, invalidate, back: () => setReview(null), cancel: () => { if (!sending.current) exit() } }
}

type Selection = ReturnType<typeof useMessageSelection>

export function PickRow({ message, allowed, selection, children }: { message: Message; allowed: boolean; selection: Selection; children: ReactNode }) {
  const deleting = useDeleteState(message.id)
  const checked = selection.picked!.has(message.id)
  const prior = useRef(message)
  useLayoutEffect(() => {
    const last = prior.current
    prior.current = message
    if (checked && (last.author.id !== message.author.id || last.content !== message.content || last.edited_timestamp !== message.edited_timestamp)) {
      selection.invalidate(id => id !== message.id)
    }
  }, [message, checked])
  // Keep Undo interactive and leave the pending row out of range selection.
  if (deleting === 'waiting' || deleting === 'sent') return children
  const name = message.author.global_name ?? message.author.username
  const file = listedFiles(message)[0]
  const excerpt = plain(messageWords(message)).slice(0, 100) || (file && shownFileName(file)) || message.embeds[0]?.title || 'Message'
  return <div className={`pick-row${checked ? ' picked' : ''}${allowed ? '' : ' unavailable'}`}>
    <div inert>{children}</div>
    {allowed && <button className="message-choice" role="checkbox" aria-checked={checked} aria-label={`${name}: ${excerpt}`} data-pick-id={message.id} disabled={selection.busy} onClick={(e) => selection.toggle(e.currentTarget, e.shiftKey)}>
      <span className="pick-mark" aria-hidden="true">{checked && <Tick />}</span>
    </button>}
  </div>
}

// The final action sits away from the button that opened it (including a double click or tap).
function DeleteReview({ count, back, submit }: { count: number; back: () => void; submit: () => void }) {
  const title = `Delete ${count} ${count === 1 ? 'message' : 'messages'}?`
  return <Confirm title={title} action="Delete" danger onCancel={back} onConfirm={submit}><p>This cannot be undone.</p></Confirm>
}

export function SelectionDock({ selection: s }: { selection: Selection }) {
  return <div className="selection-dock" role="region" aria-label="Message selection">
    {s.error && <ErrorNote className="in-full">{s.error}</ErrorNote>}
    <div className="selection-controls">
      <strong className="num" role="status">{s.busy ? <WaitLine>Deleting {s.picked!.size}</WaitLine> : `${s.picked!.size} selected`}</strong>
      <button className="button pick-cancel" disabled={s.busy} onClick={s.cancel}>Cancel</button>
      <button className="button pick-delete" disabled={!s.picked!.size || s.busy} onClick={s.ask}><Icon name="trash" size={16} />Delete</button>
    </div>
    {s.review && <DeleteReview count={s.review.length} back={s.back} submit={() => void s.submit()} />}
  </div>
}
