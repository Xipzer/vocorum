import { useEffect, useState, type ComponentProps } from 'react'
import { below, HoldsLayers, Sheet, type SheetAction, type SheetAt } from './Sheet.tsx'
import { useStore } from './store.ts'

/** A control and the menu of what it filters by (`menu` names it): the menu stays as rows are
 *  ticked, each saying so itself (SheetAction.stays), until he closes it. */
export function FilterMenu({ menu, rows, align, ...control }: { menu: string; rows: SheetAction[][]; align?: 'start' | 'end' } & ComponentProps<'button'>) {
  const [at, setAt] = useState<SheetAt | null>(null)
  const access = useStore((d) => d.accessVersion)
  useEffect(() => setAt(null), [access])
  return (
    <>
      <button {...control} type="button" aria-haspopup="menu" aria-expanded={Boolean(at)} onClick={(e) => setAt(below(e.currentTarget, align))} />
      {at && (
        <HoldsLayers.Provider value>
          <Sheet opening={at} onClose={() => setAt(null)} spec={{ title: menu, tablet: true, at, groups: rows }} />
        </HoldsLayers.Provider>
      )}
    </>
  )
}
