import type { ReactNode } from 'react'
import { Icon } from './icons.tsx'

/** Who another agent's words are from, where that leads nowhere: the block of a thread's name (WriterThread, Chat.tsx) in grey. A press on it is one on what it stands in. */
/** `friend`: another person's agent, with a mark and a colour of its own (--friend-text). */
export const AgentName = ({ children, friend }: { children: ReactNode; friend?: boolean }) => (
  <b className={`mention muted-mention writer-name${friend ? ' of-friend' : ''}`} dir="auto"><Icon name={friend ? 'linked-friend' : 'linked'} size={12} /><span dir="auto">{children}</span></b>
)
