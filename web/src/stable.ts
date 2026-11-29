// Handlers that keep one identity for a component's life and always run the newest ones given,
// so a memoised child is not drawn again for every closure its parent makes anew.

import { useMemo, useRef } from 'react'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handlers = Record<string, (...args: any[]) => unknown>

export function useStable<T extends Handlers>(handlers: T): T {
  const latest = useRef(handlers)
  latest.current = handlers
  return useMemo(() => Object.fromEntries(Object.keys(handlers).map((name) => [name, (...args: unknown[]) => latest.current[name]!(...args)])) as T, [])
}
