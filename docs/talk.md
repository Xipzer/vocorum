# Talk to a thread

Say it instead of typing it: your words are posted to the thread as your own message, and the
agent's answer is read to you as it comes.

**This is a preview: Linux, Windows and Mac, English.** The computer that runs your hub needs Linux or Windows, or is a Mac
with Apple's own chip. You can talk from any
device that is signed in to it, a phone too. It has not been tried on a small computer
itself, only with its processor and memory held down: with the power of two processor cores the answers began after
about 4 seconds, with that of one core after 8 to 10, and they came in pieces.

Hearing and voice run on your hub's computer. No sound and no word goes to a speech service, and the reports of its use
that ONNX Runtime would send to Microsoft are off. The
agent gets your message as it gets a typed one, so its AI provider sees the text.

## What it needs

| | |
|---|---|
| Computer | Linux on a 64-bit Intel or AMD processor with AVX2 (from about 2013), glibc 2.28 or later. Not Alpine, not ARM. Or Windows on such a processor. Or a Mac with Apple's own chip (M1 or later) and macOS 14 or later |
| Node.js | 22.19 or later, or 24.5 or later. The rest of Vocorum also runs on 22.16 |
| Download and disk | About 1.1 GB |
| Memory | About 1.8 GB while you talk, 0.1 GB when it rests |
| Processor | About one core while you talk. No graphics card |

## Two strengths

**Light**, above, runs on the processor. **Best** hears you sooner and begins to answer sooner, on a
graphics card:

| | |
|---|---|
| Graphics card | NVIDIA with 4 GB of memory or more, of which it takes 2.3 to 2.8 while you talk, 1 GB more after a very long sentence if there is room, and nothing when it rests. Its driver must be installed, version 580 or later |
| Download | 2.6 GB more than Light (3.7 GB in all). Disk: 3.6 GB more, and a little room to unpack |
| Memory | About 3 GB while you talk, 0.1 GB when it rests: the voice also stands ready on the processor, for when the card has no room |

**It gives its memory back when it is needed.** While nobody talks it stays ready as long as the computer, and in Best
the graphics card, has plenty of memory left. When another program takes that, a game for example, Talk gives its own back
within a second or two. With less to spare, or on battery, it rests after 15 minutes without a talk, or after an hour on a
computer that needs 4 seconds or more to get ready again. It gets ready as you press the button. Begin to speak at once:
what you say meanwhile is kept, up to a minute of it. The call shows "Getting ready" if that takes longer than a second. It
is the same when you press just after the computer or Vocorum has started, only that up to half a minute is kept until Talk
itself has started. To
keep Talk ready all the time, add the line `VOCORUM_TALK_READY=always` to `~/.vocorum/talk/talk.env` and run `vocorum talk
setup` again.

Everything else is the same in both, the voice too. Light is always set up beside Best. If the card or
its program fails, Light goes on in its place, in the middle of a talk too, and Setup and health says so. Best is tried
again after each talk. When the card is
full, or its driver older than 580, the voice alone goes on from the processor, and tries the card again every ten
minutes. AMD and Intel cards are not used yet, and there is no Best on a Mac or on Windows yet.

## Turn it on

In the app: **Turn on** beside Talk, among the first steps or in **Settings, Setup and health**. It has looked at your
hub's computer, suggests a strength, and says why one cannot run there. You can change it there at any time. Or on the
hub's computer, `--best` for Best:

```
vocorum talk setup
```

It first says what it will download, what that costs and under which licences, and asks. At the end it tries itself out,
and says so when this computer is slow for it. Every file comes from its
maker and is checked before it is used. When it says that Talk is on, open a thread in the app and press the
headphones button in its header. The browser or app asks for the microphone the first time.

After you add a server, run `vocorum talk setup` again: Talk can then be used there too. It downloads nothing twice.

After an update of Vocorum, Talk moves to the new version by itself. If `vocorum talk status` then says that something
is missing, run `vocorum talk setup` again. Nothing is downloaded unasked: a Best from before its voice ran on the card
keeps speaking from the processor until you press Download in Setup and health.

## Its voice

**Wendy** speaks until you choose another. In the app, under the two strengths, there are also Bella and Sarah
(female), Michael and Puck (male), each with a sample to hear. Your choice counts from the next sentence on. Each speaks
at its own natural pace, 1×, until you change the speed in a talk.

They are voices of [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M), the American ones its makers grade best. Wendy is
the name here of its voice af_heart.

## In a talk

- **Speak normally.** A short pause to think does not end your turn. If you go on before you hear the
  answer, both parts become one message, unless the agent has already shown some work.
- **To stop the answer,** speak over it. It gets quieter as you begin. "Yes" or "mhm" does not stop it.
- **Speak while the agent still works,** and it stops for your new message.
- **How fast it speaks:** press the button with a number on the call screen. Each press is the next speed, from 1× to 2×;
  hold it to hear this part faster. Your speed is kept for next time, on every device.
- **When the line breaks,** in a lift or between two networks, the talk goes on by itself, for up to five minutes. The call
  shows "Reconnecting". Go on speaking: up to a minute of it is kept and heard later, and the answer goes on where it broke off.
- **Code is not read out.** It says "Code omitted"; the thread has it.
- **While the agent works,** the call shows it. If the agent cannot go on, you hear why.
- **When the agent's computer is asleep or off,** you hear that once, and the call shows it. Your message waits, and is answered when the computer is back.
- **Does the answer stop by itself?** Use headphones: a loud speaker can sound like you.

The words are typed out by a program and it mishears now and then. What was posted is in the thread.

## If something is wrong

```
vocorum talk status
```

says whether it is ready, and where its log is. The log holds no word that was said.

- **No headphones button:** Talk is off, or it is not in that server. Run `vocorum talk setup`.
- **It stops again and again:** most often the memory of the computer runs out. `vocorum talk status` and the log then say so.
- **Answers come late:** in Light, and in Best while the card has no room, the voice runs on the processor. The first sound then takes a second or two on an ordinary one, longer when the computer is busy.

## A voice of your own

If you run a voice server that is asked as OpenAI's is, Talk can speak with it. Put its address, with
what it wants to be asked for, on a line of its own in `~/.vocorum/talk/talk.env`, and run `vocorum talk setup` again:

```
VOCORUM_TALK_VOICE=http://127.0.0.1:8000/v1/audio/speech?model=kokoro&voice=af_heart
```

Where its voice is one of Kokoro's, as here, one you choose in the app takes its place.

It must send 24 kHz sound for `response_format: pcm`. A sentence it cannot say within 10 seconds is said by Talk's own
voice. The text of the answers goes to that address, so use one you trust.

## Turn it off

```
vocorum talk remove
```

This stops it, takes its key back and deletes everything it downloaded. Your messages stay.

## The key it has

Setup makes a bot called Talk. It is the only one that may post in your name, and only what you say, into the thread you
talk to, while you are in that talk. Its key is in `~/.vocorum/talk/talk.env`, which only you can read. It is in no
backup: after a restore Talk is off, and you turn it on again.

## Whose work it runs on

| Part | From | Licence |
|---|---|---|
| Hearing | [NVIDIA Nemotron Speech Streaming](https://huggingface.co/nvidia/nemotron-speech-streaming-en-0.6b), packed by the [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) project | [NVIDIA Open Model License](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/) |
| Runs the hearing of Best | [NeMo-Speech.cpp](https://github.com/NVIDIA/NeMo-Speech.cpp), with parts of NVIDIA CUDA in it | Apache 2.0, and the NVIDIA CUDA licence |
| Runs the voice of Best | [ONNX Runtime for NVIDIA cards](https://www.nuget.org/packages/Microsoft.ML.OnnxRuntime.Gpu.Linux) | MIT |
| What that runs on | NVIDIA CUDA: its [runtime](https://pypi.org/project/nvidia-cuda-runtime/), [cuBLAS](https://pypi.org/project/nvidia-cublas/) and [cuRAND](https://pypi.org/project/nvidia-curand/) | [NVIDIA CUDA licence](https://docs.nvidia.com/cuda/eula/index.html) |
| | [NVIDIA cuDNN](https://pypi.org/project/nvidia-cudnn-cu13/) | NVIDIA's licence for its software development kits. The text comes with it |
| Voice | [Kokoro 82M](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) by hexgrad, with its voices af_heart (called Wendy here), af_bella, af_sarah, am_michael and am_puck | Apache 2.0 |
| Letters to sounds | [phonemizer](https://www.npmjs.com/package/phonemizer), with [eSpeak NG](https://github.com/espeak-ng/espeak-ng) in it | Apache 2.0, and GPL 3 for eSpeak NG |
| End of your turn | [Smart Turn 3.2](https://huggingface.co/pipecat-ai/smart-turn-v3) | BSD 2-Clause |
| Pauses | [Silero VAD](https://github.com/snakers4/silero-vad) | MIT |
| Runs the models | [ONNX Runtime](https://github.com/microsoft/onnxruntime) | MIT |
| What that runs on, on Windows | Microsoft's Visual C++ runtime, as [msvc-runtime](https://pypi.org/project/msvc-runtime/) carries it. It goes into Talk's own folder, and nothing is installed in Windows | [Microsoft's licence for redistributable files](https://learn.microsoft.com/visualstudio/releases/2022/redistribution) |
| Joins the call | [discord.js](https://github.com/discordjs/discord.js) | Apache 2.0 |

None of it is part of Vocorum: `vocorum talk setup` fetches it to your computer. Only the samples of the voices, made with
Kokoro, come with the app. The voice, with eSpeak NG, is a program of its own.
