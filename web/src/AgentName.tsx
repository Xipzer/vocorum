import type { ReactNode } from 'react'
import { Icon } from './icons.tsx'

/** Who another agent's words are from, where that leads nowhere: the block of a thread's name (WriterThread, Chat.tsx) in grey. A press on it is one on what it stands in. */
export const AgentName = ({ children }: { children: ReactNode }) => (
  <b className="mention muted-mention writer-name" dir="auto"><Icon name="linked" size={12} /><span dir="auto">{children}</span></b>
)
