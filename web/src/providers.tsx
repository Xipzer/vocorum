// A model's maker at a glance: a small mark in the maker's colour and a shape of its own, so
// Anthropic, OpenAI, Google and the rest tell apart in a list without reading. Drawn here (simple
// shapes, no logos copied). What has no maker's mark has one of three plain ones in the text colour, on
// the same grid and stroke: a machine's own model a chip, a router (OpenRouter and the like) two crossing
// arrows, any other endpoint (a custom one in opencode.json) a plug.
// The colours are tokens (--maker-*, 01-tokens-base.css), given to each mark by its class
// (67-thread-card-bulk.css): none is written here.

import type { ThreadModel } from './api.ts'

// Who made a model, without its marks: makers.ts, which plain .ts code (plans.ts) reads too.
import { makerName, makerOf, type Maker } from './makers.ts'
export { makerName, makerOf, type Maker } from './makers.ts'

/** A model id as people write it: claude-opus-5-5 is Claude Opus 5.5, gpt-6.2-astra GPT-6.2 Astra. */
export function modelName(model: Pick<ThreadModel, 'id' | 'name'>) {
  if (model.name) return model.name
  const gpt = /^gpt-(\d+(?:\.\d+)*)(?:-([a-z][a-z\d-]*))?$/i.exec(model.id)
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ' ' + gpt[2].split('-').map(cap).join(' ') : ''}`
  const named = /^(claude|gemini|grok|mistral|deepseek|llama)-(.+)$/i.exec(model.id)
  if (!named) return model.id
  // Trailing number parts are a version, opus-5-5 is Opus 5.5; the day it was made is not.
  const words = named[2]!.replace(/-\d{8}$/, '').split('-')
  const version: string[] = []
  while (words.length && /^\d+$/.test(words.at(-1)!)) version.unshift(words.pop()!)
  return [cap(named[1]!), ...words.map(cap), version.join('.')].filter(Boolean).join(' ')
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** The maker's mark: 16px by default, in its own colour on any theme. */
/** `decorative`: its maker's name stands beside it. */
export function ProviderMark({ model, size = 16, decorative = false }: { model: Pick<ThreadModel, 'id' | 'provider'>; size?: number; decorative?: boolean }) {
  const maker = makerOf(model)
  const label = decorative ? '' : makerName(model)
  return (
    <svg className={`provider-mark ${maker}`} width={size} height={size} viewBox="0 0 16 16" role="img" aria-label={label || undefined} aria-hidden={label ? undefined : true}>
      {maker === 'anthropic' && (
        // A burst of eight rays.
        <g stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M8 1.5v13M1.5 8h13M3.4 3.4l9.2 9.2M12.6 3.4l-9.2 9.2" />
        </g>
      )}
      {maker === 'openai' && (
        // A six-petal knot, in the text colour as theirs is black or white.
        <g fill="none" stroke="currentColor" strokeWidth="1.5">
          <ellipse cx="8" cy="8" rx="6.2" ry="2.6" />
          <ellipse cx="8" cy="8" rx="6.2" ry="2.6" transform="rotate(60 8 8)" />
          <ellipse cx="8" cy="8" rx="6.2" ry="2.6" transform="rotate(120 8 8)" />
        </g>
      )}
      {maker === 'google' && (
        // A four-pointed sparkle.
        <path d="M8 0.8C8.6 5 11 7.4 15.2 8 11 8.6 8.6 11 8 15.2 7.4 11 5 8.6 0.8 8 5 7.4 7.4 5 8 0.8Z" fill="currentColor" />
      )}
      {maker === 'xai' && <path d="M3 2.5l10 11M13 2.5l-4 4.4M7 9.1l-4 4.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />}
      {maker === 'mistral' && (
        // Their M in blocks, on seven columns and five rows, each row a deeper orange.
        <g>
          <path className="mistral-1" d="M3 3h2v2H3zM11 3h2v2h-2z" />
          <path className="mistral-2" d="M3 5h4v2H3zM9 5h4v2H9z" />
          <path className="mistral-3" d="M3 7h10v2H3z" />
          <path className="mistral-4" d="M3 9h2v2H3zM7 9h2v2H7zM11 9h2v2h-2z" />
          <path className="mistral-5" d="M1 11h6v2H1zM9 11h6v2H9z" />
        </g>
      )}
      {maker === 'deepseek' && <path d="M2 9.5c2.5 3.5 8.5 3.8 11-.5.7-1.3 1-2.6 1-4-1.2 1.2-2.6 1.7-4 1.5-2.7-.3-5 1-8 3Z" fill="currentColor" />}
      {maker === 'meta' && <path d="M2 10.5c0-3.5 1.6-6 3.2-6 2.6 0 3.6 6.5 5.6 6.5 1.4 0 2.2-1.5 2.2-3.5s-.8-3.5-2.2-3.5C8.8 4 7.8 10.5 5.2 10.5 3.6 10.5 2 9.3 2 7.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />}
      {maker === 'local' && (
        // A chip: a model served by one of his machines.
        <g fill="none" stroke="currentColor" strokeWidth="1.4">
          <rect x="4" y="4" width="8" height="8" rx="1.5" />
          <path d="M6.5 1.8v2.2M9.5 1.8v2.2M6.5 12v2.2M9.5 12v2.2M1.8 6.5h2.2M1.8 9.5h2.2M12 6.5h2.2M12 9.5h2.2" strokeLinecap="round" />
        </g>
      )}
      {maker === 'router' && (
        // Two crossing arrows: a service that routes to many makers' models.
        <g fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2 4.5h3.2l5.6 7H14M2 11.5h3.2l5.6-7H14" />
          <path d="M12 2.5l2 2-2 2M12 9.5l2 2-2 2" />
        </g>
      )}
      {maker === 'custom' && (
        // A plug: an endpoint of his own choosing.
        <g fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 1.8v3M10 1.8v3" />
          <path d="M3.8 4.8h8.4v2.4a4.2 4.2 0 0 1-8.4 0Z" />
          <path d="M8 11.4v2.8" />
        </g>
      )}
    </svg>
  )
}
