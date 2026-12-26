import type { ReactNode } from 'react'
import { Icon, type IconName } from './icons.tsx'

/** A lit disc with its sign and three sparks: every screen with nothing on it (empty.css). It comes in once.
    `done`: nothing is left to do, so it is green, with a tick. `quiet`: grey and without sparks, where something is
    missing (NotLoaded.tsx). */
export function LitIcon({ icon, done, quiet }: { icon: IconName; done?: boolean; quiet?: boolean }) {
  return (
    <span className="lit-icon" data-done={done || undefined} data-quiet={quiet || undefined} aria-hidden="true">
      {!quiet && <><i /><i /><i /></>}
      <Icon name={done ? 'tick' : icon} size={28} />
    </span>
  )
}

// An empty panel: its sign, a short title, one line. No paragraphs. `action`: its button, under them.
export function Empty({ icon, title, done, action, children }: { icon: IconName; title: string; done?: boolean; action?: ReactNode; children?: ReactNode }) {
  return (
    <div className="empty">
      <LitIcon icon={icon} done={done} />
      <b>{title}</b>
      {children && <span>{children}</span>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  )
}
