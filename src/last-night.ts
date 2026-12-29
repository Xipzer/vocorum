// The last night of a hub that still runs on the computer it is moved from: made there while nothing is written any more (moved.ts),
// and laid out here in the place of the one that was opened. For the app (bring-back.ts) and for `vocorum restore`.

import { caFiles } from './ca.ts'
import { hubPaths } from './config.ts'
import { goesOn, type Place, savedOnceMore, stays } from './moved.ts'
import { unpack } from './night-copy.ts'

type Night = Awaited<ReturnType<typeof unpack>>

/** `night` is gone once there is another; null, and it is still there, where the other hub could not and goes on. */
export async function lastNight(root: { root: string }, night: Night, { folder, key, now: { name, place }, stopped }: { folder: string; key: () => Promise<string>; now: { name: string; place: Place }; stopped?: () => boolean }): Promise<Night | null> {
  const last = await savedOnceMore(caFiles(hubPaths(night.dir).ca), name, place, {
    take: (after) => unpack(root, folder, { after, ask: key }).catch(() => null), drop: (one) => one.gone(), stopped,
  })
  if (!last) return null
  night.gone()
  // With what is in the new one: the first is no more. Taken away unused, the other hub goes on at once.
  const files = caFiles(hubPaths(last.dir).ca), ends = stays(files, name, place)
  return { ...last, gone: () => {
    ends()
    void goesOn(files, name, place)
    last.gone()
  } }
}
