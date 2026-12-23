// The packages the Talk bot runs on are not Vocorum's own: `vocorum talk setup` fetches them into the
// talk folder (programs.ts), and they are loaded from there.

import { createRequire } from 'node:module'
import path from 'node:path'
import type * as Voice from '@discordjs/voice'
import type * as Discord from 'discord.js'

let load = createRequire(import.meta.url)

export function loadFrom(dir: string) {
  load = createRequire(path.join(dir, 'package.json'))
}

export const voiceLib = () => load('@discordjs/voice') as typeof Voice
export const discordLib = () => load('discord.js') as typeof Discord

export type OpusDecoder = { decode(packet: Buffer): Buffer; delete(): void }
export const opusDecoder = (rate: 16000 | 48000): OpusDecoder => new (load('opusscript') as new (rate: number, channels: number) => OpusDecoder)(rate, 1)
export type OpusEncoder = { encode(pcm: Buffer, samples: number): Buffer; delete(): void }
export const opusEncoder = (rate: 24000): OpusEncoder => new (load('opusscript') as new (rate: number, channels: number, use: number) => OpusEncoder)(rate, 1, 2049 /* AUDIO */)

type Tensor = { data: Float32Array | BigInt64Array | Int32Array; dims: number[] }
export type Model = { run(feeds: Record<string, unknown>): Promise<Record<string, Tensor>> }
type Onnx = {
  InferenceSession: { create(file: string, options: object): Promise<Model> }
  Tensor: new (type: 'float32' | 'int64' | 'int32', data: Tensor['data'], dims: number[]) => Tensor
}
export const onnx = () => load('onnxruntime-node') as Onnx

export const openModel = (file: string, threads: number) =>
  onnx().InferenceSession.create(file, { intraOpNumThreads: threads, interOpNumThreads: 1, enableCpuMemArena: false, extra: { session: { intra_op: { allow_spinning: '0' } } } })

export const log = (...words: string[]) => console.log(new Date().toISOString(), ...words)
