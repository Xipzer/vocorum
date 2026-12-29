// A draft belongs to one chat pane. Ranges follow its rendered rows, not the
// backing history: one folded group can stand for many different messages.
import { createContext, useContext, useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { api, ApiError, type Message } from './api.ts'
import { drawnWords, useTextMenu, wordsOf } from './copy-menu.tsx'
import { shownAuthor, store } from './store.ts'
import { Confirm } from './Confirm.tsx'
import { Icon, Tick } from './icons.tsx'
import { listedFiles, shownFileName } from './spoiler-file.ts'
import { messageWords, plain, writtenOn } from './text.ts'
import { ErrorRow } from './ErrorRow.tsx'
import { because } from './failure.ts'
import { WaitLine } from './WaitRing.tsx'
import { cutTo } from '../../src/signs.ts'
import { isDesktop } from './viewport.ts'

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

/** Messages are picked in this chat, and which of them can be. */
export const Picking = createContext<{ selection: Selection; allowed: (message: Message) => boolean } | null>(null)

/** The row a message stands in, of whatever kind. Messages are picked in the rows that are there: each only takes a checkbox,
 *  and is the same row before, meanwhile and after. Put into a box of their own for it they were all made anew: the chat
 *  stood at its first message, what was unfolded in them was shut, what played had stopped. `acts`: what the row answers
 *  to at any other time. */
export function MessageRow({ message, className, acts, children, ...rest }: ComponentProps<'div'> & { message: Message; acts?: ComponentProps<'div'> & { [data: `data-${string}`]: unknown } }) {
  const picking = useContext(Picking), row = useRef<HTMLDivElement>(null), still = useRef(false)
  const checked = picking?.selection.picked?.has(message.id) ?? false, allowed = picking?.allowed(message) ?? false
  // What the row holds is only there to be seen then: its links and buttons take no press, no Tab and no reading out.
  useLayoutEffect(() => {
    if (!picking && !still.current) return
    still.current = Boolean(picking)
    for (const part of row.current!.children) part.toggleAttribute('inert', still.current && !part.matches('.message-choice'))
  })
  return <div {...rest} {...(picking ? undefined : acts)} ref={row} id={`m-${message.id}`}
    className={`${className}${picking ? ` pick-row${checked ? ' picked' : ''}${allowed ? '' : ' unavailable'}` : ''}`}>
    {children}
    {picking && allowed && <Choice message={message} checked={checked} selection={picking.selection} />}
  </div>
}

/** The row of a line about the chat, or of a message that cannot be drawn: it has no menu but its words. */
export function LineRow(row: Omit<Parameters<typeof MessageRow>[0], 'acts'>) {
  const { press, menu } = useTextMenu((el) => wordsOf(row.message) ?? drawnWords(el))
  return <>{menu}<MessageRow {...row} acts={press} /></>
}

function Choice({ message, checked, selection }: { message: Message; checked: boolean; selection: Selection }) {
  const prior = useRef(message)
  useLayoutEffect(() => {
    const last = prior.current
    prior.current = message
    if (checked && (last.author.id !== message.author.id || (last.content !== message.content ? !(message.author.bot && writtenOn(last.content, message.content)) : last.edited_timestamp !== message.edited_timestamp))) {
      selection.invalidate(id => id !== message.id)
    }
  }, [message, checked])
  const name = shownAuthor(store.data.state, message.channel_id, message.author)
  const file = listedFiles(message)[0]
  const excerpt = cutTo(plain(messageWords(message)), 100) || (file && shownFileName(file)) || message.embeds[0]?.title || 'Message'
  return <button className="message-choice" role="checkbox" aria-checked={checked} aria-label={`${name}: ${excerpt}`} data-pick-id={message.id} disabled={selection.busy} onClick={(e) => selection.toggle(e.currentTarget, e.shiftKey)}>
    <span className="pick-mark" aria-hidden="true">{checked && <Tick />}</span>
  </button>
}

/** Discord's own words for it on a phone and a tablet: asked whole, so the answer is Yes or No. */
export const deleteWords = (count = 1) => (count === 1 ? { title: 'Delete Message', line: 'Are you sure you want to delete this message?' } : { title: 'Delete Messages', line: `Are you sure you want to delete these ${count} messages?` })

// The final action sits away from the button that opened it (including a double click or tap).
function DeleteReview({ count, back, submit }: { count: number; back: () => void; submit: () => void }) {
  const asks = isDesktop() ? { title: `Delete ${count} ${count === 1 ? 'message' : 'messages'}?`, line: 'This can’t be undone.', action: 'Delete' } : { ...deleteWords(count), action: 'Yes', no: 'No' }
  return <Confirm {...asks} icon="trash" danger onClose={back} onConfirm={submit} />
}

export function SelectionDock({ selection: s }: { selection: Selection }) {
  return <div className="selection-dock" role="region" aria-label="Message selection">
    {s.error && <ErrorRow strip>{s.error}</ErrorRow>}
    <div className="selection-controls">
      <strong className="num" role="status">{s.busy ? <WaitLine>Deleting {s.picked!.size}</WaitLine> : `${s.picked!.size} selected`}</strong>
      <button className="button pick-cancel" disabled={s.busy} onClick={s.cancel}>Cancel</button>
      <button className="button pick-delete" disabled={!s.picked!.size || s.busy} onClick={s.ask}><Icon name="trash" size={16} />Delete</button>
    </div>
    {s.review && <DeleteReview count={s.review.length} back={s.back} submit={() => void s.submit()} />}
  </div>
}
