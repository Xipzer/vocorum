# Daily use

Vocorum works like Discord. This page covers what is different, and the
commands you will use on the hub.

> **Not in the public version yet:** the agent that Vocorum sets up for you does not have all of
> this today. Missing are its reasoning as it happens, the choice between Interrupt, Add, Queue and
> Fork in the message box with the list of what waits, a failed run's Resume, the Workspace, and
> under Machines the load, services, log and accounts. A new message interrupts the agent. To let
> it finish first, end your message with `. queue`; to start a new thread from it, with `. fork`.

## Agents, Machines and the Inbox

These cover every server and open over what you are reading: from the title bar on
a computer, from the bar under the channel list on a phone.

- **Agents** opens on **Today**: what waits for you, what failed, what is being worked on
  and what got done since midnight, a line for each thread. A script reads it off the chats, no
  model writes it: a finished run is told in the first sentence its agent ended with. Press a
  line to go to those words, its arrow for the rest of the thread's day. **Running** and
  **Failed** have the runs with their controls. **Waiting** has
  those that need an answer, such as a question with buttons, and you can answer them
  there. **Scheduled** lists your reminders and scheduled messages.
- **Machines** shows each machine with its load, services and log, and the accounts
  and keys the agents run on.
- **Inbox** lists what is for you, what is unread and the messages that mention you.

## Preview an image and check delivery

Before sending, select the image thumbnail in the message box to open a larger
preview. Zoom in to check the details, then close the preview to return to your
draft. Opening the preview does not send the image.

The ring on an attachment shows upload progress. A tick on the attachment
means the upload finished. Agent delivery has its own status below the message:
**Waiting for** means the agent has not acknowledged it yet. **Received by**
means the agent has accepted it. The agent may still be working on your request.

## Search by author

Add `author:user` to a search to find messages from people, or `author:bot`
to find messages from bots. For example, `timetable author:bot` finds bot
messages about the timetable. Use `timetable from:me` to find your own.

## Sessions and channels

If a sidebar search finds no visible channels or threads, the list tells you
there are no matches. If a status filter is active, choose **Show all statuses**
to search across every status without losing the words you typed. Press Escape
in the search box to clear the search.

- Each machine's bot gets its own category, with a channel per project.
- Write in a project channel to start a session. The bot answers in a thread.
- Threads stay in creation order, newest first. A reply can bring a quiet thread back to its place. After its inactivity timer runs out, find it under "older". The thread you have open stays put.
- Type `/` to see the bot's commands.
- Voice notes: on a phone, hold the microphone and let go to send. With a mouse or
  the keyboard, a click starts recording; send it with Send or Enter.
  On a phone, the recording controls appear as soon as you press. A quick tap
  shows how to record. If you release before the microphone is ready, no empty
  note is sent. When you send a recording, it appears in the chat straight away
  while it uploads.

  The microphone can stay open for 2.5 seconds between notes so you can start
  another recording quickly. Hiding the page closes the idle microphone.

## Watching and steering an agent

- While an agent works, its reasoning and the tools it runs show in the thread as
  they happen. When the run ends, its usual messages stay.
- Writing to an agent that is working gives you four ways, in the message box (on a
  phone, hold Send):
  - **Interrupt** (the default): the agent stops and reads your message now.
  - **Add**: the agent reads it after the step it is on, and keeps working.
    Alt+Shift+Enter adds one message.
  - **Queue**: sent when this run ends. Alt+Enter queues one message without
    changing the choice.
  - **Fork**: a new thread answers while this run keeps going.

  When the agent is not working, there are **Send** and **Fork**. Voice notes go the
  same way.
- A voice note is turned into text by an AI plan that can listen (ChatGPT, or an OpenAI or Gemini key). Without one,
  **Do it on this computer** under the note does it on the hub's computer from then on (Linux, Windows and a Mac with Apple silicon, 0.8 GB): with NVIDIA's
  [NeMo-Speech.cpp](https://github.com/NVIDIA/NeMo-Speech.cpp) and its
  [Nemotron](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b) model, which knows 32 languages. Settings,
  Setup and health takes it away again, and so does `vocorum voice-notes remove`.
- A message sent within 15 seconds of your last one adds to it, so a photo sent just
  after its text does not stop the run. Settings > Advanced turns this off.
- Messages that wait are listed on the line above the message box. Move one first, remove it, or retry one
  that could not be delivered.
- A run that failed shows one row with the error and the agent's **Resume**
  controls. Tries that failed again fold into "Retried N times".
- **Workspace**: an agent can put a page, a document or a site beside the chat. Open
  it with the Workspace button in the thread's header; a dot on the button means the
  agent asked you to look. For bot authors: [Workspace items](workspace-items.md).

## When two windows act on the same item

If another window is already changing a thread’s queue, wait for the agent to
answer before trying again. If the list has changed, check the current order
before you retry.

A job can reuse its card for a new run. Once the hub records the replacement,
a late update from the previous run cannot bring that run back. A stop request
for the old run cannot stop the replacement.

An approval applies to one pending request. If another window denies it or the
request expires while you are confirming, the old confirmation cannot approve
it. Repeating Undo while a reversal is pending returns that same request.

## Looks

On phones, each line of a message fits as many words as the space allows.
The margins stay the same. On a computer, the app can move a word to the
last line to avoid leaving a single word there.

On a computer, scroll the server icons or press Tab to move through them.
The last icon stays within reach above the account panel, even during a call.

Settings > Appearance has the themes: **Vocorum** (ours), then Discord's own by their
names, and Discord's colour themes. A new device starts in Discord's **Dark**. The accent
colour is its own choice: a row of presets or a colour of your own. The chat can have a
dot pattern, a gradient or a wallpaper picture from your device. **App icon** offers the
logo in several colourways, for the Direct Messages button (**In app**) and for the app
itself (**On device**; in a browser that is the tab's icon). All of this is kept on that
device.

## Updates

The hub tells its owner when a new version is out: an update button at the bottom
left opens Settings > Updates, with what changed and **Update now**, or a switch to
update by itself. See [Install, Update](install.md#update).

## Notifications

- By default you are only notified when mentioned, or when a session needs you.
- Change it per server, category, channel or thread: all messages, mentions only,
  or nothing.
- Phones only get notifications from the app on the home screen. Turn them on in
  the app's settings.
- Nothing is sent while the app is open on any of your devices.

## Ask your admin agent

If you use Kimaki, `vocorum admin setup` gives you a private Admin server with
one channel, #admin. Write there in plain words, for example "is everything
ok?", "invite sam" or "undo that", and your own agent runs the hub for you.

- Checks and lists run straight away.
- Any change shows you the command first, to accept or deny.
- Anything that gives someone more access waits in your Inbox for your passkey.

Only you and the admin bot are in that server, and the agent can only run
`vocorum` commands, so other people's messages cannot steer it.
`vocorum admin status` checks those guard rails.

## Devices

In the app, Settings, Devices lists every signed-in device. Rename one or sign it
out there. **Add a device** shows a QR code and a short code: on the new device, open
the Vocorum app and scan it or type the code, or scan it with the camera to use a
browser. It names itself, and the panel says when it is in. The same from the hub:

```bash
vocorum pair <name>              # pairing link and code, 30 minutes
vocorum pair <name> --app        # the same for the Vocorum desktop or iPhone app
vocorum pair <name> --here       # the Vocorum app on the hub computer itself
vocorum devices list
vocorum devices revoke <name>
```

## Machines and bots

Each machine gets its own bot token. You can sign one machine out without
touching the others.

```bash
vocorum bots add <machine> --out ~/.vocorum/<machine>.env
vocorum bots list
vocorum bots revoke <machine>
vocorum machines icon <machine> avatar picture.png
```

Only for your own computers. The agents of every computer you add can run commands on the others.

A friend's computer, or one you cannot look after, gets a server of its own and sees nothing else:

```bash
vocorum guilds add 'Robin'
vocorum bots trust <machine> semi
vocorum bots add <machine> --guild 'Robin' --out ~/.vocorum/<machine>.env
```

## Servers

Keep projects apart the way you would with several Discord servers.

```bash
vocorum guilds add 'Side Projects'
vocorum bots guilds <machine> 'Home,Side Projects'
vocorum guilds list
```

## Invite a friend

On the hub:

```bash
vocorum invite sam --name "Sam"
```

- Sam gets the Friends server. Your machines and agent sessions stay in Home,
  which Sam cannot see. Use `--server` to pick another server.
- It prints a message to send Sam, and your part: share this computer with Sam
  in Tailscale (admin console, the machine's menu, Share).
- You never need Sam's Tailscale email. The hub learns Sam's account when they
  pair, and after that only that account works for Sam.
- `vocorum welcome sam` makes a fresh link, for a new device or an expired code.
- `vocorum access sam` shows exactly what Sam can see and do.
- `vocorum people remove sam` signs out all of Sam's devices. Then remove the
  share in Tailscale.

Without Tailscale, Sam has to reach your private network some other way, such
as WireGuard. Vocorum is never put on the internet.

> Anyone who can talk to an agent bot can run commands on that machine. Kimaki
> answers admins and people with the `kimaki` role. Only you can give that role.

## Changing channel permissions

If you remove someone's access while the hub is checking it, the hub
discards the outdated result and checks the new rules. This also applies
to threads in that channel. If the rules change on all three attempts,
the request stops. Try again once the changes have settled.

## Disk space

Search adds about 150 MB to `hub.db` for every 400,000 messages, and a search
answers in about 20 ms.

## Backups

`vocorum backup` makes a full copy while the hub runs. See
[Back up and recover](recovery.md) for keeping it safe and bringing the hub
back, and [Leaving Vocorum](leaving.md) to export your messages.
