import type { ReactNode } from 'react'
import { Icon } from './icons.tsx'

/** Who a line of another agent's is from: a thread, in the pill a mentioned one has, so that it is told from the thread's own steps. */
export const AgentName = ({ children }: { children: ReactNode }) => (
  <b className="agent-name" dir="auto"><Icon name="thread" size={12} /><span>{children}</span></b>
)
