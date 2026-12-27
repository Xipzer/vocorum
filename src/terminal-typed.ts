// Whether what the app sends to a shell was typed or pasted. The terminal's screen sends in the same way what nobody typed:
// its answers to a program that asks for the cursor, its kind, size, mode or colours, and the focus and the mouse. Those keep
// no forgotten shell open. The same rule as in Kimaki (its terminal.ts), which counts the 15 minutes too.
// A paste can be 4 MB of anything: no part may be able to share what it takes with the part after it, or one paste holds the hub.

const ANSWERED = /\x1b(?:\[(?:[?>]?[\d;]*(?:[cnRt]|\$y)|\?\d*u|[IO]|<[\d;]+[Mm]|[\d;]+M|M[^]{3})|\][\d;][^\x07\x1b]*(?:\x07|\x1b\\)|P[^\x1b]*\x1b\\)/g
/** Anything beside those answers. */
export const typed = (data: string) => data.replace(ANSWERED, '') !== ''
