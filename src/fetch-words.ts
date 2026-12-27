// Why something that was asked for in the app could not be fetched or set up (Talk, voice notes), in words for a person: what
// happened and what helps, without the names of files and programs. The error itself is in the job's log. What waits and
// goes on by itself has its own words (goes-on.ts).

import { whyWaits } from './goes-on.ts'

export function whyNot(error: unknown): string {
  const said = error instanceof Error ? error.message : ''
  const waits = whyWaits(error)
  if (waits === 'room') return "The disk of the hub's computer is full."
  if (waits === 'net') return "The hub's computer has no way to the internet now."
  if (/vocorum restart/.test(said)) return 'The hub was restarting. Try again.'
  if (/ answered \d{3}\b/.test(said)) return 'The site it is downloaded from does not give it now. Try again later: it goes on where it stopped.'
  if (/not the file it should be/.test(said)) return 'What was downloaded is damaged, and was thrown away. Try again.'
  // A program's own words, a path or a code tell him nothing.
  if (!said || /^Command failed|could not be downloaded:|(?:^|\s)(?:\/|[A-Z]:\\)\S|\bE[A-Z]{4,}\b/.test(said)) return 'It could not be set up. Try again. If it stops here once more, ask your agent to look at it.'
  return said
}
