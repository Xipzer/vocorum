// The voices Talk speaks with, in both strengths: the American ones of Kokoro 82M that its makers grade best (A to C+,
// VOICES.md there), under the id each has there. The first speaks until another is chosen.

export type TalkVoice = { id: string; name: string; sex: 'female' | 'male'; sha256: string }

export const VOICES: readonly [TalkVoice, ...TalkVoice[]] = [
  { id: 'af_heart', name: 'Wendy', sex: 'female', sha256: 'd583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b' },
  { id: 'af_bella', name: 'Bella', sex: 'female', sha256: 'f69d836209b78eb8c66e75e3cda491e26ea838a3674257e9d4e5703cbaf55c8b' },
  { id: 'af_sarah', name: 'Sarah', sex: 'female', sha256: '4409fbc125afabacc615d94db5398d847006a737b0247d6892b7a9a0007a2f0a' },
  { id: 'am_michael', name: 'Michael', sex: 'male', sha256: '1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1' },
  { id: 'am_puck', name: 'Puck', sex: 'male', sha256: 'fcf73c989033e9233e0b98713eca600c8c74dcc1614b37009d5450ff4a2274a0' },
]
export const FIRST_VOICE = VOICES[0].id

/** A voice of Kokoro's, by its name there; a voice server of another kind has other names. */
export const isKokoro = (voice: unknown) => typeof voice === 'string' && /^[a-z][fm]_[a-z]+$/.test(voice)
