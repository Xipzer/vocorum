// The hub's name in Tailscale after it came to another computer. Its devices go by that name, and so do their passkeys and
// certificate; the new computer has one of its own there. With the name they find it again and go on signed in. Its owner
// gives it on Tailscale's own page, once the old computer has another name or is out of that network.

import { deviceListener, type HubConfig } from './config.ts'
import type { Check } from './doctor.ts'
import { tailscale } from './platform.ts'

export const ADMIN_PAGE = 'https://login.tailscale.com/admin/machines'

type Peer = { DNSName?: string }
const bare = (name: string | undefined) => (name ?? '').toLowerCase().replace(/\.$/, '')
const first = (name: string) => name.split('.')[0]!

/** Null: this computer has the name, or it is none of this network. */
export async function nameCheck(config: Pick<HubConfig, 'privateListener'>): Promise<Check | null> {
  const listener = deviceListener(config as HubConfig), wanted = bare(listener?.names[0])
  if (!listener || listener.own || !wanted.endsWith('.ts.net')) return null
  const status = await tailscale(['status', '--json']).then((r) => JSON.parse(r.stdout) as { Self?: Peer; Peer?: Record<string, Peer> | null }).catch(() => null)
  const own = bare(status?.Self?.DNSName)
  if (!own || own === wanted || own.slice(own.indexOf('.')) !== wanted.slice(wanted.indexOf('.'))) return null
  const taken = Object.values(status?.Peer ?? {}).some((peer) => bare(peer.DNSName) === wanted)
  return {
    id: 'hub-name', status: 'fail',
    detail: taken ? `Your devices look for ${first(wanted)}, which is another computer. Rename that one in Tailscale first.` : `Your devices look for ${first(wanted)}. In Tailscale, give this computer that name.`,
    said: { title: 'Hub name', group: 'hub', cure: 'Open Tailscale' },
    fix: `${ADMIN_PAGE}: ${taken ? `"Edit machine name" of ${first(wanted)}, then of ${first(own)}: ${first(wanted)}` : `"Edit machine name" of ${first(own)}: ${first(wanted)}`}`,
  }
}
