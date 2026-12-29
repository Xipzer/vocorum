import { awayAround, useComputer } from './computer-away.ts'
import { useMachineName } from './store.ts'

/** Under the answers of a question whose computer is away: in the chat and in every list that offers them. */
export function AnswersAway({ machine }: { machine: string }) {
  const [before, after] = awayAround(useComputer(machine))
  return <div className="answers-away" role="status">{before}{useMachineName()(machine)}{after}</div>
}
