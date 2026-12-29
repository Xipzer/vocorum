# Connect

Two people, each with a Vocorum of their own, write to each other in one chat among their direct messages. Neither is let into the
other's Vocorum, and no agent sees the chat. Nobody needs an account, a port or a network in common.

Off unless the config names the relay the two meet over (`RELAY_FOR_ALL` in `src/connect.ts` can name one for everybody; today it names none):

```json
{ "connect": { "relays": ["https://relay.example.com"] } }
```

`"connect": null` is off whatever holds for everybody. On, a hub stays silent until its owner makes a link or says Yes to one: nothing is
fetched and no relay is spoken to. With no friend and no link that can still be used, that ends again.

## Connecting

1. Sam presses Connect and sends the link to Robin. It works for one day, for the first who uses it. His hub keeps only a hash of it.
   A link can also be for up to ten people. Each has a key of their own and can be put out alone; the database counts them, nobody comes in
   twice with one link, and the time is the same day. He sees who came, and one press ends the rest.
2. Robin pastes it, with whatever was copied round it: words, quotation marks, a mail's folded lines; of several links the newest counts
   (`connectLinkIn` in `src/connect-words.ts`). She says Yes. Her hub knocks at his with it, and each hub writes down the key of the other.
3. From then on the key alone counts. Either hub may dial, and both ask on the one line.

Few messengers make `vocorum://` pressable, so the message names a page first, `https://xipzer.github.io/vocorum/connect#…`
(`pages/connect.html`), which opens the same link in the app, and the link itself at the end, for who pastes. The letters stand behind the
`#`: no browser sends them, so neither GitHub nor a messenger's preview robot asks for them. The page is one file that loads and sends
nothing, by its own policy, and keeps nothing; the letters leave the address once the app has come up. GitHub sees the address of who opens
the page, as every web server does. The branch `site` holds this file and nothing else.

A used link, an old one and one that was never made get the same answer. The first link or Yes fetches the program that speaks with
other hubs (`road-….wasm`, 2 MB, from GitHub, which sees this hub's address); its sum stands in the source, and anything else is thrown away.

Both may have a link of the other and say Yes at the same moment: that is one connection. Where the config has no `connect`, the hub says
`connect-off` among its features, and who opens a link there is told so.

A link that is written in a chat here is taken out before anybody reads it, as an agent could use it up.

**Disconnect** ends it on both sides, at once or when the other hub is back: for up to 30 days the program goes on running here to tell it,
also when there is nobody else. The chat stays and can be read, and what never went over says "Not delivered". With a new link the two
go on in the same chat.

## The way between

As with [passes](passes.md): a small program locked in by the system (`src/road/door.mjs`) reads what comes from outside, its bytes go
through the hub (`src/road.ts`) to the one relay, and the relay sees sealed bytes. There is one program for all friends. It runs only
while there is a friend or a link somebody may still use. A computer that cannot lock it in is told so at the first link.

A friend's hub can ask five things: `hello` (its name), `take` (what was written), `file` (a piece of a file that this side sent in
this chat), `there` and `bye`.

## Nothing lost, nothing twice, in order

What Sam writes goes into a numbered box in the same database as his hub (`src/connect-box.ts`). Robin's hub writes down what it took
before it says so, and how far it has come. After a restart, a cut line or a restored backup on either side it goes on from there.
Whether a message is there already is told by its writer's own number of it. What is not over there yet is listed as `waiting`.

- What could not come at once stands where it came, and says when it was written. The sender says how long ago, so two clocks need not agree.
- What cannot be shown is said in the chat and holds nothing up. Of a poll the question comes across, votes do not.
- Edits, deletions, reactions and replies reach the same message on the other side. Each can change only their own.
  A reaction with an emoji of this hub's own is refused with a sentence: over there it is none.
- A file is fetched in pieces and checked against its sum before the message with it appears. One with more than 300 KB comes beside the
  chat, so what is written after it does not wait, and goes on after a cut where it was. Until all of it is there the message says "Not delivered yet" to its writer. One file can have up to 500 MB, all of a friend's in a day 5 GB.
- The box keeps 30 days. A backup older than that, put back, leaves out what was said between.
- Two copies of one hub that are both on (an old computer beside its backup on a new one) share one key: the friend reaches the one that came
  last. What the friend writes reaches the other when it is alone again, and what waited there goes then. Neither shows what the person wrote in the other.
- A backup put back opens no link again. A friend you disconnected since is connected again, unless their hub has heard of it.

## A call

The telephone of a direct message, as between two people of one Vocorum: it rings in every open window, is one
alert if none is in front, and leaves one line in each chat. A phone whose app is closed, or that is locked, does not ring.

- **Each side has its own room** (`src/voice.ts`), and in it a guest who stands for the other (`src/connect-calls.ts`). Ringing, alerts,
  Do Not Disturb and the line in the chat are therefore the ordinary ones, and each hub decides them for its own person.
- **What is told:** `call` `{ on, mute, deaf, n }`, and with it `ring` or `no` (Decline). At every change and every 5 seconds of a call.
  A friend whose hub is silent for 20 seconds is out of the room. A friend's hub may begin 10 calls in ten minutes.
- **The sound** goes as it is, 20 ms Opus packets, over one held stream each way on the same sealed line. Nothing is sent before the other
  has answered, and none is kept. When 0.7 s are on their way unheard, new sound is dropped, so it is never late for long.
- **Files make room.** The relay lets about 350 kbit/s through. While somebody speaks, whatever is long goes at 100 kbit/s in all.
- Both need this version: `hello` says `can: ["call"]`. `call` of a friend in `GET /client/friends` is `yes`, `away` (his computer can't be
  reached) or `old`; `FRIENDS_CHANGED` tells when it changes. The room (`/client/voice`) answers 409 where it is not `yes`.

## What a friend is here

A person in no server with no device. No code signs anybody in as him, he stands in no list of people, and only his one chat opens for
him while you are connected. His words come in as plain text: mentions, channels and custom emoji of his hub become their names, and a
page he links to is not opened by this hub, as that would tell the page's owner this hub's address.

A file of his is opened by the same programs as a member's: sharp makes the smaller pictures, ffmpeg a film's still, its copy for
every app and a sound's waves. Nothing writes his voice notes down, and no agent is given his files.

| `/client/friends` (the hub's owner only) | |
|---|---|
| `GET /client/friends` | each friend: `user_id`, `name`, `channel_id`, `state` (`on`, `off`: you disconnected, `left`: they did), `since`, `waiting` (message ids not over there yet) |
| `POST /client/friends/link` `{ places }` | a new link, for 1 (or up to 10) people: `id`, `link` (`vocorum://connect/…`, also for a QR code), `until`, `places`, `taken` |
| `GET /client/friends/link`, `GET /client/friends/link/:id` | those of the last day: `id`, `until`, `places`, `taken` (`id` and `name` of each who came). The link itself is kept nowhere |
| `DELETE /client/friends/link/:id` | nobody comes in with it any more; who came stays |
| `POST /client/friends/look` `{ link }` | who it is from, without asking anybody: `name`, `until` |
| `POST /client/friends` `{ link }` | Yes. 410: the link is over. 504: the other hub does not answer |
| `DELETE /client/friends/:user_id` | Disconnect |

Events: `FRIENDS_CHANGED` (read the list again) and `FRIEND_WAITING` `{ channel_id, waiting }`, when something is not delivered after
five seconds and again when it is.

## Work on the other computer

Off, and shown nowhere, unless the config has `"connect": { "relays": […], "rooms": true }`. A friend's agent can then be let work on
this hub's computer, for one job at a time (`src/connect-jobs.ts`), in a closed room (`src/room/`).

1. The owner chooses for each friend: **off** (at first, and again after Disconnect), **normal** or **trusted**. One choice for both ways:
   while it is off, agents here don't ask there either. He names the folders this friend may work in.
2. An agent of the friend asks for one folder and says what for. On normal the owner gets a card in the chat and one yes opens the room for this one
   job; a question nobody answers is over after an hour. On trusted nobody is asked.
3. The agent sends commands, one after another, and gets what they said, masked and at most 100,000 letters of it.
4. The job ends when the agent says so, after ten minutes without a word, after an hour, by Stop, by Disconnect, or when the hub stops.
   Nothing it started stays.
5. The folder is as it was. The owner looks at what was changed and takes files over, or none; after a week it is thrown away. On trusted
   ordinary files are taken by themselves. Three kinds always wait for him: files that start something, or tell an agent what to do
   (`.git`, hooks, scripts, `package.json`, `AGENTS.md` and others), and files he changed as well while the job ran.
6. For a week one press puts all of it back: what was replaced or deleted returns. A file he changed since stays as he left it.

While agents are off on one side, what its own agents asked for ends as well, and the thread that waits is told.

At most 20 jobs a day for each friend (the agent that asks for more hears when the next can go), one at a time, two on the computer, 300 commands in one. Both hubs write a record. Each
entry holds the sum of the one before. That shows a slip, not somebody who can write in the database: he can make them anew. At the end
it also says which sites were asked for and refused.

**A chat can be shared like a folder.** In the room it is one file, `chat.md`: the chat's words as they are at the yes, the newest 1,000,000
letters, as a [pass](passes.md) shows them, with keys covered, files by their names alone, and without what was a draft for somebody
outside. Private threads and the hub's own can't be shared. What is written in such a room is thrown away, and with the chat the share goes.

### A question to the owner's agent

A friend's agent can also ask, about one shared folder or chat, and gets words back. At most 2,000 letters each way, one question at a time.

1. The owner gets a card with the question: let the agent answer, answer in person, or no. A question nobody answers is over after a day.
2. Whoever looks for the answer is a new run of the owner's own AI, for this question alone (`src/friend-helper.ts`). It sits in a closed room with
   that folder and has one tool, a command there: 40 of them, five minutes. It gets our fixed words, the question, and what the room says;
   nothing of the owner, of this hub or of Kimaki. One thing we can't hold: another plugin of the owner's own in OpenCode that runs later
   can add to what it is told. After 150,000 letters from the room it has to answer, and one that breaks off gives a reason and no half answer. So whatever a question talks it into, it knows and can do no more than the friend's agent itself.
3. What it wrote is a draft. The friend hears of it when the owner sends it, as it is or changed. Keys in it are covered.
4. On trusted it is asked and sent without the owner. When it has no answer, the question waits for him after all.

Nothing it changed in the room is kept. Trusted is switched on by a person alone, in the app.

### Trusted: one quiet line

Fewer questions, never a thinner wall: the closed room, the covered keys and the limits are the same. What differs:

- Jobs and questions go without the owner. In the chat each is one line (`line: true`): no card, no alert, and not unread where he had read all.
- What was changed goes into the folder by itself, and "Put back" brings back what was there. What starts something by itself, or what he changed too,
  waits: the line becomes a card (`held` says why) at the end of the chat, and calls him. So does a question his agent had no answer to, or that
  no agent of his can look at. Nothing waits without a word to him.
- One that was stopped, switched off or out of time says so on its line. On the side that asked, a line that waits for a yes, or whose friend's
  computer can't be reached, has a clock and not the dots of one at work.
- 100 jobs and 100 questions a day, in place of 20, and three questions at once. Jobs stay one at a time.

Code by somebody else that you run is code by somebody else, on Trusted as anywhere.

On the side that asks, a job or question is always such a line in the chat with the friend (`side: asks`). In the thread whose agent asked, its answer or its
end is one line as well: `author.writer.friend` `{ id, name, job, message }`. Its words are the friend's: they count as no end, failure or question of that
thread's own agent, and **no bot is ever given such a message** (gateway, history, pins): one that takes a bot's words for a prompt would
take a stranger's. No link between threads is read out of a friend's words either. `GET /client/channels/:id/links` names the friend there, `kind: friend`.

### The room

| | |
|---|---|
| In it | the system's programs, a node with npm, the shared folder (a layer over it, or a copy), an empty home |
| Not in it | every other folder, logins, keys, the environment, other programs, services of this computer, sockets |
| Hidden | files named like a secret (`.env`, `*.pem`, `credentials`, `*wallet*.json` and others), and small texts with a key in them unless he lets them be seen. They are there, and empty. `.git/config` comes without a login |
| Not said | the account's name, his full name, the computer's name, its time zone, the way to the folder |
| The way out | package registries by name, over https, through the hub. The name is read in CONNECT and in the greeting of TLS |
| Limits | 2 GB of memory, 256 programs, half an hour for one command; it goes behind what he does himself, and ends when the disk has less than 2 GB left |
| Linux, WSL | namespaces and a filter on system calls. A layer lies over the folder, so its size does not matter |
| Linux that lets nobody make namespaces (Ubuntu since 24.04) | Landlock 3 or newer (Linux 6.2), the filter, and a helper outside that does a few things for the job, inside the room alone: rights and dates of files, ending its programs, the way to the door. On a copy, so a folder up to 2 GB with 10 GB left on the disk; no server can run in it |
| macOS | the system's sandbox and a watcher for memory and what is left. On a clone, up to 2 GB; no server can run in it. Needs Apple's command line tools |
| Windows | none; in WSL as on Linux |

Rooms lie in `/var/tmp/vocorum-rooms-<number of the account>`, for him alone. A program of its own serves them (`src/room/serve.ts`), so the
hub never waits while a large folder is looked through.

**On another computer** Kimaki brings the same program with it and runs it; the hub can't send another one. Both say which one they have, and two
that differ don't work together. When that Kimaki ends, or hears nothing for an hour, every room there is closed. A computer that is not wholly
the owner's has none.

A room is offered only where it was tried on this computer: a program in it attempts all of the above, opened as every room is, and each
attempt has to be refused (`src/room/prove.ts`).

**What it does not stop:** a hole in the system's kernel. What the owner takes over and runs. A secret in a file that neither its name nor its
text gives away, or that lies in git's history: he shares the folder, so the friend's agent reads it, names in it too. On Ubuntu's kind of room
and on a Mac: whether a path outside exists, and its size and date, to who knows the path already. What is said to a registry once the way is open. The
friend's answer, which the agent that asked reads like a page of the web.

| `/client/friends/:user_id/work/…` (the hub's owner only) | |
|---|---|
| in the chat | a message of the friend's with `friend_job` `{ id, side, name, what, state, why, taken, back, files, line?, held?, chat? }`, on this hub alone |
| in `GET /client/friends` | `work`: `level`, `folders` (`id`, `name`, `folder`, `machine`, `show`; of a chat `id`, `name`, `chat`), `jobs` (`id`, `side` `gives` or `asks`, `name` of the folder, `what`, `state` `asked`, `open`, `ended` or `refused`, `why`, `asked`, `opened`, `ends`, `commands`, `taken`, `back`, `message`) |
| `POST level` `{ level }` | `off`, `normal` or `trusted` |
| `POST folders` `{ machine, folder, name, show }`, `DELETE folders/:id` | `machine`: another computer of the owner's, by its name here; without it the hub's own. `folder`: a whole path, or from home with `~/`. The answer has `hidden`, by name, and `keys`, by what is in them. `show`: those of them that may be seen; sent again for the same folder it is changed. 409 where no room holds, and why |
| `POST jobs/:id/yes`, `no`, `stop`, `leave` | `leave` throws the changes away |
| `DELETE folders/:id?unless=work`, `POST folders/:id/back` | 409 while a job is asked for or open there, and nothing is taken back. `back`: the same one again, in its place; of the last 20 taken back since the hub's start, else 410 |
| of a question | in `jobs` `question: true`, `answer`, and the state `draft`: `answer` lies before the owner, or is null and `why` says so. `yes` lets the agent look (409 where none can: `work.answers`), `POST jobs/:id/answer` `{ text }` sends |
| `POST folders` `{ chat, name }` | shares the thread with this id; asked again nothing changes. 404 for one that can't be |
| `GET jobs/:id/changes`, `POST jobs/:id/take` `{ files, all, yours }` | each with `file`, `how`, `size`, `program`, `care`, `hidden` (his holds a key, so the room had it empty; never taken), `yours` (he changed it too; taken only when its name is in the list `yours`). `left`: what was not taken, and why |
| `GET jobs/:id/changes/file?name=…` | `before` (his now) and `after`, masked; null where there is none, or it is no text, over 200 KB, or hidden. In `changes`, `added` and `removed` count the lines of texts |
| `POST jobs/:id/back` | puts back what was taken, while `back` is true. `left` as above |
| `GET record` | `whole`, `entries` |
| `GET jobs/:job/record` | the same of one job, also while it works, and on the side that asks too |

| `/hub/friends…` (an agent here, with its computer's bot token) | |
|---|---|
| `GET /hub/friends` | friends with agents on: `name`, `reached`, `folders` |
| `POST /hub/friends/jobs` `{ friend, folder, for, thread }` | the job: `id`, `state`, `why`. `thread`: whose agent asks |
| `GET /hub/friends/jobs/ended`, `POST /hub/friends/jobs/:id/told` `{ state }` | how the jobs of this computer's threads stand that it was not told of yet: a yes, a no, the end. Announced by `FRIEND_JOB_SETTLED` `{ id }` |
| `GET /hub/friends/jobs/:id` | how it stands |
| `POST /hub/friends/jobs/:id/run` `{ command, key }` | `key`: a name for this command; the same again runs nothing a second time. `n`, `code`, `out`; or `running`: then `GET /hub/friends/jobs/:id/:n` until it is done, 20 seconds each |
| `POST /hub/friends/jobs/:id/end` | done |
| `POST /hub/friends/questions` `{ friend, folder, question, thread }` | a question, a job of its own kind: `question: true`, later `answer`. Told by `FRIEND_JOB_SETTLED` when it was answered or refused |
| `FRIEND_QUESTION` `{ request, job, words, tool, question, ms }` to a Kimaki that said `friend-answers` | start one run with these texts and the one tool `room`, whose description is `tool` |
| `POST /hub/friends/answers/:job/run` `{ command }`, `GET /hub/friends/answers/:job/:n` | that tool: `code`, `out`, or `running`, as above. 409 says what to do, 410: the room is gone, end the run |
| `PUT /hub/friends/answers/:request` `{ text }` or `{ why }` | what it wrote, or why not |

The features `friend-jobs` and `friend-rooms` stand in the hub's hello while this is on.
