// Thread names that last: the first title a thread had, its role line and its lifecycle, as the hub
// keeps them (docs/thread-names.md).

import type { Channel } from './api.ts'
import { plain } from './text.ts'

/** The first title, when the thread has since been renamed; else null. */
export function wasTitle(thread: Pick<Channel, 'name' | 'original_title'>): string | null {
  const first = plain(thread.original_title ?? '').trim()
  return first && first !== plain(thread.name ?? '').trim() ? first : null
}

export const LIFECYCLE_TEXT = { live: 'Live', routine: 'Routine', done: 'Done' } as const
export const LIFECYCLE_NOTE = { live: 'Its agent is working or has messages waiting', routine: 'Started by a scheduled routine', done: 'Archived' } as const
