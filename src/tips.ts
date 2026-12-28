// Tips: a line that teaches a gesture. For each person, on all his devices: at most TIP_TIMES times, and never again once
// he did it by himself. A line that says what is (what letting go would lose, what a place is for) is no tip.
//
//   send-ways   Hold Send for more ways            send-slide  how the held menu is used
//   record      how the microphone is held         talk        how a muted one is
//   pin         who can pin, under no pins         find        the switcher's signs
//   viewer-zoom how a picture in a Workspace page is zoomed (the page's kit draws it)
//   order       how a channel or a role is moved in a phone's Settings

export const TIPS = ['send-ways', 'send-slide', 'record', 'talk', 'pin', 'find', 'viewer-zoom', 'order'] as const
export type Tip = (typeof TIPS)[number]
export const TIP_TIMES = 3
/** Kept beside the tips' counts: he wants none. */
export const TIPS_OFF = 'off'
/** How often each was shown to him; TIP_TIMES also where he did it before that. */
export type TipCounts = Partial<Record<Tip | typeof TIPS_OFF, number>>

export const isTip = (id: unknown): id is Tip => TIPS.includes(id as Tip)
/** Whether a tip is still to be shown. Counts not known (an older hub, a guest) show none. */
export const tipDue = (counts: TipCounts | undefined, id: Tip) => Boolean(counts) && !counts![TIPS_OFF] && (counts![id] ?? 0) < TIP_TIMES
