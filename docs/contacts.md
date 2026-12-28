# What your hub contacts

There is no Vocorum server. This page lists every service the programs on your hub's computer
contact, why, and how to switch it off. It was measured on Linux by starting a new hub with its agent
and writing down every address they asked for. The parts marked "from the source" were read in the
code and not measured.

## By itself, while it runs

| Who asks | What it contacts | When and why | Switch it off |
|---|---|---|---|
| The hub | `github.com` | A minute after it starts and every six hours, to look for a new version. It sends one small request. GitHub sees your hub's internet address, as every site does | `vocorum config set updates off`, then restart the hub |
| OpenCode, which runs your agents | `models.opencode.ai` | When it starts and every five minutes, for the list of models and their prices | `OPENCODE_DISABLE_MODELS_FETCH=1` in the agent's environment. It then lists no models by itself |
| Kimaki, which connects your agents to the hub, about its own use | nobody | It can report how much it is used to its makers | [Off already](#what-we-switched-off) |
| The same Kimaki, if you signed it in to Claude or ChatGPT (from the source) | `api.anthropic.com`, `chatgpt.com` | Every five minutes, with your own sign-in: how much of your plan is used, when it is free again, and whose plan it is. With a Claude key: whether it has credit. This fills **Usage** on your hub, which its owner sees, a key by its last four characters. These are not addresses the two have described for other programs | `KIMAKI_PLAN_REPORT=0` in the agent's environment file (`<name>.env` in the hub's folder), then restart the agent |
| The same Kimaki, while an agent sleeps or waits for other agents (from the source) | The provider of that agent's model | The chat once more, with a short question of its own, so that it stays ready. Most of that is charged at the lower price for what is kept. With Claude about every 54 minutes, for up to 8 hours; else every 4 minutes, for up to 45 minutes of sleep or 90 of waiting. When the waiting is over and the chat is large, it has it summed up, and the agent goes on from that. Both use your plan or key | `KIMAKI_KEEP_WARM=0` in the same file, then restart the agent |
| [Talk](talk.md), if you set it up | nobody | Its library ONNX Runtime can report its use to Microsoft | [Off already](#what-we-switched-off) |

## What we switched off

Until 25 December 2026, two programs that Vocorum starts for you reported their use to their makers, and
we had not said so. Since version 0.2.108 Vocorum starts both with that off. What they sent was read in
their source code: nothing you wrote or said, no sound, no file.

- Talk told Microsoft, in versions 0.2.103 to 0.2.107, if you had set it up. The library that hears and
  speaks, ONNX Runtime, [does this by itself](https://github.com/microsoft/onnxruntime/blob/main/docs/Privacy.md).
  It sent a lasting number for the computer, what kind of computer it is, the names of the speech models, how
  often and how long they ran, and its error messages. The number stays on your hub's computer, under
  `.cache/Microsoft/DeveloperTools` in your home folder and in Talk's own. Talk does not read it any more:
  Vocorum starts the library with `ORT_DISABLE_TELEMETRY=1`.
- Kimaki told its makers, up to version 0.2.107. It connects your agents to the hub, and counts how much it
  is used. It sent a lasting number for the installation, its own version, the kind of system, how many servers and
  projects there were, the model and its provider, the number of tokens, the cost, how long an answer took,
  and when Kimaki started and sessions and projects began. Vocorum starts it with `KIMAKI_STRADA_ENABLED=0`.
  An agent that an earlier version set up stops this at its next start after the update. If you run a Kimaki
  that Vocorum did not set up, add that line to its environment yourself.

Until the version after 0.2.111, Kimaki also told every agent to put each change of your files on `critique.work`, a public
server, with the link in its answer. Its maker says such an address cannot be guessed, is in no search engine, and does not
last. Whoever has it can read the page. An agent was also told to give an app on your computer a public address when you
should look at it. Kimaki comes like that from its makers. In Vocorum's an agent does either only when you ask. Whether yours
did the first shows in its answers: search for `critique.work`. A Kimaki that Vocorum did not set up still does both, unless
you start it with `--disable-prompt critique-diffs --disable-skills kimaki-tunnel`.

## When you use it

| What you do | What it contacts | Why | Switch it off |
|---|---|---|---|
| Write to an agent | The provider of the model you chose | It gets the conversation, and what the agent reads for it | Use a model on your own computer |
| Write to an agent before you choose a model | `opencode.ai` | OpenCode's free model answers. Nothing is asked of it before you write | Sign in to a provider with `/login`, or choose a model with `/model` |
| Post a link | The site of the link | The hub reads the page once, for its [preview](link-previews.md). The site sees your hub's address, not who sent the link | **Link previews** in **Settings, Privacy** |
| Send a voice message | The provider of your plan or key, if it can turn speech into text (from the source) | It gets the sound. With a key of OpenAI or Google also up to 400 file names of the project and your agents' names, so that it spells them right. Without a plan or key your hub's computer does it itself | Remove that key |
| Call an agent (from the source) | `chatgpt.com` or `api.openai.com`, by your plan or key | They get your voice, your own instructions for agents (`AGENTS.md`), and the names of your projects, skills and the people in the call | Do not use a call |
| Ask for a page of your changes, or for a public link to an app on your computer (from the source) | `critique.work`, `opentunnel.xyz` | Anyone with the address can open it | Do not ask for one |
| Turn on notifications | Apple's, Google's, Microsoft's or Mozilla's service, by the device (from the source) | It passes the notification to your device, encrypted | Turn notifications off on that device |
| Use a desktop or phone app | `github.com` (from the source) | When an app asks its hub for an update, the hub looks for one, once an hour at most | `vocorum config set updates off` |
| [Connect](connect.md) with somebody for the first time | `github.com` (from the source) | The hub fetches one program of 2 MB. After that the two hubs meet over the relay of your settings, which sees both addresses, never what is said | Do not connect |
| Open a topic of Help | `github.com` (from the source) | The hub fetches the films of that topic, then those of all others, about 30 MB in all, and keeps them. Again only for films that changed. GitHub sees your hub's internet address, not which topic somebody reads | Do not open Help |
| Bring Discord over | `discord.com`, `cdn.discordapp.com` (from the source) | Your bot reads your servers | Do not connect Discord |

Your agents also contact whatever their work needs: a package registry, a site they read, your git
host. No list can name that. You can read each step they take in their thread.

## What your devices load

The app on your devices talks to your hub alone, with these exceptions. We ran the app for Linux with
no way out, new and then with a hub: it asked for one name, the picture of an old Discord card we had put
in a chat. The rest was read in the code, the last on Microsoft's own page.

| When | What it loads from | Switch it off |
|---|---|---|
| You press play on a YouTube or Vimeo video | `www.youtube-nocookie.com`, `player.vimeo.com` | Do not press play: before that no player is loaded |
| A chat you brought from Discord shows a sticker, an old link card or a file that was not copied | `cdn.discordapp.com`, `media.discordapp.net`, `images-ext-1.discordapp.net`, `images-ext-2.discordapp.net`, and `i.ytimg.com` for the picture of a YouTube video | No switch |
| The Windows app runs | Microsoft. Its window is drawn by WebView2, a part of Windows that [collects diagnostic data of its own](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/data-privacy) | The optional part: Windows Settings, Privacy & security, Diagnostics & feedback. Microsoft collects the required part in any case |

If you reach your hub through Tailscale, Tailscale contacts its own service to connect your devices.
It cannot read what passes.

## When you install something

| What | Where it comes from |
|---|---|
| The install script | `raw.githubusercontent.com` |
| Node.js and git, where they are missing | `nodejs.org`, and for git `github.com` and `release-assets.githubusercontent.com` |
| Vocorum | `github.com` |
| Its packages, and the agent (Kimaki and OpenCode) | `registry.npmjs.org`. Kimaki itself also `github.com` and `release-assets.githubusercontent.com` |
| [Talk](talk.md), when you press Download | `registry.npmjs.org`, `huggingface.co` and the servers it names. Best also `github.com`, `files.pythonhosted.org` and `api.nuget.org` (from the source) |
| The desktop app on Windows, where Microsoft's WebView2 is missing | `microsoft.com` (from the source) |
| Voice messages on your hub's computer, when you set them up | `github.com`, `huggingface.co` (from the source) |
| Windows without Microsoft's Visual C++ files, once | `files.pythonhosted.org` |

## How we keep it that way

`node scripts/try-contacts.mjs` starts the hub, an agent and Talk's hearing and voice in a network with no
way out, and fails when one of them asks for a name that is not in `scripts/contacts.json`. We run it
every night. You can run it too, on Linux.

`APP=<Vocorum.AppImage> node scripts/try-contacts.mjs app` does the same with the desktop app for Linux. It opens
a window for two minutes.

It cannot see what a program would contact later than about a minute after it starts, or only after a
real answer. The phone apps, Windows and macOS have not been measured yet.
