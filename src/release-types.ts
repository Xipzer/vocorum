// A published version as the hub reads it from its commit (git.ts) and the app lists it (web/src/changelog.ts).

/** top: among those that matter most, shown before the others. */
export type News = { text: string; top?: true }
/** news: what a person sees or feels of it. Empty: nothing, or a newer commit says it. Absent: nobody said. */
export type Release = { commit: string; date: string; title: string; notes: string[]; news?: News[] }
