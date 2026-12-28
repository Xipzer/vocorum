import type { ReactNode } from 'react'
import { ErrorPill } from './ErrorPill.tsx'

export { reasonFor } from './failure.ts'

/** Why what he asked for on a page, in a dialog or a form was not done: the pill (ErrorPill.tsx). */
export const FormError = ({ children, ...pill }: Omit<Parameters<typeof ErrorPill>[0], 'children'> & { children: ReactNode }) => children ? <ErrorPill {...pill}>{children}</ErrorPill> : null
