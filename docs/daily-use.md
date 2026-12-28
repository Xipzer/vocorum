# Daily use

Vocorum is laid out like Discord. This page covers what is different. [How do I …](help.md) has every feature with its
steps, as the question mark in the app has it, which leads you there on the screen.

## Agents, Machines and the Inbox

These open over what you are reading: from the title bar on a computer, from the bar under the
channel list on a phone.

- **Agents** says what your agents did. **Today** has a line for each thread: what waits for you, what
  failed, what is being worked on, what got done. **Running** and **Failed** have the controls,
  **Waiting** has the questions, to answer there, **Scheduled** what starts later by itself, and
  **Asked** what you asked for and [what became of it](asks.md).
- **Machines** shows each computer, its load and its log, and on Linux and Mac the services your agents
  run there. **Usage** has what your Claude and ChatGPT plans have left, and what a key has spent.
- **Inbox** lists what is for you, what is unread, where you are mentioned, your bookmarks and your
  reminders.

## Channels and threads

- Each computer has its own category, with a channel for each project.
- Write in a project's channel to give its agent a job. It answers in a thread of its own.
- Quiet threads fold away under a line such as "12 older", and come back with the next message.
- Type `/` to see what else the agent can do.
- To search only what people wrote, add `author:user`; `author:bot` for the agents, `from:me` for
  yourself.

## Photos and films

- Your hub takes the place out of every photo and film as it comes in: where it was taken, in numbers and by name.
  The time, the direction and the picture itself stay as they are. A photo that carries a signature of its origin
  (C2PA) then reads as changed.

## Voice notes

- On a phone, hold the microphone and let go to send. On a computer a click starts it, and Enter sends.
- To speak about pictures, add them first. While you speak, tap the one you mean.
- Your AI plan turns the note into text, if it can listen: ChatGPT, or an OpenAI or Gemini key.
  Without one, press **Do it on this computer** under the note. From then on your hub does it, with
  NVIDIA's [Nemotron](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b): 0.8 GB, 32
  languages, on Linux, Windows or a Mac with Apple silicon. **Settings, Setup and health** takes it away again.

## Watching and steering an agent

- While an agent works, you see its thoughts and each step it takes.
- Writing to an agent at work gives you four ways, in the message box (on a phone, hold Send):

  | | | Keys |
  |---|---|---|
  | **Interrupt** | It stops and reads your message now | Enter |
  | **Add** | It reads it after the step it is on, and works on | Alt+Shift+Enter |
  | **Queue** | It waits until this job is done | Alt+Enter |
  | **Fork** | A second thread answers, and this one goes on | Ctrl+Shift+Enter |

- With **Join messages sent within seconds** on (**Settings, Advanced**, off at first) Enter does not stop it: it
  waits for the rest of what you send, and only **Stop** stops at once.
- What waits stands on the line above the message box. There you can move one first or take it back.
- An agent can put a page, a document or a site beside the chat: the **Workspace** button in the
  thread's header. A dot on it means the agent asked you to look.
- [Talk](talk.md): say it aloud and hear the answer.

## Notifications

- You are notified when somebody mentions you, and when an agent needs you.
- **Notification Settings** in the menu of a server, a channel or a thread changes that there.
- Turn them on in **Settings, Notifications**, on each device. In a phone's browser they come only once Vocorum
  was put on the Home Screen; the app for iPhone and iPad needs no such thing.
- The device on which you have that chat open in front of you stays quiet. Your others still tell you.

## Your devices

**Settings, Devices** lists every device that is signed in. Rename one there or sign it out. **Add a
device** shows a code to scan or type on the new one.

## More computers

**Machines, Add a computer** gives another computer of yours an agent: [how it
works](install.md#on-another-computer-of-yours).

> Only for your own computers. The agents of every computer you add can run commands on the others.

A friend's computer, or one you cannot look after, gets a server of its own and sees nothing else. On
the hub's computer:

```bash
vocorum guilds add 'Robin'
vocorum bots trust <machine> semi
vocorum bots add <machine> --guild 'Robin' --out ~/.vocorum/<machine>.env
```

## Invite a friend

A person you invite sees only the servers you put them in. Your agents work in your first one, so make
another for friends: **Add a Server**, under the server icons. Then, in its **Server Settings, Members**, press
**Invite** and say how many it is for, up to ten. That makes a code and a link to send. You see who
came in by it, and **End link** ends what is left. Who comes in stays.

Your friend also needs a way to your private network. With Tailscale, share the hub's computer with
them: in its admin console, the computer's menu, Share.

From a terminal on the hub, `vocorum invite sam --name "Sam"` does all of it at once: a server called
Friends, the link, and the steps for Tailscale. When the code ran out, or you removed Sam before, add
`--again`: Sam comes back with everything Sam wrote. `vocorum access sam` shows what Sam can see, and
`vocorum people remove sam` signs all of Sam's devices out. Then remove the share in Tailscale too: until
you do, Sam's devices still reach that computer.

> Whoever can talk to an agent can run commands on its computer. It answers admins and people with the
> role `kimaki`, and only you can give that role.

## Ask an agent to run Vocorum

`vocorum admin setup` on the hub's computer makes a private server called Admin. Write there in plain
words, for example "is everything ok?", "invite sam" or "undo that".

- It looks things up straight away, and shows you every change first, to accept or deny.
- What gives somebody more access waits in your Inbox for your passkey.
- Only you and that agent are in there, and all it can run is `vocorum`.

## Updates and backups

When a new version is out, a button at the bottom left opens **Settings, Updates**: what changed, and
**Update now**. A switch there lets it update by itself ([more](install.md#update)).

The hub backs itself up every night. **Settings, Backup** puts it on a drive or in a cloud folder too, and
[Back up and recover](recovery.md) says how to bring it back. [Leaving Vocorum](leaving.md) says how to take your messages with you.
