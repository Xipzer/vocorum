# Talk to a thread

Say it instead of typing it: your words are posted to the thread as your own message, and the
agent's answer is read to you as it comes.

**This is a preview: Linux, English.** The computer that runs your hub needs Linux. You can talk from any
device that is signed in to it, a phone too. It has not been tried on a small computer
itself, only with its processor and memory held down: with the power of two processor cores the answers began after
about 4 seconds, with that of one core after 8 to 10, and they came in pieces.

Hearing and voice run on your hub's computer. No sound and no word goes to a speech service. The
agent gets your message as it gets a typed one, so its AI provider sees the text.

## What it needs

| | |
|---|---|
| Computer | Linux on a 64-bit Intel or AMD processor with AVX2 (from about 2013), glibc 2.28 or later. Not Alpine, not ARM |
| Node.js | 22.19 or later, or 24.5 or later. The rest of Vocorum also runs on 22.16 |
| Download and disk | About 1.1 GB |
| Memory | About 2.5 GB, all the time it is on |
| Processor | About one core while you talk. No graphics card |

## Turn it on

```
vocorum talk setup
```

It first says what it will download, what that costs and under which licences, and asks. Every file comes from its
maker and is checked before it is used. When it says that Talk is on, open a thread in the app and press the
headphones button in its header. The browser or app asks for the microphone the first time.

After you add a server, run `vocorum talk setup` again: Talk can then be used there too. It downloads nothing twice.

After an update of Vocorum, Talk moves to the new version by itself. If `vocorum talk status` then says that something
is missing, run `vocorum talk setup` again.

## In a talk

- **Speak normally.** A short pause to think does not end your turn. If you go on before you hear the
  answer, both parts become one message, unless the agent has already shown some work.
- **Speak over the answer** to stop it. It gets quieter as you begin. "Yes" or "mhm" while it speaks does not.
- **Speak while the agent still works** and it stops for your new message. With an older Kimaki you hear the answer
  to that one only when it is complete: until then nothing says that it is not the old answer.
- **How fast it speaks** is the button with a number on the call screen: press it for 1× to 2×, or hold it to hear
  this part faster. Your speed is kept for next time, on every device.
- **Code is not read out.** It says "Code omitted"; the thread has it.
- **While the agent works** the call shows it. If the agent cannot go on, you hear why.
- **Use headphones** if the answer stops by itself: a loud speaker can sound like you.

The words are typed out by a program and it mishears now and then. What was posted is in the thread.

## If something is wrong

```
vocorum talk status
```

says whether it is ready, and where its log is. The log holds no word that was said.

- **No headphones button:** Talk is off, or it is not in that server. Run `vocorum talk setup`.
- **It stops again and again:** most often the memory of the computer runs out. `vocorum talk status` and the log then say so.
- **Answers come late:** the first sound takes a second or two on an ordinary processor, longer when the computer is busy.

## Turn it off

```
vocorum talk remove
```

This stops it, takes its key back and deletes everything it downloaded. Your messages stay.

## The key it has

Setup makes a bot called Talk. It is the only one that may post in your name, and only what you say, into the thread you
talk to, while you are in that talk. Its key is in `~/.vocorum/talk/talk.env`, which only you can read. It is in no
backup: after a restore, run `vocorum talk setup --replace`.

## Whose work it runs on

| Part | From | Licence |
|---|---|---|
| Hearing | [NVIDIA Nemotron Speech Streaming](https://huggingface.co/nvidia/nemotron-speech-streaming-en-0.6b), packed by the [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) project | [NVIDIA Open Model License](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/) |
| Voice | [Kokoro 82M](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) | Apache 2.0 |
| Letters to sounds | [phonemizer](https://www.npmjs.com/package/phonemizer), with [eSpeak NG](https://github.com/espeak-ng/espeak-ng) in it | Apache 2.0, and GPL 3 for eSpeak NG |
| End of your turn | [Smart Turn 3.2](https://huggingface.co/pipecat-ai/smart-turn-v3) | BSD 2-Clause |
| Pauses | [Silero VAD](https://github.com/snakers4/silero-vad) | MIT |
| Runs the models | [ONNX Runtime](https://github.com/microsoft/onnxruntime) | MIT |
| Joins the call | [discord.js](https://github.com/discordjs/discord.js) | Apache 2.0 |

None of it is part of Vocorum: `vocorum talk setup` fetches it to your computer. The voice, with eSpeak NG, is a program of its own.
