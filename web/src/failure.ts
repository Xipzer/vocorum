// The words of a failure (Xipz, 20 Dec 13:14): what failed in a few words, detail only when it changes what he
// would do. Shared by every error the app shows (ErrorNote.tsx).

// A reason worth his line, in our words: a cause we know (no access, a file too large, no connection) is said
// the one way below. Anything else, a server's sentence or an engine's ("Load failed", "The network connection
// was lost.", an SSL complaint, a status code), is not his to read: the note says only what failed, and the
// raw reason is its title. An allow-list, so a string no one has seen yet can never reach his line.
const KNOWN: [RegExp, string][] = [
  [/failed to fetch|load failed|network ?error|network connection was lost|internet connection appears to be offline|not connected to the internet|\b(ssl|tls)\b|secure connection|certificate|ECONN\w*|ETIMEDOUT|timed? ?out|could not connect|can['’]t reach the hub|couldn’t connect to the hub/i, 'Couldn’t connect to the hub.'],
  [/missing permissions|cannot send( messages)? here|don['’]t have permission|no permission|not permitted/i, 'You can’t post here.'],
  [/too large|payload too big|file size/i, 'The file is too large.'],
  [/rate ?limit|too many requests|slow ?mode/i, 'Too many at once. Wait a moment.'],
  [/microphone stopped/i, 'The microphone stopped.'],
  [/thread (is )?(archived|locked|closed)/i, 'The thread is closed.'],
  [/thread access changed/i, 'Thread access changed.'],
  [/account changed/i, 'The account changed.'],
  [/damaged on this device/i, 'It was damaged on this device.'],
]
export const reasonFor = (why: string | undefined) => (why ? KNOWN.find(([cause]) => cause.test(why))?.[1] : undefined)
