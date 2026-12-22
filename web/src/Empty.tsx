import type { ReactNode } from 'react'
import { Icon, type IconName } from './icons.tsx'

/** A lit disc with its sign and three sparks: every screen with nothing on it (empty.css). It comes in once.
    `done`: nothing is left to do, so it is green, with a tick. */
export function LitIcon({ icon, done }: { icon: IconName; done?: boolean }) {
  return (
    <span className="lit-icon" data-done={done || undefined} aria-hidden="true">
      <i /><i /><i />
      <Icon name={done ? 'tick' : icon} size={28} />
    </span>
  )
}

// An empty panel: its sign, a short title, one line. No paragraphs.
export function Empty({ icon, title, done, children }: { icon: IconName; title: string; done?: boolean; children?: ReactNode }) {
  return (
    <div className="empty">
      <LitIcon icon={icon} done={done} />
      <b>{title}</b>
      {children && <span>{children}</span>}
    </div>
  )
}
