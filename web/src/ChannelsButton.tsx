import type { ReactNode } from 'react'
import { Icon } from './icons.tsx'
import { leadsAway } from './layers.ts'

// The same button goes back on a phone and reopens a folded channel list on a computer.
export function ChannelsButton({ onMenu, children }: { onMenu: () => void; children?: ReactNode }) {
  return (
    <button className="icon-button menu" onClick={() => { leadsAway(); onMenu() }} aria-label="Channels">
      <Icon name="backArrow" className="phone-only" />
      <Icon name="sidebar" className="desk-only-icon" />
      {children}
    </button>
  )
}
