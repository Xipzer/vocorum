import { useEffect } from 'react'
import { WalkSteps } from '../parts.ts'
import { here, useWalk } from './walk.ts'

/** Mounted once by the app: a walkthrough that runs is drawn over it (Walk.tsx). */
export function WalkHost({ open, list, chat }: { open: (id: string) => void; list: () => void; chat: string | null | undefined }) {
  const run = useWalk()
  Object.assign(here, { open, list })
  useEffect(() => { if (chat) here.last = chat }, [chat])
  return run && <WalkSteps run={run} />
}
