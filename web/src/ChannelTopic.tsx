import { useState } from 'react'
import { Dialog } from './Dialog.tsx'
import { DrawerClose, Sheet } from './Sheet.tsx'
import { useDesktop } from './viewport.ts'
import { directionOf } from './direction.ts'

// On touch the title goes to the channel page. Its three-line topic can
// still be clipped, so open the same reader there as in a desktop header.
// Its spec is made at each draw, and none of those is another opening.
const ONE = {}
export function ChannelTopic({ topic, page = false }: { topic: string; page?: boolean }) {
  const desktop = useDesktop()
  const [open, setOpen] = useState(false)
  if (!topic) return null
  if (!desktop && !page) return <span className="sub-topic" dir={directionOf(topic)}>{topic}</span>
  const body = <div className="channel-topic-text" dir={directionOf(topic)}>{topic}</div>
  const close = () => setOpen(false)
  return (
    <>
      <button className={page ? 'channel-page-topic' : 'sub-topic'} dir={directionOf(topic)} aria-haspopup="dialog" aria-label="Show channel topic" onClick={() => setOpen(true)}>{topic}</button>
      {open && (desktop ? <Dialog title="Channel Topic" onClose={close}>{body}</Dialog> : (
        <Sheet opening={ONE} onClose={close} spec={{ title: 'Channel Topic', tablet: true, groups: [], cardClass: 'topic-sheet', card: (finish) => (
          <>
            <DrawerClose onClick={() => finish(() => {})} />
            <div className="sheet-head">
              <div className="sheet-titles"><div className="sheet-title">Channel Topic</div></div>
            </div>
            {body}
          </>
        ) }} />
      ))}
    </>
  )
}
