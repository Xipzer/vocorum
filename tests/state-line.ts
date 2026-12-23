// The hub's half of a state read, for tests of the app's: what `src/state-checkpoints.ts` answers for a given state.
import { StateCheckpoints } from '../src/state-checkpoints.ts'

/** Answers `v3…` asks for the state it is given. `anew`: as after a start of the hub, which knows no answer by name. */
export function stateLine(user = 'owner', device = 'phone') {
  let hub = new StateCheckpoints()
  return {
    anew: () => { hub = new StateCheckpoints() },
    answer: (state: object, since: string) => JSON.parse(hub.lost(since, user, device) ? '{"checkpoint":{"v":3,"lost":true}}' : hub.replyPieces({ ...state }, {}, user, device, since)),
  }
}
