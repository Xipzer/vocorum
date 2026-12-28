import type { ReactNode } from 'react'

/** What every row of Services holds: its state, its name and since when, a second line where it has one, and at its end what it takes. */
export function ServiceLine({ dot, state, name, meta, about, under, end }: { dot: string; state?: string; name: ReactNode; meta?: ReactNode; about?: ReactNode; under?: ReactNode; end?: ReactNode }) {
  return <>
    <i className={`st ${dot}`} {...(state ? { role: 'img', 'aria-label': state } : {})} />
    <span className="service-words">
      <span className="service-line"><b dir="auto">{name}</b>{meta && <span className="service-meta num">{meta}</span>}{about && <span className="service-about" dir="auto">{about}</span>}</span>
      {under}
    </span>
    {end && <span className="service-memory num">{end}</span>}
  </>
}
