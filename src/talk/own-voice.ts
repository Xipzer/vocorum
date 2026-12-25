// A voice server of his own in place of Talk's: any that speaks as OpenAI's does (POST /v1/audio/speech).
// VOCORUM_TALK_VOICE is its address, and the query of it goes into each request:
// http://127.0.0.1:8000/v1/audio/speech?model=kokoro&voice=af_heart
// Where that voice is one of Kokoro's, a voice chosen in the app takes its place.

import { log } from './libs.ts'
import type { Voice } from './mouth.ts'
import { isKokoro } from './voices.ts'

const AT_MOST_MS = 10_000
/** Such servers unload a voice that rests for some minutes, and the next sentence then takes many seconds. */
const RESTS_MS = 200_000

/** Not the words of an error of fetch: they can hold the address. */
const kind = (error: Error) => (error instanceof Refusal ? error.message : ((error.cause as { code?: string } | undefined)?.code ?? error.name))
class Refusal extends Error {}

/** `otherwise` says what it cannot. `inUse`: a talk is open, so it is kept loaded. `chosen`: the voice picked in the app. */
export function ownVoice(address: string, otherwise: Voice, inUse: () => boolean, chosen: () => string | null = () => null, restsMs = RESTS_MS): { voice: Voice; wake(): void } | null {
  const url = URL.parse(address)
  // fetch takes no name and password in an address.
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) {
    log("talk: VOCORUM_TALK_VOICE is not an address Talk can use (http or https, without a name and password), so Talk's own voice speaks")
    return null
  }
  const asks = Object.fromEntries([...url.searchParams].map(([name, value]) => [name, name !== 'model' && name !== 'voice' && /^\d+(\.\d+)?$/.test(value) ? Number(value) : value]))
  url.search = ''
  let last = -Infinity

  const make: Voice = async (input, signal) => {
    last = performance.now()
    const picked = isKokoro(asks['voice']) ? chosen() : null
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...asks, ...(picked && { voice: picked }), input, response_format: 'pcm' }), signal })
    if (!response.ok) throw new Refusal(`it answered ${response.status}`)
    // 16 bit at 24 kHz, as VOICE_RATE.
    const bytes = await response.arrayBuffer()
    return Float32Array.from(new Int16Array(bytes, 0, bytes.byteLength >> 1), (v) => v / 32768)
  }
  const wake = () => void make('Okay.', AbortSignal.timeout(60_000)).catch((error: Error) => log('talk: your own voice does not answer:', kind(error)))
  setInterval(() => inUse() && performance.now() - last > restsMs && wake(), restsMs / 10).unref()

  return {
    wake,
    voice: async (text, signal) => {
      try {
        return await make(text, AbortSignal.any([signal, AbortSignal.timeout(AT_MOST_MS)]))
      } catch (error) {
        if (signal.aborted) throw error
        log("talk: your own voice failed, so Talk's says this sentence:", kind(error as Error))
        return otherwise(text, signal)
      }
    },
  }
}
