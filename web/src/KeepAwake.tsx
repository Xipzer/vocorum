// The hub on a laptop is gone whenever that sleeps. Its owner is offered once, among the first steps, to have it stay awake
// while it is plugged in, and takes it back with one press; it is never turned on by itself. The hub does it (src/keep-awake.ts).

import { useEffect, useState } from 'react'
import { api, type Awake } from './api.ts'
import { Fold } from './Fold.tsx'
import { endKept } from './follow.ts'
import { Icon } from './icons.tsx'
import { PressButton } from './PressButton.tsx'
import { useStore } from './store.ts'

/** The hub's computer sleeps, it is the only one, and it can be kept awake from here. Null until that is known, and where it is not so. */
export function useAwake(): { on: boolean; turn: (on: boolean) => Promise<unknown>; failed: boolean } | null {
  const asks = useStore((d) => d.state?.hub_owner === true && d.state.hub_computer?.sleeps === true && d.state.hub_computer.kind === 'Mac' && d.state.machines.length < 2)
  const [now, setNow] = useState<Awake | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!asks) return
    let over = false
    void api.awake().then((next) => { if (!over) setNow(next) }, () => {})
    return () => { over = true }
  }, [asks])
  if (!asks || !now?.can) return null
  const turn = (on: boolean) => {
    setFailed(false)
    return api.keepAwake(on).then(setNow, () => { setFailed(true); return false })
  }
  return { on: now.on, turn, failed }
}

export function AwakeStep() {
  const awake = useAwake()
  // The hub's answer comes after the steps, which make room for it in one move.
  return (
    <Fold open={awake !== null} onGrows={endKept}>{awake && (
      <div className="welcome-step welcome-awake">
        <span className="welcome-icon"><Icon name="monitor" size={20} /></span>
        <span className="welcome-text">
          <b>Keep your Mac awake</b>
          <span role="status">{awake.failed ? 'That did not work. Try again.' : awake.on ? 'On while plugged in, lid open' : 'Reachable while plugged in, lid open'}</span>
        </span>
        <PressButton className={awake.on ? 'button' : 'button success'} onPress={() => awake.turn(!awake.on)}>{awake.on ? 'Turn off' : 'Turn on'}</PressButton>
      </div>
    )}</Fold>
  )
}
