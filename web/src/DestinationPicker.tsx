// Where a message goes, as Forward and Share to ask it: a search, and the places it finds with their picture, their
// name, where they are and a box. Up and Down walk the places, and the list is one stop of Tab.

import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { DmAvatar } from './Avatar.tsx'
import { useDestinations } from './destinations.ts'
import { Icon, Tick } from './icons.tsx'
import { channelIcon } from './perms.ts'
import { sideBySide } from './direction.ts'
import { store, useStore } from './store.ts'
import { FINDS } from './keyboard-asks.ts'

export function DestinationPicker({ picked, one, disabled, threadsBut, label = 'Destinations', onPick, onGone }: { picked: string[]; /** Threads alone, without these (destinations.ts). */ threadsBut?: string; label?: string; /** It goes to a single place: a pick takes the last one's place. */ one?: boolean; disabled?: boolean; onPick: (id: string) => void; /** A picked place was deleted, or is no longer his. */ onGone: (id: string) => void }) {
  const [query, setQuery] = useState('')
  const [at, setAt] = useState<string | null>(null)
  const rows = useDestinations(query, threadsBut)
  const search = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null)
  const stop = Math.max(0, rows.findIndex((r) => r.channel.id === (at ?? picked[0])))
  // It leaves the list, and would stay picked where nobody sees it: each Send ended at a place that is not there.
  const gone = useStore((d) => (d.state && d.keptAt === undefined && picked.find((id) => !store.channel(id))) || null)
  const left = useRef(onGone)
  left.current = onGone
  useEffect(() => { if (gone && !disabled) left.current(gone) }, [gone, disabled])
  const go = (e: KeyboardEvent, to: number) => {
    e.preventDefault()
    const row = list.current!.querySelectorAll<HTMLElement>('.forward-item')[to]
    row?.focus()
    // A single choice goes along with the keys, as every radio's.
    if (row && one && e.currentTarget !== search.current) onPick(rows[to]!.channel.id)
  }
  const walk = (e: KeyboardEvent, i: number) => {
    if (e.key === 'ArrowUp' && i === 0) { e.preventDefault(); return search.current!.focus() }
    const to = ({ ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: rows.length - 1 } as Record<string, number>)[e.key]
    if (to !== undefined) go(e, Math.min(to, rows.length - 1))
  }
  return (
    <>
      <input dir="auto" {...FINDS} ref={search} className="forward-search" value={query} placeholder="Search" aria-label="Search" onChange={(e) => { setQuery(e.target.value); setAt(null) }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') go(e, stop)
          else if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); if (rows[0] && !disabled) onPick(rows[0].channel.id) }
        }} />
      <div ref={list} className="forward-list" {...(rows.length ? { role: one ? 'radiogroup' : 'listbox', 'aria-multiselectable': one ? undefined : true, 'aria-label': label } : {})}>
        {rows.map(({ channel, label, parent, server, dm, thread }, i) => {
          const on = picked.includes(channel.id)
          const place = dm ? 'Direct Message' : sideBySide([thread && parent, server])
          return (
            <button type="button" key={channel.id} {...(one ? { role: 'radio', 'aria-checked': on } : { role: 'option', 'aria-selected': on })} disabled={disabled} tabIndex={i === stop ? 0 : -1} className={`forward-item${on ? ' on' : ''}`}
              onFocus={() => setAt(channel.id)} onKeyDown={(e) => walk(e, i)} onClick={() => onPick(channel.id)}>
              {dm ? <DmAvatar channel={channel} size="inline" /> : <Icon name={thread ? 'thread' : channelIcon(channel)} size={18} />}
              <span className="forward-label" dir="auto">{label}</span>
              {place && <span className="forward-sub" dir="auto">{place}</span>}
              <span className="forward-check">{on && <Tick />}</span>
            </button>
          )
        })}
        {!rows.length && <div className="switcher-empty" role="status">Nothing matches.</div>}
      </div>
    </>
  )
}
