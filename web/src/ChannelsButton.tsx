import type { ReactNode } from 'react'
import { Icon } from './icons.tsx'

// The same button goes back on a phone and reopens a folded channel list on a computer.
export function ChannelsButton({ onMenu, children }: { onMenu: () => void; children?: ReactNode }) {
  return (
    <button className="icon-button menu" onClick={onMenu} aria-label="Channels">
      <Icon name="backArrow" size={24} className="phone-only" />
      <Icon name="sidebar" size={20} className="desk-only-icon" />
      {children}
    </button>
  )
}
