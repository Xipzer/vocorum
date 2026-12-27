import type { ReactNode } from 'react'
import { directionOf } from './direction.ts'
import { E } from './emoji.tsx'

/** The app's words and then somebody's, on one line that is cut at its end (`You: …`, `Was: …`). Words from right to left end on
 *  their left: there they have a box of their own after the app's, and it is cut. `by`: whose words they are, before the app's.
 *  `children`: `text` as it is drawn. */
export function Led({ by = '', lead, text, children = text }: { by?: string; lead: ReactNode; text: string; children?: ReactNode }) {
  const way = directionOf(text), his = directionOf(by)
  if (way !== 'rtl' && his !== 'rtl') return <>{by && <E>{by}</E>}{lead}{children}</>
  return <span className="led">{by && <span className="led-by" dir={his}><E>{by}</E></span>}<span className="led-lead">{lead}</span><span dir={way}>{children}</span></span>
}

/** Somebody's title and then the app's words on the same line: the title keeps its place at the row's icon. */
export const Leads = ({ text }: { text: string }) => directionOf(text) === 'rtl' ? <bdi dir="rtl" className="leads">{text}</bdi> : <>{text}</>
