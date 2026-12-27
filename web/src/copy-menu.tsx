// Copy Text on a row that shows words. Where it has a menu (HoldRow.tsx), that one has it too; where it has none, a hold on the
// row or a right click opens it alone. The words are read when the row is pressed, never as it is drawn, and where there are none
// nothing opens and a right click is the browser's.
import { useRef, useState, type ComponentProps } from 'react'
import { RowSays, textItem, type LateWords, type Says, type Words } from './clipboard.tsx'
import { selectionMenu } from './copy-selection.ts'
import { HoldsLayers, Sheet, usePress, type SheetSpec } from './Sheet.tsx'
export { justText, textItem, type LateWords, type Says, type Words } from './clipboard.tsx'
export { drawnWords, selectionMenu } from './copy-selection.ts'
export { copyItem, copyMessage, fileWords, quoteOf, wholeWords, wordsIn, wordsOf } from './copy-words.ts'

export function useTextMenu(says: Says) {
  const [spec, setSpec] = useState<SheetSpec | null>(null), words = useRef<Words | LateWords | null>(null)
  const press = usePress((at) => setSpec({ at, title: 'Message', headless: true, plain: true, groups: [textItem(words.current)] }), undefined, { within: true })
  const has = (row: HTMLElement) => Boolean(words.current = says(row))
  return {
    press: {
      ...press,
      'data-text-row': '',
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => { if (e.pointerType !== 'mouse' && has(e.currentTarget)) press.onPointerDown(e) },
      onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
        if (e.defaultPrevented) return
        const selection = selectionMenu(e)
        if (selection) e.preventDefault(), setSpec(selection)
        else if (has(e.currentTarget)) press.onContextMenu(e)
      },
    },
    // Beside the row: its taps are not the row's.
    menu: spec && <HoldsLayers.Provider value><Sheet spec={spec} onClose={() => setSpec(null)} /></HoldsLayers.Provider>,
  }
}

/** A row of a list that shows a message, or something else that was said. A menu of its own on a right click (`onContextMenu`) comes first.
 *  `data-card`: its words begin at its edge (hold-row.css). */
export function TextRow({ says, as = 'div', onContextMenu, ...rest }: ComponentProps<'div'> & { says: Says; as?: 'div' | 'button'; [data: `data-${string}`]: unknown }) {
  const { press, menu } = useTextMenu(says), Row = as as 'div'
  return <RowSays.Provider value={says}>{menu}<Row {...(as === 'button' && { type: 'button' })} {...rest} {...press} {...(onContextMenu && { onContextMenu })} /></RowSays.Provider>
}
