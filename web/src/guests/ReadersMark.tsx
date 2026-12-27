// In the head of a chat that a guest reads: his face, beside the bell. Pressed, it offers to stop. It is there for every
// guest the hub names and for nobody else, and takes no room from the chat.

import { useRef } from 'react'
import { Avatar } from '../Avatar.tsx'
import { Icon } from '../icons.tsx'
import { sessionActions } from '../session-actions.ts'
import { below, type SheetAction, type SheetSpec } from '../Sheet.tsx'
import { store } from '../store.ts'
import { shareApi, useReaders, type Reader } from './guests.ts'
import { inSentence } from '../direction.ts'

export function ReadersMark({ id, onSheet }: { id: string; onSheet: (spec: SheetSpec) => void }) {
  const readers = useReaders(id)
  const stopping = useRef(new Set<string>())
  const stop = async (r: Reader) => {
    if (stopping.current.has(r.user_id)) return
    stopping.current.add(r.user_id)
    try {
      const { undo, undo_ms } = await shareApi.stop(r.share, id)
      const gone = store.notice(`${r.name} no longer reads this`, { label: 'Undo', run: () => void shareApi.undo(undo).catch(() => store.fail(`${r.name} was not let in again. Share it anew.`, { chat: id })) }, { chat: id })
      window.setTimeout(gone, undo_ms)
    } catch { store.fail(`${r.name} still reads this. Try again.`, { chat: id }) }
    finally { stopping.current.delete(r.user_id) }
  }
  const [first, ...more] = readers
  if (!first) return null
  const label = more.length === 0 ? `${inSentence(first.name)} reads this` : more.length === 1 ? `${inSentence(first.name)} and ${inSentence(more[0]!.name)} read this` : `${inSentence(first.name)} and ${more.length} others read this`
  const page = sessionActions.person
  const pages: SheetAction[] = page ? readers.map((r) => ({ label: r.name, art: <Avatar id={r.user_id} name={r.name} size="inline" />, chevron: true, run: () => page(r.user_id) })) : []
  const stops: SheetAction[] = readers.map((r) => ({ label: `Stop Sharing with ${r.name}`, icon: 'eyeOff', red: true, run: () => void stop(r) }))
  return (
    <button type="button" className="icon-button readers-mark" aria-label={label} title={label} aria-haspopup="menu"
      onClick={(e) => onSheet({ at: below(e.currentTarget), title: label, groups: [pages, stops].filter((g) => g.length) })}>
      <Avatar id={first.user_id} name={first.name} size="inline" />
      {more.length > 0 && <span className="num">+{more.length}</span>}
    </button>
  )
}

/** In Edit Channel: one line for each, which leads to his page, where it can be stopped. */
export function ReadersRows({ id }: { id: string }) {
  const readers = useReaders(id), page = sessionActions.person
  if (!readers.length) return null
  return (
    <div className="settings-list readers-rows">
      {readers.map((r) => {
        const inside = <><Avatar id={r.user_id} name={r.name} size="inline" /><span className="settings-label">{inSentence(r.name)} reads this</span></>
        return page ? <button key={r.user_id} type="button" className="settings-list-row" onClick={() => page(r.user_id)}>{inside}<Icon name="chevron" size={18} /></button>
          : <div key={r.user_id} className="settings-list-row">{inside}</div>
      })}
    </div>
  )
}
