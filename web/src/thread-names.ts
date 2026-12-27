// Thread names that last: the first title a thread had, its role line and its lifecycle, as the hub
// keeps them (docs/thread-names.md).

import type { Channel } from './api.ts'
import { plain } from './text.ts'
import { asTyped } from '../../src/letters.ts'

/** The first title, when the thread has since been renamed; else null. */
export function wasTitle(thread: Pick<Channel, 'name' | 'original_title'>): string | null {
  const first = plain(thread.original_title ?? '').trim()
  return first && first !== plain(thread.name ?? '').trim() ? first : null
}

// Earlier names are search keys for the same destination. The history can
// include its current name, repeated names, or just the first title on older hubs.
export function earlierTitles(c: Channel): string[] {
  if (!c.title_history?.length && !c.original_title) return []
  const names = new Set(c.title_history?.map(h => h.name))
  if (c.original_title) names.add(c.original_title)
  if (c.name) names.delete(c.name)
  return [...names]
}

export function called(c: Channel, lower: string): boolean {
  return c.id === lower || c.name?.toLowerCase() === lower || earlierTitles(c).some(title => title.toLowerCase() === lower)
}

export function matchesTitle(c: Channel, lower: string, label?: string): boolean {
  const typed = asTyped(lower)
  return !typed || asTyped(label ?? plain(c.name ?? '')).includes(typed) ||
    earlierTitles(c).some(name => asTyped(plain(name)).includes(typed))
}

export const LIFECYCLE_TEXT = { live: 'Live', routine: 'Routine', done: 'Done' } as const
export const LIFECYCLE_NOTE = { live: 'Its agent is working or has messages waiting', routine: 'Started by a scheduled routine', done: 'Archived' } as const
