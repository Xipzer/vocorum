// The packages the Talk bot runs on are not Vocorum's own: `vocorum talk setup` fetches them into the
// talk folder (programs.ts), and they are loaded from there.

import type { ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import type * as Voice from '@discordjs/voice'
import type * as Discord from 'discord.js'
import { newOpus, type Opus, type OpusScript } from '../opus.ts'

let load = createRequire(import.meta.url)

/** ONNX Runtime tells Microsoft of its use and keeps an id of this computer in the home folder, unless this is set before
 *  it is loaded. In a thread process.env is a copy it does not see, so the program sets it before it starts one. */
export const NO_TELEMETRY = { ORT_DISABLE_TELEMETRY: '1' }

export function loadFrom(dir: string) {
  Object.assign(process.env, NO_TELEMETRY)
  load = createRequire(path.join(dir, 'package.json'))
}

export const voiceLib = () => load('@discordjs/voice') as typeof Voice
export const discordLib = () => load('discord.js') as typeof Discord

export type OpusDecoder = Omit<Opus, 'encode'>
/** At 48,000 a packet of 60 ms would not fit its place. */
export const opusDecoder = (rate: 16000): OpusDecoder => newOpus(load('opusscript') as OpusScript, rate)
export type OpusEncoder = Omit<Opus, 'decode'>
export const opusEncoder = (rate: 24000): OpusEncoder => newOpus(load('opusscript') as OpusScript, rate, 2049 /* AUDIO */)

type Tensor = { data: Float32Array | BigInt64Array | Int32Array; dims: number[] }
export type Model = { run(feeds: Record<string, unknown>): Promise<Record<string, Tensor>> }
type Onnx = {
  InferenceSession: { create(file: string, options: object): Promise<Model> }
  Tensor: new (type: 'float32' | 'int64' | 'int32', data: Tensor['data'], dims: number[]) => Tensor
}
export const onnx = () => load('onnxruntime-node') as Onnx

export const openModel = (file: string, threads: number) =>
  onnx().InferenceSession.create(file, { intraOpNumThreads: threads, interOpNumThreads: 1, enableCpuMemArena: false, extra: { session: { intra_op: { allow_spinning: '0' } } } })

/** Asks a program to end and waits until it has: one that is computing ends after that, one that hangs is killed. */
export const endProgram = (program: ChildProcess, ask: () => void, within = 5000) => new Promise<void>((resolve) => {
  if (!program.pid || program.exitCode !== null || program.signalCode !== null) return resolve()
  const late = setTimeout(() => program.kill('SIGKILL'), within)
  program.once('exit', () => (clearTimeout(late), resolve()))
  ask()
})

export const log = (...words: string[]) => console.log(new Date().toISOString(), ...words)
