
// All bytes sent is not an acknowledgement. Only the caller's confirmation draws the tick.
export function SendMark({ done, failed = false, progress, size = 14 }: { done: boolean; failed?: boolean; progress?: number; size?: number }) {
  const waiting = !done && !failed && progress === undefined
  return (
    <svg className={`send-mark${waiting ? ' pending' : ''}${done ? ' confirmed' : ''}${failed ? ' failed' : ''}`} aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" opacity=".24" />
      <circle className="send-arc" cx="12" cy="12" r="10" transform="rotate(-90 12 12)" pathLength="1" strokeDasharray="1" strokeDashoffset={done || failed ? 0 : 1 - (progress ?? 0.3)} />
      {failed ? <path key="cross" d="M8.6 8.6l6.8 6.8M15.4 8.6l-6.8 6.8" pathLength="1" strokeDasharray="1" strokeDashoffset={0} />
        : <path d="M7 12l3.2 3.2L17 8.6" pathLength="1" strokeDasharray="1" strokeDashoffset={done ? 0 : 1} />}
    </svg>
  )
}
