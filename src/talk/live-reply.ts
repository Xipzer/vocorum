// An answer as it is written, block by block, said sentence by sentence.

import { agentText, readable, Sentences } from './speech.ts'

export class LiveReply {
  /** In the order they came; how far he has heard each. */
  readonly blocks = new Map<string, { text: string; heard: number }>()
  readonly run: string
  /** Its last message is there. */
  over = false
  private sentences: Sentences
  private midway: boolean
  private there = ''

  /** `midway`: it was being written before he was there. Whole sentences that come first are not said. */
  constructor(run: string, midway: boolean, say: (sentence: string, heard: () => void) => void) {
    this.run = run
    this.midway = midway
    this.sentences = new Sentences((sentence, reaches) => say(sentence, () => {
      for (const { id, end } of reaches) {
        const block = this.blocks.get(id)
        if (block) block.heard = Math.max(block.heard, end)
      }
    }))
  }

  write(id: string, offset: number, text: string) {
    const block = this.blocks.get(id) ?? { text: '', heard: 0 }
    block.text = block.text.slice(0, Math.max(0, offset)) + text
    this.blocks.set(id, block)
    if (this.midway) block.heard = this.sentences.pass(id, block.text)
    else this.sentences.update(id, block.text)
    this.midway = false
    this.settle()
  }

  /** A part of it stands in the thread, whole: "Let me look:" is said now, and not after the look. */
  posted(text: string) {
    this.there = bare(text)
    this.settle()
  }

  // Either may come first.
  private settle() {
    const written = bare(readable(agentText([...this.blocks.values()].at(-1)?.text ?? '')))
    if (!written || !this.there.endsWith(written)) return
    this.there = ''
    this.flush()
  }

  flush() {
    this.sentences.flush()
  }
}

const bare = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '')

/** How far he has heard a posted message of answers that were said as they were written. Its messages are cut and
 *  joined in other places than its blocks, so its letters are looked for among theirs. */
export function heardOf(message: string, answers: LiveReply[]): number {
  const letters = bare(message)
  let all = answers.length > 0
  for (const { blocks } of answers) {
    let written = ''
    let heard = 0
    for (const block of blocks.values()) {
      const text = readable(block.text)
      if (block.heard) heard = written.length + bare(text.slice(0, block.heard)).length
      written += bare(text)
    }
    const from = written.indexOf(letters)
    if (from >= 0) return upTo(message, heard - from)
    all &&= heard === written.length
  }
  // Written otherwise than it was posted: heard, if all was.
  return all ? message.length : 0
}

/** Where this many of its letters end. */
function upTo(message: string, letters: number): number {
  let at = 0
  for (const letter of message) {
    if (bare(letter) && --letters < 0) return at
    at += letter.length
  }
  return message.length
}
