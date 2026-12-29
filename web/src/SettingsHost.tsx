// Who opens Settings and a channel's settings. The pages themselves are a part of their own (later.tsx).

import { useEffect, useState } from 'react'
import { ChannelSettings, Settings } from './parts.ts'
import { takeSetupReturn } from './setup-return.ts'
import { sessionActions } from './Sheet.tsx'
import { cameBack } from './update-press.ts'

// A channel's settings opened from its page (ChannelPage): one pull down takes both away.
let openFrom: ((id: string, from: () => void) => void) | null = null
export const channelSettingsFrom = (id: string, from: () => void) => (openFrom ? openFrom(id, from) : sessionActions.channelSettings?.(id))

// Mounted once by the app: opens either layer through sessionActions.
export function SettingsHost() {
  // As an update ended the page before (update-press.ts) he was at Updates: this one opens there.
  const [open, setOpen] = useState<{ kind: 'user'; section?: string; n: number } | { kind: 'channel'; id: string; section?: string; from?: () => void; n: number } | null>(() => cameBack?.in === 'updates' ? { kind: 'user', section: 'updates', n: 0 } : null)
  useEffect(() => {
    sessionActions.settings = (section) => setOpen({ kind: 'user', section, n: Date.now() })
    // At one of its sections too (a channel start's Add members or roles opens its Permissions).
    sessionActions.channelSettings = (id: string, section?: string) => setOpen({ kind: 'channel', id, section, n: Date.now() })
    openFrom = (id, from) => setOpen({ kind: 'channel', id, from, n: Date.now() })
    // Back from Discord's sign-in for the server check (SettingsHealth.tsx): Setup and health.
    if (takeSetupReturn()) setOpen({ kind: 'user', section: 'health', n: Date.now() })
    return () => {
      delete sessionActions.settings
      delete sessionActions.channelSettings
      openFrom = null
    }
  }, [])
  if (!open) return null
  // Only this layer: a closing fade that ends after another layer opened leaves that one alone.
  const close = () => setOpen((now) => (now?.n === open.n ? null : now))
  return open.kind === 'user' ? <Settings key={open.n} initial={open.section} onClose={close} /> : <ChannelSettings key={open.n} channelId={open.id} initial={open.section} from={open.from} onClose={close} />
}
