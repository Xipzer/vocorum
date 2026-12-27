// The docked chats in the list of direct messages: a section of their own under it, or one row while they are locked.

import { STATE_WORDS } from '../state-words.ts'
import { Icon } from '../icons.tsx'
import { below, type SheetSpec } from '../Sheet.tsx'
import { chats, DOCK_ROUTE, lock, openAsk, OWN, personOf, show, standing, useDock, useDocked } from './dock.ts'
import type { Dock } from './shapes.ts'
import { listAgo } from '../time-format.ts'
import { E } from '../emoji.tsx'
import { firstSign } from '../../../src/signs.ts'
import { Led } from '../Led.tsx'

/** What stands between him and writing there, in a word or two for the row. */
function waits(d: Dock) {
  const is = standing(d)
  if (is === 'undocked') return 'Undocked'
  if (!d.compared) return 'Compare'
  // Nothing for him to do here any more.
  if (is === 'out') return 'Removed'
  return is && STATE_WORDS.waiting
}

export function DockList({ current, touch, onOpen, onSheet }: { current: string | null; touch: boolean; onOpen: (route: string) => void; onSheet: (spec: SheetSpec) => void }) {
  const on = useDocked()
  const { open, made, list, picked } = useDock((d) => d)
  if (!on || open === null) return null
  const here = (id: string | null) => current === DOCK_ROUTE && picked === id
  const rows = chats(list)
  const menu = (e: React.MouseEvent<HTMLElement>) => onSheet({
    at: below(e.currentTarget, 'end'),
    title: 'Docked chats',
    groups: [
      [
        { label: 'Invite Someone', icon: 'invite', leads: true, run: () => openAsk({ kind: 'invite' }) },
        { label: 'Open a Link', icon: 'link', leads: true, run: () => openAsk({ kind: 'accept' }) },
      ],
      [
        { label: 'Your Devices', icon: 'monitor', run: () => show(OWN, onOpen) },
        // In the press itself: after it, an action waits until the menu is gone.
        { label: 'Lock Now', icon: 'key', duringTap: true, run: lock },
      ],
    ],
  })
  return (
    <div className="category dock-list">
      <div className={`category-name static ${touch ? 'dock-head' : 'dm-head'}`}>
        Docked chats
        {open && <button className="icon-button dm-new" onClick={menu} aria-label="Docked chats menu" title="Docked chats">
          <Icon name="plus" />
          <i className="reach" aria-hidden="true" />
        </button>}
      </div>
      {!open ? (
        <button className={`channel dm-row dock-row${here(picked) ? ' active' : ''}`} onClick={() => show(picked, onOpen)}>
          <span className="dock-face"><Icon name={made ? 'key' : 'shield'} size={18} /></span>
          <span className="channel-name">{made ? 'Locked' : 'Set up'}</span>
        </button>
      ) : rows.map((d) => {
        const word = waits(d), last = d.last
        return (
          <button key={d.id} className={`channel dm-row dock-row${here(d.id) ? ' active' : ''}${d.unread && !here(d.id) ? ' unread' : ''}`} onClick={() => show(d.id, onOpen)}>
            <span className="avatar panel" aria-hidden="true"><E>{firstSign(personOf(d))}</E></span>
            {touch ? (
              <span className="dm-text">
                <span className="dm-line">
                  <span className="channel-name" dir="auto">{personOf(d)}</span>
                  {last && <time className="dm-ago num">{listAgo(last.at)}</time>}
                </span>
                {(word || last) && <span className="dm-last">{word ?? <Led lead={last!.mine && 'You: '} text={last!.text} />}</span>}
              </span>
            ) : <>
              <span className="channel-name" dir="auto">{personOf(d)}</span>
              {word && <span className={`dock-word${['undocked', 'out'].includes(standing(d) ?? '') ? ' over' : ''}`}>{word}</span>}
            </>}
            {d.unread > 0 && !here(d.id) && <span className="badge num">{d.unread > 99 ? '99+' : d.unread}</span>}
          </button>
        )
      })}
      {open && rows.length === 0 && (
        <button className={`channel dm-row dock-row${here(null) ? ' active' : ''}`} onClick={() => show(null, onOpen)}>
          <span className="dock-face"><Icon name="invite" size={18} /></span>
          <span className="channel-name">Invite someone</span>
        </button>
      )}
    </div>
  )
}
