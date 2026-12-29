import { useState } from 'react'
import { useTyped } from './kept.ts'
import { Dialog } from './Dialog.tsx'
import { Icon } from './icons.tsx'
import { focusHome } from './live-rows.ts'
import { FormError } from './ErrorNote.tsx'

type Choice = { value: string; label: string }
type Key = 'from' | 'in' | 'has' | 'mentions' | 'author' | 'during' | 'before' | 'after'
type Values = Partial<Record<Key, string[]>>
const dates = { during: 'On', before: 'Before', after: 'After' } as const
type DateKey = keyof typeof dates
const dateKeys = Object.keys(dates) as DateKey[]
const tokens = /\w+:"[^"]*"|"[^"]*"|\S+/g
const literal = (s: string) => !/^(from|in|has|mentions|pinned|author|before|after|during):/i.test(s)

export const hasSearchWords = (s: string) => (s.match(tokens) ?? []).some(t => literal(t) && /[\p{L}\p{N}]/u.test(t))
export const searchWords = (s: string) => s.replace(tokens, t => /^pinned:true$/i.test(t) ? 'has:pin' : t)
export const filterValue = (s: string) => /\s/.test(s) ? `"${s}"` : s
export const searchPlaces = (query: string) => (split(query, true, true).filters.in ?? []).map(name => name.replace(/^#/, '').toLowerCase())

// Keep the original words and quoted phrases. Only rewrite named filters
// when the person applies the dialog, never while they're making a choice.
function split(query: string, advanced: boolean, media: boolean) {
  const filters: Values = {}
  const words = query.replace(tokens, token => {
    const m = /^(from|in|has|mentions|pinned|author|before|after|during):(.+)$/i.exec(token)
    if (!m) return token
    const key = m[1]!.toLowerCase()
    const raw = m[2]!.replace(/^"|"$/g, '')
    if (!raw || (key === 'pinned' && !/^true$/i.test(raw))) return token
    if (key === 'author' && (!advanced || !/^(bot|user)$/i.test(m[2]!))) return token
    if (key === 'mentions' && !/^@?me$/i.test(raw)) return token
    if (key === 'has' && !(media ? /^(file|image|video|media|attachment|link|pin|pinned)$/i : /^(file|image|link|pin|pinned)$/i).test(raw)) return token
    if (key in dates && (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || !Number.isFinite(Date.parse(raw)))) return token
    const value = key === 'pinned' ? 'pin' : raw
    ;(filters[key === 'pinned' ? 'has' : key as Key] ??= []).push(value)
    return ''
  }).trim()
  return { words, filters }
}

export function SearchFilters({ query, people, channels, advanced, media, onApply, onClose }: {
  query: string; people: Choice[]; channels: Choice[]; advanced: boolean; media: boolean
  onApply: (query: string) => void; onClose: () => void
}) {
  const [original] = useState(() => split(query, advanced, media))
  const [draft, setDraft, done] = useTyped(`filters:${query}`, original.filters)
  const selected = dateKeys.filter(k => draft[k]?.length)
  const update = (key: Key, values: string[]) => setDraft(old => ({ ...old, [key]: values }))
  const field = (key: Key, title: string, hint: string, choices: Choice[], placeholder: string, multiple = false) => {
    const values = draft[key] ?? []
    const options = choices.filter(c => !values.includes(c.value))
    return <div className="search-filter-field" {...focusHome}>
      <label htmlFor={`filter-${key}`}>{title}</label>
      <span>{hint}</span>
      <select id={`filter-${key}`} value="" disabled={!options.length} onChange={e => update(key, [...(multiple ? values : []), e.target.value])}>
        <option value="" disabled>{placeholder}</option>
        {options.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
      </select>
      {values.length > 0 && <div className="search-filter-picks" {...focusHome} data-row-action="">{values.map((v, i) => {
        const label = choices.find(c => c.value === v)?.label ?? (/^\d{15,}$/.test(v) ? (key === 'in' ? 'Channel' : 'Member') : v)
        return <button type="button" key={v} aria-label={`Remove ${label}`} onClick={() => update(key, values.filter((_, at) => i !== at))}><bdi>{label}</bdi><Icon name="close" size={14} /></button>
      })}</div>}
    </div>
  }
  const combined = draft === original.filters ? query : [original.words, ...Object.entries(draft).flatMap(([key, values]) => values.map(v => `${key}:${filterValue(v)}`))].filter(Boolean).join(' ')
  const has = ['link', 'file', 'image', ...(media ? ['video', 'media'] : []), 'pin']
  const incomplete = selected.some(k => !draft[k]?.[0]) || combined.length > 500
  return <Dialog title="Filters" className="search-filters" onClose={(away) => { if (!away) done(); onClose() }} onSubmit={close => {
    if (!incomplete) { onApply(combined); close() }
  }} footer={close => <>
    <button type="button" className="link-button" onClick={() => setDraft({})}>Clear Filters</button>
    <button type="button" className="button" onClick={close}>Cancel</button>
    <button type="submit" className="button success" disabled={incomplete}>Apply Filters</button>
  </>}>
    {field('from', 'From', 'Sent by any of these people', people, 'Select a person', true)}
    {field('in', 'In', 'Sent in any of these channels', channels, 'Select a channel', true)}
    {field('has', 'Has', 'Includes all selected types of content', has.map(value => ({ value, label: value === 'pin' ? 'Pinned' : value[0]!.toUpperCase() + value.slice(1) })), 'Any content', true)}
    {field('mentions', 'Mentions', 'Messages that mention you', [{ value: 'me', label: 'Me' }], 'Any mention')}
    <div className="search-filter-field" {...focusHome}>
      <b>Date</b><span>When the message was sent</span>
      {selected.map(date => <div className="search-filter-date" data-row-action="" key={date}>
        <select aria-label="Date comparison" value={date} onChange={e => {
          const next = e.target.value as DateKey
          setDraft({ ...draft, [date]: [], [next]: draft[date] ?? [] })
        }}>{dateKeys.map(k => <option key={k} value={k} disabled={k !== date && (selected.includes(k) || (k === 'during' && selected.length > 1))}>{dates[k]}</option>)}</select>
        <input aria-label="Message date" type="date" value={draft[date]?.[0] ?? ''} onChange={e => update(date, [e.target.value])} />
        <button type="button" className="icon-button" aria-label="Remove date" onClick={() => update(date, [])}><Icon name="close" /></button>
      </div>)}
      {!selected.includes('during') && selected.length < 2 && <button type="button" className="button" data-row-action="" onClick={() => update(!selected.length ? 'during' : selected[0] === 'before' ? 'after' : 'before', [''])}>+ Add date</button>}
    </div>
    {advanced && field('author', 'Author Type', 'Who sent the message', [{ value: 'user', label: 'People' }, { value: 'bot', label: 'Bots' }], 'Anyone')}
    {combined.length > 500 && <span className="field-description" role="alert">Shorten the search to 500 characters.</span>}
  </Dialog>
}
