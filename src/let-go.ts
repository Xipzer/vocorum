import type http from 'node:http'
import { pipeline, type Readable } from 'node:stream'

/** What is read goes to whoever asked. One who leaves before the end (a player does, at every jump) lets go of it too: with `.pipe` a
 *  file stays open for as long as the hub runs. What cannot be read on cuts the answer off. */
export function give(from: Readable, res: http.ServerResponse) {
  pipeline(from, res, () => {})
}
