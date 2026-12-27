# Reading a thread of another computer

"Go look at that thread" works for a thread of any of the owner's computers. Each computer's bot is only in its own
servers, so the hub hands the chat over. It reads only: no read mark, no notice, no entry anywhere.

With the machine's hub bot credential, both `GET`:

- `/hub/threads/{thread}/chat?from={asking thread}&before={message}&limit={0..100}`: `{thread, messages, more}`, oldest first,
  the newest 50 without `limit`. `thread`: `id`, `name`, `project`, `computer`, `state` (`working`, `waiting`, `idle`), `offline`
  when that computer's bot is not connected, `shared` when others read the asking chat who cannot see this one. `more`: there are
  older ones, `before` them. `limit=0` gives no messages. The Discord number of a mirrored thread works as well.
- `/hub/threads/find?q={words}&from={asking thread}`: up to five `threads` whose name or work fits what somebody says ("the login
  page thread", "the one who did the login page"), the best first, each as above with the beginning of what was last said. `sure`: fits about as well as the best, and is
  not silent for a week longer than the newest of these. A whole name goes before a longer one that has it in it,
  and before work. Work is how many of a thread's messages of the last 60 days have these words; a thread that only mentions them is
  offered, never `sure`. The asking chat's own project and what was worked in lately count too.
  Two of them are for the person to choose from. In a chat others read, only threads that all of them may read are looked through (`limited`: true);
  a thread that somebody named there himself comes with its number and name alone. `unasked`: it may be read, but its agent takes
  no question from here until somebody names it here himself (`questions.md`, 2). `read_by`: who reads it and not this chat, by name.

A bot that does this says `reads-threads` in its hello. The app finds the word beside `projects`, in `features` of
that computer in `machines` (`/client/overview`, `MACHINES_UPDATE`), while its bot is connected. A semi-trusted computer never has it.

Messages hold the words, embeds, buttons and file names. Keys are covered, and a link to a file opens nothing by itself.

## Who may read

What an agent reads can end up in the chat it works in, so it depends on who reads that chat. Every no is the same 404 as for a
number that does not exist. Its words differ only by whether others read the asking chat.

1. A semi-trusted machine reads nothing here, and nothing in its server is read from outside.
2. `from` is named, and it is a chat where that machine's own agent works.
3. Then one of:
   - everybody who can open `from` may read the thread. In a chat only the owner reads this is always so. Members, guests with whom
     it is shared, and who reads it on Discord are all asked for; when it is shown in a Discord channel the hub does not have, everybody
     in the chat's server is asked for. That needs its computer to say that the copy is in that server; else who reads it is not
     known, and this does not hold;
   - a person who may read the thread named it in `from` himself in the last 24 hours, and nobody who may not read it has written
     there since. By link, `#` or number; or in his last message by its full name, when that has more than one word and he can read
     only one thread of that name. A voice note counts by the words his machine wrote under it, a message typed on Discord from when
     it was written there. A quote, a code block, a forwarded message, a file and anything a bot wrote do not count.
     "Written" is also a command, a press, a changed message, and what a bot writes out for somebody (`» **name:** words`).
4. This is asked again after the messages were read, before they are sent.

A guest never counts as somebody who may read the thread: he may have been given a part of it.

## What this does not stop

An agent with full rights on a machine holds that machine's credential, so it can name another of its own threads as `from`. And
threads of its own machine it reads there, without asking the hub. A press on Discord itself does
not reach the hub, so it is not seen as writing.
