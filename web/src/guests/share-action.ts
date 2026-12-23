// The one row that opens Share with…, in a thread's, a channel's and a category's menu, and for picked threads.
import type { Channel } from '../api.ts'
import type { SheetAction } from '../Sheet.tsx'
import { mayShare, openShare, type ShareKind } from './guests.ts'

export const SHARE_WITH = 'Share with…'
export const shareAction = (kind: ShareKind, channel: Channel): SheetAction[] =>
  !mayShare() || (kind === 'channel' && channel.type !== 0) ? [] : [{ label: SHARE_WITH, icon: 'share', leads: true, run: () => openShare({ kind, ids: [channel.id], name: channel.name ?? '' }) }]
