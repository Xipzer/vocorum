/** A number of messages as every badge and row shows it. */
export const atMost = (n: number) => (n > 99 ? '99+' : n)
export const mentionsSaid = (n: number) => `${n} ${n === 1 ? 'mention' : 'mentions'}`

// The one count badge: red (the danger fill) for what asks for him, grey (quiet) for a count
// that only says how many (Scheduled, healthy services). Where it sits belongs to its place.
export function CountBadge({ count, quiet = false, className = '', label }: { count: number; quiet?: boolean; className?: string; label?: string }) {
  if (count <= 0) return null
  return <span aria-label={label} className={`count-badge num${quiet ? ' quiet' : ''}${count > 99 ? ' capped' : ''}${className ? ` ${className}` : ''}`}>{atMost(count)}</span>
}
