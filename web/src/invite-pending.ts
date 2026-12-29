import { createContext } from 'react'

// Only a submitted invitation can have a matching membership event. The
// outer command needs this fact, never the recipient or their private code.
export const InvitePending = createContext<((active: boolean) => void) | null>(null)
