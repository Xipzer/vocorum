// The one count badge: red (the danger fill) for what asks for him, grey (quiet) for a count
// that only says how many (Scheduled, healthy services). Where it sits belongs to its place.
export function CountBadge({ count, quiet = false, className = '', label }: { count: number; quiet?: boolean; className?: string; label?: string }) {
  if (count <= 0) return null
  return <span aria-label={label} className={`count-badge num${quiet ? ' quiet' : ''}${count > 99 ? ' capped' : ''}${className ? ` ${className}` : ''}`}>{count > 99 ? '99+' : count}</span>
}
