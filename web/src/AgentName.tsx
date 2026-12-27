import type { ReactNode } from 'react'
import { Icon } from './icons.tsx'

/** Who a line of another agent's is from, where that leads nowhere: bold, as "5 steps" is. A thread's name leads there (WriterThread, Chat.tsx). */
export const AgentName = ({ children }: { children: ReactNode }) => (
  <b className="writer-name" dir="auto"><Icon name="linked" size={12} /><span>{children}</span></b>
)
