// What Talk's voice needs to run on an NVIDIA card, in Best: ONNX Runtime's own library for it, of the version that
// talk-programs/package.json names, and the parts of NVIDIA CUDA 13 and cuDNN that library asks for (the hearing's
// program brings those of CUDA 12). Each comes from its maker. The voice itself is Light's.

import fs from 'node:fs'
import path from 'node:path'
import type { Card } from './talk-best.ts'
import { NO_TELEMETRY } from './talk/libs.ts'
import { takeFromZip } from './zip-take.ts'
import { flushTree } from './whole-file.ts'

const RUNTIME = '1.31.1'
const pypi = (where: string, file: string) => `https://files.pythonhosted.org/packages/${where}/${file}`
const wheel = (name: string, where: string, tags: string, bytes: number, sha256: string) => ({ name: `${name}.whl`, url: pypi(where, `${name}-py3-none-${tags}.whl`), bytes, sha256 })
// The largest first: its archive is gone before the others are unpacked.
const ARCHIVES = [
  wheel('nvidia_cudnn_cu13-9.29.0.40', 'b7/93/026d80a7faa58a6df3e2fbefb68f8951362d62d91ef9a7f2cea3d586612f', 'manylinux_2_27_x86_64', 498_414_755, '281e8733cf5fa4b43c062d39b4286a053567ac21f786de87a7c1794bd5e92c82'),
  wheel('nvidia_cublas-13.11.0.59', '04/00/2e4c5fea10635a4c722f5d6e6b854ab6846ece521c0f78c6fe873a84e937', 'manylinux1_x86_64.manylinux_2_5_x86_64', 401_110_711, 'f174229685d908a1c98313d1ac6c9acb7e5072d6c8c3830c237deb8ea3789ad8'),
  { name: `onnxruntime-gpu-${RUNTIME}.nupkg`, url: `https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime.gpu.linux/${RUNTIME}/microsoft.ml.onnxruntime.gpu.linux.${RUNTIME}.nupkg`, bytes: 244_926_281, sha256: 'cfb5315b87f812d8d91194075eb4aab3cbfd97a932f2b56c9bfa41e36087c4a2' },
  wheel('nvidia_curand-10.4.5.76', 'ba/87/2019ee052c035e2e7d41bfd2c9eee424972b547113d6f2583d5ffb52dd95', 'manylinux_2_27_x86_64', 77_289_393, '7a1dc0a6779b2a2f16822b420f36b2c6b1e67efb9f498af913cd21a8acfda16b'),
  wheel('nvidia_cuda_runtime-13.5.76', '88/50/3e587a53bc63b696945a9d40b61c30d4bf96d811883fd84f0b745a3981ce', 'manylinux2014_x86_64.manylinux_2_17_x86_64', 2_510_506, '9b23c3a1cfd00e47ab730c5f74c5ae75521feb803bf4e65b7870e8b6bbff5f13'),
]
export const CARD_VOICE_BYTES = ARCHIVES.reduce((sum, a) => sum + a.bytes, 0)
/** Its archives need no room beyond this: each goes once it is unpacked. */
export const CARD_VOICE_DISK_BYTES = 2.4e9
/** Free on the card before the voice goes there: what it takes there itself (measured), so that it does not press others out. */
export const CARD_VOICE_MB = 1_300

const PROVIDERS = ['libonnxruntime_providers_cuda.so', 'libonnxruntime_providers_shared.so']
/** Its libraries, and each maker's licence beside them. */
function taken(archive: string) {
  return (name: string) => {
    const file = path.posix.basename(name)
    if (/^(LICENSE|ThirdPartyNotices)(\.txt)?$/.test(file)) return `${archive}.${file}`
    return PROVIDERS.includes(file) || /^lib(cublas|cublasLt|cudart|curand|cudnn\w*)\.so\.\d+$/.test(file) ? file : null
  }
}

export const cardVoiceIn = (best: string) => path.join(best, `voice-${RUNTIME}`)
export const hasCardVoice = (best: string) => fs.existsSync(cardVoiceIn(best))

type Fetch = typeof import('./fetch-file.ts').fetchFile
/** `got`: bytes of CARD_VOICE_BYTES that are here. Broken off, it goes on where it stopped. */
export async function fetchCardVoice(best: string, fetchFile: Fetch, got: (bytes: number) => void = () => {}): Promise<void> {
  if (hasCardVoice(best)) return
  const part = `${cardVoiceIn(best)}.part`
  fs.mkdirSync(part, { recursive: true })
  const { bavail, bsize } = fs.statfsSync(part)
  if (bavail * bsize < CARD_VOICE_DISK_BYTES) throw new Error(`the voice needs ${CARD_VOICE_DISK_BYTES / 1e9} GB of disk to run on the graphics card, and ${((bavail * bsize) / 1e9).toFixed(1)} GB are free`)
  let here = 0
  for (const archive of ARCHIVES) {
    const done = path.join(part, `${archive.name}.done`), file = path.join(part, archive.name)
    if (!fs.existsSync(done)) {
      if (!fs.existsSync(file)) await fetchFile(archive, file, (bytes) => got(here + bytes))
      await takeFromZip(file, part, taken(archive.name))
      await flushTree(part)
      fs.writeFileSync(done, '')
      fs.rmSync(file)
    }
    got((here += archive.bytes))
  }
  for (const archive of ARCHIVES) fs.rmSync(path.join(part, `${archive.name}.done`))
  fs.renameSync(part, cardVoiceIn(best))
}

/** Starts it there, or says why it cannot. Nothing is fetched for that: a setup does it, where he saw the size and the
 *  licences. An installation from before its voice ran on the card has the processor's until then. */
export async function startCardVoice<T>(best: string, programs: string, look: () => Promise<Card | null>, start: (surroundings: Record<string, string>) => Promise<T>): Promise<T> {
  if (!hasCardVoice(best)) throw new Error('what it needs there was not downloaded yet; Setup and health offers it')
  const found = await look()
  if (!found) throw new Error('there is none, or its driver is missing')
  if (found.freeMb < CARD_VOICE_MB) throw new Error(`other programs leave ${found.freeMb} MB of its memory`)
  return start(readyCardVoice(best, programs))
}

/** ONNX Runtime looks for its library beside itself. What the voice program needs in its surroundings to find the rest. */
export function readyCardVoice(best: string, programs: string): Record<string, string> {
  const bin = path.join(programs, 'node_modules/onnxruntime-node/bin')
  const runtime = path.join(bin, fs.readdirSync(bin)[0]!, 'linux/x64')
  for (const name of PROVIDERS) {
    fs.rmSync(path.join(runtime, name), { force: true })
    fs.symlinkSync(path.join(cardVoiceIn(best), name), path.join(runtime, name))
  }
  return { ...NO_TELEMETRY, TALK_CARD: '1', LD_LIBRARY_PATH: [cardVoiceIn(best), process.env['LD_LIBRARY_PATH']].filter(Boolean).join(':') }
}
