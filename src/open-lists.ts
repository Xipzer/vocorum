// The parts of the list over a thread's message box (web/src/WaitSection.tsx), and which of them stand open until a person
// says otherwise: what needs him does, what only goes on beside the agent is its name and number. What he folds or opens
// is his, in every thread and on all his devices.

export const OPEN_AT_FIRST = { queue: true, jobs: true, subagents: false, shells: false } as const
export type OpenList = keyof typeof OPEN_AT_FIRST
/** What he chose himself, no more. */
export type OpenLists = Partial<Record<OpenList, boolean>>

export const isOpenList = (id: unknown): id is OpenList => typeof id === 'string' && Object.hasOwn(OPEN_AT_FIRST, id)
