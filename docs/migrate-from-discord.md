# Move from Discord

This brings your bots and your history from a Discord server into Vocorum. Your
Discord server keeps working until you decide to clean it up.

Do the [install](install.md) first, or [try it on this computer](try-it.md): this works the
same on an open hub.

## You use Kimaki on Discord

Open Vocorum on the computer your Kimaki runs on. Vocorum finds it, and your servers, by itself.

1. Press **Move from Discord** on the first page, or **Move** at **Settings, Setup and health**.
2. Choose whether what you write in Vocorum also goes to Discord, then press **Move**.

That is all. From then on:

- The same agents answer in both places, in your old threads too, with the models you chose.
- What is written on Discord comes over at once. The older messages follow, and you can go on
  working meanwhile.
- What was written while the computer was off or asleep comes over when it is back.
- Each server has its line at **Settings, Setup and health**. It says when something is wrong, with
  the button that puts it right.

What you should know before you press:

- **Your choice about Discord:** if you send your messages there too, Discord stores them, pasted
  passwords included. You can change it later for all, one channel or one thread
  ([The Discord copy](discord-copy.md)).
- **Your bot on Discord stays yours,** with its channels and threads. It is run by the Kimaki that
  comes with Vocorum, which can work together with a second one.
- **Your keys.** What your agents had from your Terminal comes along. The window names them and never shows
  them. They are kept in two files only you can read.
- **Stop** gives you your own Kimaki back, as you started it. What came over stays in Vocorum, and
  nothing on Discord is deleted.

The same in a terminal: `vocorum discord connect --copy` or `--no-copy`, and
`vocorum discord disconnect` to go back.

### Kimaki on more than one computer

Move the one on the hub's computer first. Then add each other computer: **Machines, Add a computer**.
If it has a Kimaki on Discord, the terminal there asks whether to bring it to Vocorum. Later, type
`vocorum discord connect` there, and `vocorum discord disconnect` to go back.

It works in the servers Vocorum has already. Is your Kimaki only on another computer than the hub? Bring
the history in on the hub first, with [the steps below](#2-bring-your-history-over).

## You never used Kimaki

You bring a server over with a bot of your own. It only reads, it posts nothing, and Vocorum tells you each
step. It takes a few minutes, on any of your devices.

1. Press **Move from Discord** on the first page, or at **Settings, Setup and health**.
2. Press **Open Discord**. Give the bot a name and press **Create**. Open **Bot**, press **Reset Token**, then
   **Copy**.
3. Paste the token into Vocorum, then press **Choose your server** and pick it.
4. Your server shows by itself. Press **Bring it over**.

Good to know:

- **You may close the app.** The history goes on coming, and the first page says how far it is.
- **Only somebody who may manage a Discord server can add a bot to it.** Otherwise, send its owner the link
  the window has for you.
- **What the bot may not see stays on Discord.** The window names those channels before you begin.
  Private threads stay there too, unless you add the bot to them; it is not told of the others, so the window cannot name them.
- **Two switches of the bot are turned on for you,** Message Content and Server Members. Without them Discord hides what
  others wrote and who they are.
- **People come along as names.** Invite them, and what they wrote is theirs.
- The token stays in one file on your computer that only you can read. It is not in your backups.
  **Done with Discord** at **Setup and health** deletes it. **Bring what is new** fetches later messages.

## With more than one bot, or by hand

The rest of this page is for other bots, and for a hub on another computer than your Kimaki. The
commands use `vocorum`, which setup adds; from the clone, `node bin/vocorum.js` does the same.

Bringing your history in does not send anything back. Copying new conversations to Discord is a
separate choice, off on a new hub: **Copy conversations to Discord** in **Server Settings**, once a
machine is connected. Off, your messages stay on your own machines; on, every message in a copied
channel, pasted passwords included, is also stored by Discord. See [The Discord copy](discord-copy.md).

## 1. Point your bots at Vocorum

**Kimaki on the hub's computer:** it is there already. The install gave the hub a Kimaki of its own, with
its own data folder, so it does not mix with one that still talks to Discord. Pick your usual model with
`/model`, and tell it where your projects are. No agent there yet? `vocorum kimaki connect` makes one.

**Kimaki on another computer of yours:** **Machines, Add a computer** gives it one of the same kind
([how it works](install.md#on-another-computer-of-yours)).

**Any other bot:** each computer gets its own token. Make one on the hub:

```bash
vocorum bots add <machine> --out ~/.vocorum/<machine>.env
```

The file holds the token. It is shown once and only you can read the file.

**A discord.js bot:** log in with the token from the file and set the REST
address to the hub:

```js
new Client({ intents, rest: { api: 'http://127.0.0.1:17100/api' } })
```

Use the hub's port if it is not 17100 (`vocorum config get port` says it).

**A bot on another machine:** copy its `.env` file and `~/.vocorum/ca/ca.crt` to
that machine over SSH, then start the bot with
`NODE_EXTRA_CA_CERTS=/path/to/ca.crt`. Never paste the token into a chat.

Check: the bot's category and channels appear in the app, and a message in a
project channel gets an answer.

## 2. Bring your history over

The import reads your Discord servers with your bot's token and copies
messages, threads, files, avatars and icons into the hub. It keeps Discord's
ids, so links and threads line up.

First tell the hub which Discord account is yours, so your old messages show as
you. In Discord: Settings, Advanced, turn on Developer Mode, then right click
your name and Copy User ID.

```bash
vocorum config set ownerDiscordIds <your Discord user id>
vocorum restart
vocorum backup
vocorum discord scan all --kimaki
```

`scan` changes nothing. It shows each server, what the bot cannot read, and how
long the import will take. `--kimaki` uses the token of the Kimaki on this
machine. Otherwise use `--token-file <file>` with a bot token in it.

The bot needs the **Message Content** intent, or other people's messages come
over empty. Turn it on in the Discord developer portal: your app, Bot,
Privileged Gateway Intents.

```bash
vocorum discord import all --kimaki --detach
vocorum discord status
```

- It runs in the background. You can close the terminal.
- It can be stopped and started again.
- It copies files while Discord still serves them. Do it soon: Discord only
  keeps old files for a limited time.
- It marks old messages as read.
- If it finds passwords or keys in your messages, it lists them (masked) in
  `~/.vocorum/import/report.json`. Change them.

Check: open a few old threads in the app. Pictures load, and nothing shows as
unread.

Moving a community with other members? See
[Moving a Discord community](communities.md) for what comes across and how
members join.

You can run the import again at any time: it brings what is new. A channel or thread you deleted in
Vocorum stays deleted. To get a channel back with its threads, name it:
`vocorum discord import <server id> --channels <channel id>`.

## 3. Clean up Discord (optional)

Only do this once the import has finished and you have looked at the result.

```bash
vocorum discord purge <server id> --kimaki
```

This changes nothing. It writes a plan of what it would delete, and prints its
id and a summary. By default it plans your messages and your bot's that are
older than 7 days. Threads still in use are left alone. Messages from other bots
and webhooks are left too: the plan names them and shows how to include them.
Add `--channels <id,id>` to try it on a few channels first. To empty a channel
completely, other people's messages included:
`--channels <id> --older-than 0d --authors all --threads`. The empty channel
stays on Discord until you delete it there.

When you are happy with the plan:

```bash
vocorum discord purge --execute <plan id> --kimaki --detach
vocorum discord status
vocorum discord report
```

- A message is only deleted from Discord once the hub holds it and its files.
  There is no way to turn this off.
- It never deletes other people's messages.
- Discord limits how fast messages can be deleted: large servers take hours or
  days. It can be stopped and started again.
- `report` writes `~/.vocorum/purge/PURGE-REPORT.md`: what was deleted, what
  failed, and what Discord still keeps.
- Deleting does not undo exposure. Change any password, key or token that was
  ever posted on Discord.

When you stop using Discord, also reset your bot tokens in the Discord developer
portal. The report lists the last steps you can only do by hand.

## Big servers

A server with 400,000 messages imports in about half an hour, mostly waiting on
Discord, and the hub stays usable while it runs. To clean up, add `--threads`
to the purge: an agent thread nobody else wrote in is deleted in one request,
so 400,000 messages take about an hour and a quarter instead of about 11 hours.
A thread is only deleted whole when everything in it is already on the hub.

## What does not come over

- Files Discord no longer has.
- Direct messages, voice channels and Discord's audit log.
- Reactions from other people may be incomplete.
