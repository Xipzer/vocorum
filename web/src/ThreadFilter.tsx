import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { SessionSummary } from './api.ts'
import { Icon } from './icons.tsx'
import { FilterMenu } from './FilterMenu.tsx'
import type { SheetAction } from './Sheet.tsx'
import { STATE_WORDS } from './state-words.ts'
import { useStore } from './store.ts'
import { navigationViewer } from './navigation-viewer.ts'

export const choices = [STATE_WORDS.busy, STATE_WORDS.waiting, STATE_WORDS.failed, 'Unread', 'Quiet']
export const ALL_MARKS = (1 << choices.length) - 1
export function markBit(state: SessionSummary['state'] | undefined, unread: boolean) {
  return 1 << (state === 'busy' ? 0 : state === 'waiting' ? 1 : state === 'failed' ? 2 : unread ? 3 : 4)
}
export function useThreadFilter(account: string, guild: string) {
  const viewer = useStore(d => navigationViewer(d.state))
  const key = `thread-filter:${viewer || account}:${guild}`
  const [saved, set] = useState<Record<string, number>>({})
  const initial = useMemo(() => {
    const raw = localStorage.getItem(key), n = raw === null ? ALL_MARKS : Number(raw)
    return Number.isInteger(n) && n >= 0 && n <= ALL_MARKS ? n : ALL_MARKS
  }, [key])
  const mask = saved[key] ?? initial
  return [mask, (next: number) => { set(s => ({ ...s, [key]: next })); localStorage.setItem(key, String(next)) }] as const
}

export function ThreadFilter({ mask, change }: { mask: number; change: (n: number) => void }) {
  const row = (label: string, to: number, checked: SheetAction['checked'], art?: ReactNode): SheetAction => ({ label, art, check: true, checked, stays: true, run: () => change(to) })
  return <FilterMenu menu="Thread status" className="icon-button mark-trigger" aria-label="Filter threads by status" title="Filter threads by status" data-filtered={mask !== ALL_MARKS || undefined} rows={[
    [row('All statuses', mask === ALL_MARKS ? 0 : ALL_MARKS, mask === ALL_MARKS || (mask !== 0 && 'mixed'))],
    choices.map((label, i) => row(label, mask ^ (1 << i), Boolean(mask & (1 << i)), <i className={`mark-swatch s${i}`} aria-hidden="true" />)),
  ]}>
    <Icon name="filter" />
  </FilterMenu>
}

// The soft ring around a working row's pink gutter pip. It means working only: unread keeps the
// plain white pip. It breathes only while its row is in view: one observer for every row, no
// scroll-time geometry scans.
let visible: IntersectionObserver | undefined
/** `still`: nobody vouches for the run (`asOf`), so it stands. */
export function BusyHalo({ still }: { still: boolean }) {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const halo = ref.current, row = halo?.parentElement
    if (still || !row || typeof IntersectionObserver === 'undefined') return
    visible ??= new IntersectionObserver(entries => { for (const e of entries) e.target.querySelector(':scope > .mark-halo')?.toggleAttribute('data-visible', e.isIntersecting) })
    visible.observe(row)
    return () => { visible?.unobserve(row); halo.removeAttribute('data-visible') }
  }, [still])
  return <span ref={ref} className="mark-halo" aria-hidden="true" />
}
