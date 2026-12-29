// An outline says that something is on its way. Once the app says that there is no connection, nothing is: then its shapes
// go and one line says so. The room stays, so nothing beside it moves, and what comes takes it by itself as the hub answers.

import { useRef } from 'react'
import { useAwaySaid } from './hub-away.ts'

/** For what holds an outline (outlines.css). It stays until what comes is here: the shapes would come back for a moment only. */
export function useNotHere(): true | undefined {
  const said = useRef(false)
  if (useAwaySaid()) said.current = true
  return said.current || undefined
}

/** `what`: with its verb. */
export const notHere = (what: string) => `${what} not on this device yet.`

export const NotHere = ({ what = 'This is' }: { /** With its verb. */ what?: string }) => <p className="not-here">{notHere(what)}</p>
