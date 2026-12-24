import { useContext } from 'react'
import { backgroundOf, BackgroundThread, openBackground } from './background.ts'
import { useStore } from './store.ts'

/** Kimaki's "9 bg shells" in a run's footer: what the agent left running as it rested. */
export const LEFT_RUNNING = /^\d+ bg shells?$/
/** While some of it goes on, a press opens the list over the message box. */
export function LeftRunning({ count }: { count: number }) {
  const thread = useContext(BackgroundThread)
  const on = useStore((d) => backgroundOf(d.sessions[thread]) > 0)
  const words = `${count} in the background`
  return on ? <button type="button" className="link-button meta-beside" onClick={() => openBackground(thread)}>{words}</button> : <span>{words}</span>
}
