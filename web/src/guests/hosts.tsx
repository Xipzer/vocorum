// Who opens the window of a share and a person's page. Both windows are parts of their own (later.tsx).

import { useEffect, useState } from 'react'
import { Person, ShareWith } from '../parts.ts'
import { sessionActions } from '../Sheet.tsx'
import { mayShare, shareHost, type ShareTarget } from './guests.ts'

/** Mounted once. */
export function ShareHost() {
  const [asked, setAsked] = useState<{ target: ShareTarget; userId?: string } | null>(null)
  useEffect(() => (shareHost((target, userId) => { if (mayShare()) setAsked({ target, userId }) }), () => shareHost(null)), [])
  return asked && <ShareWith {...asked} onClose={() => setAsked(null)} />
}

/** Mounted once. `sessionActions.person(id)` opens it, from wherever a name stands. */
export function PersonHost() {
  const [id, setId] = useState<string | null>(null)
  useEffect(() => {
    sessionActions.person = (userId) => { if (mayShare()) setId(userId) }
    return () => { sessionActions.person = undefined }
  }, [])
  return id && <Person key={id} id={id} onClose={() => setId(null)} />
}

