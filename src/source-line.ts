// The line under a prompt that came from another thread or computer (Kimaki src/session-links.ts, sourceLine). By itself, and
// without the hub, as writer-in.ts: the app takes the words of a list's line from preview-text.ts, which needs this.

export const FROM = /^-# from (.+?)(?: · thread (\d{17,20}))?(?: · session (ses_\w+))?$/gm

/** The thread that one of several taken together says it is from: also with the names of its files behind the line. */
export const threadOf = (part: string) => [...part.matchAll(/^-# from .+? · thread (\d{17,20})\b/gm)].at(-1)?.[1]

/** Prompts written out for another agent, whom Kimaki calls CLI, and queued ones taken together. A person's has his name there,
 *  and the line under it is his own words. */
export const WRITTEN = /^-# » (?:\*\*CLI:\*\*|Queued message|Merged \d+ queued messages)/

// Also with the names of its files behind it, or cut short.
const TOLD = /^(?:-# )+from .+? · (?:thread|session)\b.*$/gm

/** Such a prompt without the line that says where it comes from. */
export const withoutLines = (content: string) => (WRITTEN.test(content) ? content.replace(TOLD, '').trimEnd() : content)
