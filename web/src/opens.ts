// A line of the first steps that opens in place (FirstSteps.tsx, Extras.tsx). What he opened stays open for him, on all his
// devices (src/open-lists.ts); one that another of them opens is open here the next time he comes.
import { useCallback, useRef, useState } from 'react'
import { OPEN_AT_FIRST, type OpenList } from '../../src/open-lists.ts'
import { store } from './store.ts'
import { unfold } from './unfold.ts'

export function useOpens(list: OpenList) {
  const head = useRef<HTMLDivElement & HTMLButtonElement>(null)
  const [all, setAll] = useState(() => store.data.state?.open_lists?.[list] ?? OPEN_AT_FIRST[list])
  const open = useCallback((next: boolean) => {
    if (!head.current) return
    unfold(head.current, () => setAll(next), true)
    store.setOpenList(list, next)
  }, [list])
  return { head, all, open }
}
