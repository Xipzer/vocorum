export type Opus = { encode(pcm: Buffer, samples: number): Buffer; decode(packet: Buffer): Buffer; delete(): void }
type Inside = Opus & Record<'inPCM' | 'outPCM', Uint16Array> & Record<'inPCMPointer' | 'inPCMLength' | 'outPCMPointer' | 'outPCMLength', number>
export type OpusScript = new (rate: any, channels: number, use?: number) => object

/** opusscript 0.1.1 takes the address of its sound for a count of 16 bit samples, so it writes at twice the address, into
 *  what another one holds. With three or four at once that broke all of them until the restart. Here each has its own
 *  place. Given back twice, a place goes to two at once: only the first time counts. */
export function newOpus(OpusScript: OpusScript, rate: number, use?: number): Opus {
  const opus = new OpusScript(rate, 1, use) as Inside
  opus.inPCM = new Uint16Array(opus.inPCM.buffer, opus.inPCMPointer, opus.inPCMLength / 2)
  opus.outPCM = new Uint16Array(opus.outPCM.buffer, opus.outPCMPointer, opus.outPCMLength / 2)
  let given = false
  const giveBack = opus.delete.bind(opus)
  opus.delete = () => {
    if (!given) giveBack()
    given = true
  }
  return opus
}
