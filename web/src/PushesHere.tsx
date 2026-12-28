// Outside Settings: where a page lays the pages behind its rows (Behind, SettingsKit.tsx), and its rows in the cards of Settings.

import { useState, type ReactNode } from 'react'
import { BehindAt } from './SettingsKit.tsx'

/** Over the whole of the page or the sheet it stands in, its head too. */
export function PushesHere({ children }: { children: ReactNode }) {
  const [at, setAt] = useState<HTMLElement | null>(null)
  return <><BehindAt.Provider value={at}>{children}</BehindAt.Provider><div ref={setAt} className="settings-layer phone pushes-here" /></>
}

/** Rows as those of Settings on a phone. */
export const Cards = ({ children, className = '' }: { children: ReactNode; className?: string }) => <div className={`settings-layer phone cards ${className}`}>{children}</div>
