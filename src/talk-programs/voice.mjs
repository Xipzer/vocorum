// The voice of `vocorum talk`: a program of its own, on a local port. POST /speak {text, voice} answers with the
// sound at that voice's own pace, 24 kHz mono 32 bit floats. `voice` is one of Kokoro's names (af_heart). It runs on what
// `vocorum talk setup` fetched beside it: Kokoro's model (Apache 2.0) and phonemizer, which holds eSpeak NG (GPL 3).
//
//   node voice.mjs <model> <its sounds> <the folder of the voices>     TALK_KEY: the key every request carries
//   TALK_CARD: it runs on the NVIDIA card, or not at all (talk-card.ts)
// It prints {"port": n} when it is ready, and ends when its input is closed.

import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import * as ort from 'onnxruntime-node'
import { phonemize } from 'phonemizer'

const [model, soundsFile, voices] = process.argv.slice(2)
const key = process.env.TALK_KEY
if (!voices || !key) throw new Error('usage: TALK_KEY=... node voice.mjs <model> <its sounds> <the folder of the voices>')
process.stdin.resume().on('end', () => process.exit(0))

const card = !!process.env.TALK_CARD
// ONNX Runtime says first where in its own code it was, and last what was the matter.
const why = (error) => String(error?.message).split('\n')[0].slice(-200)
const failed = (error) => {
  console.error('the voice could not start:', why(error))
  process.exit(1)
}
const MOST = 480 // sounds the model takes at once are 510, with some room
// The room it takes on the card grows with its longest sentence and is kept: 1.1 GB up to here, and to 2 GB beyond.
const USUAL = card ? 110 : MOST
const vocab = JSON.parse(fs.readFileSync(soundsFile, 'utf8')).model.vocab
const known = new Map()
function stylesOf(voice) {
  if (!/^[a-z]{2}_[a-z]+$/.test(voice)) throw new Error('no such voice')
  if (!known.has(voice)) {
    const file = fs.readFileSync(path.join(voices, `kokoro-${voice.replace('_', '-')}.bin`))
    known.set(voice, new Float32Array(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength)))
  }
  return known.get(voice)
}
// A quarter of a large processor: a sentence of 5 s took 0.62 s with 8 threads and 0.72 s with 4.
// More of them than there are processors only cost time.
const cores = os.availableParallelism()
const threads = Math.min(8, cores, Math.max(4, cores >> 2))
const open = (file) => ort.InferenceSession.create(file, {
  ...(card && { executionProviders: ['cuda', 'cpu'], enableMemPattern: false, logSeverityLevel: 4 }),
  intraOpNumThreads: threads,
  interOpNumThreads: 1,
  extra: { session: { intra_op: { allow_spinning: '0' }, ...(card && { use_device_allocator_for_initializers: '1' }) } },
})
// By the twin of the model (src/talk/aside.ts); one that does not open goes, and the model itself is opened.
const session = await open(model).catch((error) => {
  if (!model.endsWith('.aside')) throw error
  fs.rmSync(model, { force: true })
  return open(model.slice(0, -'.aside'.length))
}).catch(failed)

// eSpeak drops the punctuation, which the model speaks by: it goes back between the pieces.
async function sounds(text) {
  const out = []
  for (const piece of text.split(/([.,!?]+(?=\s|$))/)) {
    if (/^[.,!?]+$/.test(piece)) out.push(piece[0])
    else if (piece.trim()) out.push(`${out.length ? ' ' : ''}${(await phonemize(piece.trim(), 'en-us')).join(' ')}`)
  }
  // Kokoro's own spelling of some of eSpeak's sounds.
  return out.join('').replace(/ʲ/g, 'j').replace(/r/g, 'ɹ').replace(/x/g, 'k').replace(/ɬ/g, 'l')
}

// A long sentence is said in parts, cut at a pause; one that is longer than the model takes, also between words.
function parts(tokens) {
  const out = []
  while (tokens.length > USUAL) {
    const pauseBy = (most) => Math.max(...[',', ';', ':'].map((c) => tokens.lastIndexOf(vocab[c], most)))
    const usual = pauseBy(USUAL)
    if (usual <= 0 && tokens.length <= MOST) break
    const pause = usual > 0 ? usual : pauseBy(MOST)
    const at = pause > 0 ? pause : tokens.lastIndexOf(vocab[' '], MOST)
    out.push(tokens.splice(0, at > 0 ? at + 1 : MOST))
  }
  return tokens.length ? [...out, tokens] : out
}

async function speak(text, voice, wanted) {
  const styles = stylesOf(voice)
  const sound = []
  for (const tokens of parts([...(await sounds(text))].map((c) => vocab[c]).filter((t) => t !== undefined))) {
    if (!wanted()) return null
    const style = styles.slice(tokens.length * 256, (tokens.length + 1) * 256)
    const { waveform } = await session.run({
      input_ids: new ort.Tensor('int64', BigInt64Array.from([0, ...tokens, 0], BigInt), [1, tokens.length + 2]),
      style: new ort.Tensor('float32', style, [1, 256]),
      speed: new ort.Tensor('float32', [1], [1]),
    })
    sound.push(Buffer.from(waveform.data.buffer, waveform.data.byteOffset, waveform.data.byteLength))
  }
  return Buffer.concat(sound)
}

let turn = Promise.resolve()
const server = http.createServer((req, res) => {
  const answer = (status, body = '') => res.writeHead(status).end(body)
  if (req.headers.authorization !== `Bearer ${key}`) return answer(401)
  if (req.method !== 'POST' || req.url !== '/speak') return answer(404)
  let body = ''
  req.setEncoding('utf8').on('data', (chunk) => {
    body += chunk
    if (body.length > 20_000) req.destroy()
  })
  req.on('end', () => {
    // One after another; what is no longer waited for (he spoke over it) is not made.
    const wanted = () => !res.destroyed
    turn = turn.then(async () => {
      if (!wanted()) return
      const { text, voice } = JSON.parse(body)
      const sound = await speak(String(text), String(voice), wanted)
      if (sound) answer(200, sound)
    }).catch((error) => {
      console.error('the voice failed:', why(error))
      if (!res.headersSent) answer(500)
    })
  })
})
await speak('Ready.', 'af_heart', () => true).catch(failed) // the first run is the slow one
server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({ port: server.address().port })))
