// The films and pictures taken out of a page (page-parts.ts) are under the page's own signed link, and that link is new every
// time the page is asked for, also for one a device has kept. So the kept words say this in its place, as long as it is, and
// whoever hands them out fills it in: the hub for a page opened by its address, the app for one it writes into a frame.
export const UNSIGNED = `ex=${'0'.repeat(8)}&hm=${'0'.repeat(32)}`

/** `sign`: the query of the page's own link. */
export const signed = (words: string, sign: string) => words.replaceAll(UNSIGNED, sign)
