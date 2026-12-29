# Interaction telemetry

The hub's owner can record how he himself uses the app, on his own devices, to see which screens and
controls are used most and where a gesture goes wrong. It is **off** until he turns it on in Settings, Privacy.
What is recorded stays on the hub and is never sent anywhere else.

- **Who:** only devices signed in as the hub's owner record, and only while he has it on.
  Nobody else's device records, sends or is even told the setting exists.
- **What is recorded:** the kind of view (a channel, a thread, a direct message, a page:
  never which one), taps, long presses, swipes (direction, distance), scrolls (which list, how far,
  how long), focus, key presses as a count per burst, layers that open (menus, sheets, dialogs),
  the app going to the back and coming to the front, the keyboard, the network (gone, back, or changed;
  on an iPhone or iPad also whether it is Wi-Fi or mobile data now, never its name), the window's size.
  Each with a time, and a place as a share of the window.
- **How a control is named:** by what the source code calls it: tags, class names and roles of the
  control and of up to three things that hold it (`footer.footer > div.composer > button.mic`).
- **What is never recorded:** typed text, which keys, message content, labels, titles, names, and
  the ids of channels, threads, messages and people. The page does not collect them, and the hub
  does not trust the page: it rebuilds every event from a fixed list of kinds and fields, and keeps
  a word only when it is in a fixed vocabulary. A view is one of a short list (`channel`, `thread`,
  `dm`, `mentions` ...) or a page this hub has. A state word is one of a short list. A control's
  name must be a path of at most four parts, each an HTML tag (an unknown one is kept as `x`),
  class names that the web app's own stylesheets define, an ARIA role and an input type. A word
  outside its list is left out; a name of any other shape (a label such as "Save draft", a
  sentence, an address) is dropped whole.
  What comes beside the events is rebuilt the same way: the app's label from a version, a build
  number and a platform out of a list (or a browser's family), and the page's session as a short
  mark the hub makes itself. The commit of the screens the device runs (`ui`) is added by the hub
  from what the app told it, when it connected or when its page had drawn, whichever was later, never taken from the batch.
- **When his devices connect:** while it records, and only with `VOCORUM_DEBUG=1` on the hub, the hub
  itself keeps when a socket of one of his own devices opens and closes: the kind of device, the close
  code, how long it was open (only when all of that time was recorded) and how many of his were open.
  Nobody else's device is kept. It is erased and pruned with the rest.
- **Where it is kept:** `<hub data>/telemetry/<device id>/<UTC day>.jsonl`, one line per batch with
  the time the hub received it, and beside it `<UTC day>.hub.jsonl` for when that device connected;
  readable by the hub's user only. 30 days and 500 MB at most; the
  oldest days go first. It is not part of the Discord copy, and a backup of the hub does not carry it.
- **While it records** the page's root carries `data-recording="on"`, for the app to show a mark.
- **How gestures felt:** for the gestures timed by the stall log (`web/src/perf.ts` `GESTURE_KINDS`:
  `mic-hold`, `mic-lock`, `mic-cancel`, `drawer-open`, `drawer-close`, `kb-dismiss-scroll`, `press-sheet`,
  `sheet-open`, `sheet-drag`, `list-scroll`), one event each: its kind, `ms` from the touch to the first
  frame that showed a change, and `c` the frames lost while it moved, at the screen's real rate. The hub
  keeps nothing else of them (no name, place or state word).
- **The app's own moves:** the iPhone and iPad app (feature `native-moves`) tells the page of each
  finished keyboard move and touch it timed on its main thread against the screen (window event
  `vocorum:native-move`). The page keeps each beside its gestures as `native-keyboard` or `native-touch`
  with `ms`, `frames`, `late` (gaps over a frame and a half), `longestMs` and `hz`, and, when the screen
  gave far fewer pictures than it can, `s`: what iOS says holds it down (`saving` for Low Power Mode, `hot`
  or `warm` for the device's heat, `none` when it names neither, as with Limit Frame Rate in the settings
  for Accessibility, of which iOS tells an app nothing). Numbers and that one word only; the page sends
  them the same way, felt-wrong marks included. The hub keeps those fields, bounded, and nothing
  else of them. The page's own timings of the same touch stay: this is a second source.
- **A sheet let go of:** when a finger (or a pen) that had drawn a sheet lets it go, one event
  `sheet-release` (`web/src/perf.ts` `RELEASE_KINDS`) with what the page decided on: `s`, what the sheet
  did (`closed`, `back` to where it stood, `half` or `full` for its other height, or `cut` when the touch
  did not end with a lift, which sends it back whatever its speed); `dy`, how far it had followed the
  finger in px; `sp`, the speed of the last move it saw in px/ms; `gap`, the ms from that move to the end
  of the touch (a throw counts under 100); and `moves`, the moves it saw. It is kept beside the gestures
  and sent the same way, felt-wrong marks included; the hub keeps that word and those four numbers,
  bounded, and nothing else of it. It is there so that a sheet that stays after a flick on a phone can be
  read from the phone's own record.
- **Jump to present:** a second after each press, one event `jump-landing` (`web/src/perf.ts` `LANDING`)
  with `dy`, the px the list still is from its end, and `s`: `end` when the list is kept there, `his` when he
  has moved it himself since. It is kept and sent as the gestures are; the hub keeps that word and that number,
  bounded, and nothing else of it. `end` with more than a few px is a press that did not do what it says.
- **Whether what he reads moves by itself:** when the message he reads moves more than 2 px on the screen with no
  finger, wheel, key, press or keyboard in the half second before, one event `read-moved` (`web/src/read-moved.ts`): `dy`,
  how far, and `s`, what had just changed (`message`, `edit`, `picture`, `older` messages, `width`, `box`, `size` for
  anything else that grew, `scroll` where nothing had), or `end` for a list that was to stay at its newest message and is
  short of it. As he leaves the chat or puts the app away, `read-held` with `c`, how many changes moved nothing, further
  up (`read`) or at the newest message (`newest`). Never which chat, which message or what came.
- **The line that says who works:** "Studio is working · 2m 14s" should stand from a run's start to its end. When it goes
  and comes back within one run, or its time falls, the page records one event `run-line` (`web/src/run-line.ts`): `s`
  (`back` it was away, `again` its time fell within the run, `next` it went straight into another run whose time began
  anew), `ms` for how long it was away or by how much it fell, and `c`, the seconds it had said. Never which thread or
  agent. Nothing is recorded while the line does as it should.
- **Taps in his hand (iPhone app):** each haptic the page asks the app for is one event `haptic` (`web/src/haptics.ts`):
  `s`, its kind (`light`, `medium`, `success` and so on), and `ms` until the app had played it, left out where the app did
  not say so within a second. iOS does not say whether it was felt: one that is here with its `ms` and was not felt was
  muted by iOS. With the view it was in, as every event; never what it was for.
- **The microphone:** each press on it that came to record is one event `mic-live` (`web/src/app-mic.ts`), at the press: `ms`
  until it recorded, `s` whether it stood open still (`warm`) or not (`cold`), and in the iPhone and iPad app `took`, the
  ms of each step there by name (`session`, `node`, `ready`, `engine`, `file`, `first`), with `haptics` 1 where iOS plays
  taps while it records;
  and what it was opened on: `playing` 1 where another app played, `hears` and `speaks` (1 the device itself, 2 wireless,
  3 by a cable, 4 another, 0 none), `rested`, the seconds since it was last open, 999 at most. Never how long the note was, or anything of it.
- **A recording that ended by itself:** where the iPhone or iPad app ends one, or cannot begin it, one event `mic-end`
  (`web/src/app-mic.ts`): `s`, which way, one of eight words (`call` for whatever took the microphone, a call, an alarm or
  Siri; `background`, the app put away; `route`, another microphone; `none`, `denied`, `busy`, `failed`; `silent`, the app
  gave no answer), and `ms`, how long it had recorded by then. Nothing else of it; one he ends himself is not kept here.
- **A recording that rested:** where a phone call, an alarm, Siri or a call in Vocorum had the microphone for a while, one
  event `mic-rest` (`web/src/recorder.ts`): `ms`, for how long, and `s`, how that ended: `on`, the recording went on;
  `send`, `dropped` or `lost`, he sent it, he threw it away or it broke off as it rested. Not what took the microphone.
- **An agent's voice cut off:** when he speaks over it in a talk, one event `voice-cut` (`web/src/voice.ts`), at the moment
  it fell silent on this device: `ms`, how much of its sound still waited here and was let go, and `c`, the ms the device's
  own output adds. Never a sound, or a word of either.
- **A voice that stood still:** when the sound of a voice in a call or a talk stops in the middle and goes on, one event
  `voice-gap` (`web/src/playout.ts`), as it goes on: `ms`, for how long, and `s`, whether its sound came `late` to the page
  or the device's own output was `stuck`. A pause of the speaker is none. Never a sound, a word, or whose voice.
- **Older messages as he scrolls up:** each time outlines, or the V, have stood in his view for messages still to come, one event
  `history-wait` (`web/src/history-record.ts`): `ms`, for how long (none under 200 ms), and `s`, whether at the `top` of the list or in a `gap`.
  One wait is told in parts: anew as a page lands, and as the V at the edge gives way to outlines.
  As older messages go in, one event `history-landing`: `c`, how many, `s`, whether the list was at `rest` or its glide was
  ended for them at its top (`edge`), and `ms`, how long until it moved again, left out after five seconds. Never which chat.
- **How long a chat takes to open:** each press that leads to a chat (a row of a list, an alert, a mention, a link, a swipe or a
  step back, a key) is one event `chat-open` (`web/src/chat-open.ts`): `ms`, from the lift of the finger or the key to the second
  frame after its messages were put in their place, when the first with them has been painted; `c`, the messages drawn; and `s`, where they
  came from: `here` (in memory), `kept` (on the device), `hub` (asked for), or `left`, when he went away before they stood or the chat could not be opened,
  with the ms until then. A slide or a fade over them is not waited for. No press, no event. Never which chat.
  Beside it one event `chat-newest`: `ms` from the same lift until the chat's newest message was among them, with the same `s`
  (what is `kept` on the device ends before it), or `left`, when the messages stood and he went away before the newest was there.
- **How long the app takes to start:** once for each load of a page that was in view all the time, one event `app-start`: `ms`, from
  the page's own beginning to the frame with the lists and the messages of the place he left, `c`, how many of those ms had gone
  as the page's own program had been read and run, and `s`, `kept` where both were the device's own or `hub` where the hub was
  waited for. What the app does before its page begins is not in it. None where he
  signed in first, or went elsewhere meanwhile.
- **How a move begins:** a chat, a page, a sheet or a drawer that comes or goes is one event `move-start`
  (`web/src/first-picture.ts`): `n`, what moves, `ms`, how far on it was by its own clock when its first picture was drawn, and `took`:
  `press`, from his last touch or key until it was set off, `wait`, until a frame began, `draw`, the page's work in that frame, and
  `whole`, how long the move is. Of `press`, each from his touch on: `click`, its click came, `app` and `chat`, those began to draw,
  `dom`, what was drawn stood in the page, and `laid`, it was measured for the first time. One frame too much in `ms`: what the stylesheet sets off (a sheet that rises) in Chromium, so on
  Android and Windows, and everywhere what is set off within a frame.
- **How long the system takes to press:** a `tap` carries `c`, the ms from the lift reaching the page until its click did. None
  where no click came.
- **Taps that turned their control:** a `tap` carries `s` `changed` where the control he tapped said something else of itself a
  moment later: folded out or in, pressed, chosen, ticked, or a film or sound that began or stopped. So one that opened no layer
  still shows that it was answered. On a message box it says that the caret moved, or words were picked: never where, or which.
  A tap there without it is no proof that the caret refused: iOS sets it to the edge of a word, so a second tap in the same word
  rightly leaves it, and a caret that moves later than 350 ms after the lift is missed.
- **Taps that came to nothing:** a tap on a control that the browser did not press is one event `dead-tap`
  (`web/src/dead-taps.ts`), kept as the finger came down: `n`, the control, `ms`, how long the finger was down, `c`, 1 where the
  app pressed it after all, and `s`, why: it had `moved`, was `covered`, `gone`, `anew` (gone, with its like in its place), `off`
  (disabled) or `leaving`, the tap stopped a gliding list (`glide`), or it stood there all the time (`lost`). A tap that hit no
  control and is followed within 1.5 s by one on a control at most 44 px away is one with `s` `beside`: `ms` between the two and
  `c`, how many px off. A tap that was pressed leaves none, and so does one that the page takes for a control beside it: for a
  round button that floats over a list, or for the message box's field in the empty part round it.
- **How a film ran:** each stretch he plays of a film with controls is one event `film` (`web/src/film-watch.ts`), at the
  press on Play; one that runs longer than 30 s is told in parts. `s` is where (`chat`, `viewer`, or `panel` for the
  Workspace), and `took` holds numbers: `first`, the ms from Play until it ran (left out where it never did, and in later
  parts); `clock` and `film`, the ms it ran by the clock and the ms of the film that went by, the same when all is well
  (a jump to another place is left out, and another speed is taken off); `shown` and `dropped`, the pictures the player
  counted and those it left out; `waits` and `waited`, how often it stood still for more of the film and for how many ms;
  `others`, the other films on the page that held an address; `talk`, the ms since a talk or call in this page ended (an
  hour at most, 0 while one went on, left out where there was none). Never which film or its name; its length is not
  written down, though the parts of one played whole add up to it.
- **What could not be drawn:** when the app, or one message or document in it, fails to draw, one event
  `fault`: `s` (`app` or `part`), `e` the error's name from a fixed list (else `other`), `at` where it was
  thrown and `in` the parts it was in (three places at most each: script `f`, line `l`, column `c`), and `c`
  the number React gives for its own errors. **Never the error's message**, which can quote what was written.
  The hub keeps a script's name only when it serves that script. The same place is told once in the life of a
  page and sent at once. The page that says "Something went wrong" shows the same under Details, whether
  recording is on or not. To read a place: build the commit in `ui` and look it up in that script.
- **Red notes:** each time a red note comes up (`web/src/red-notes.ts`), one event `notice`: `s`, `pressed` where a finger, a
  mouse button or a key went down in the three seconds before it, else `self`, and `c`, a number under a million made from the
  first sentence of its words. **Never the words**: who has the source finds the sentence by its number, and a guess at
  the words could be checked against it.
- **Felt wrong:** the app calls `feltWrong()` (`web/src/telemetry.ts`; window event `vocorum:felt-wrong`,
  sent when the person shakes the phone, taps with three fingers on an iPad, or presses Cmd+Shift+Y on an iPad's
  or a Mac's keyboard, Ctrl+Shift+Y on Windows) and the gestures of the last 10 s go at once as one batch flagged
  `felt: "wrong"`. Settings, Privacy, Felt wrong lists the latest marks.
- **Off until he chooses:** a hub on which the switch was never used records nothing. What he chose is kept with the hub's other
  settings (`hub_flags`), over every update and in a backup.

## The timeline

The Usage page has a third view, Timeline, for the owner, on a hub with the feature `telemetry-timeline`: a bar a day for
the last thirty days, and for the day he picks a lane for each device with the stretches it was in use. Settings,
Privacy, "See the timeline" leads there.

- **In use:** the app was in front and he did something at least every five minutes. What the app tells by itself (the
  network, a wait) is no use. Minutes away are not counted; a stretch goes on over an absence of less than five.
- **Marks:** red where he said it felt wrong; a grey line under the stretch where a frame came more than 100 ms late or a
  gesture was answered after more than 200 ms (the half second of a long press taken off); a grey block from `offline` until
  the network was back.
- **Pressed twice, nothing happened:** the same control tapped again on the same spot within 0.25 to 2 s, with nothing opened,
  typed or focused between.
- **Words:** the hub answers in plain words ("Tapped Send"). One table, `src/telemetry-words.ts`, has them for the common
  controls; the rest are called by what they are and where ("a button in Settings"). A path of class names is never sent.
- **Devices** are told apart by their names on the hub; those it does not know any more are one lane, "Removed device".

## The speed

The fourth view, Speed (feature `telemetry-speed`): for each device what he waited for, as a word (quick, fine,
sometimes slow, slow), the middle time and where the slowest tenth begins. Each row is of the last two days, and of days
before them only until it has 100 of a kind, a week back at most: a wait that has been cured is not to stand there for a
week. The counts under a device are of seven days. Never the average, and no word under 30 of a kind. `src/telemetry-speed.ts` says which events count; `web/src/usage/speed.tsx` from when on one is slow.

- **Left out, as they are no waits:** `run-line`, the `ms` of `history-landing`, how long a list glides on, a stroke at
  the end of a list (it has no `wait`), and a sheet that a long press opens (its time holds the finger's own half second).
- **Not one bar for all devices:** a finger, a wheel and screens of 60 and 120 Hz have different numbers by nature.
- A time on a computer can be of a window that nobody looked at, which is drawn rarely.

## Show touches

While recording is on, the owner can turn on **Show touches** in Privacy for a screen recording.
It is off by default, applies to this page only and turns off on reload or when recording stops.
Dots follow fingers, a pen or the mouse inside the page. It does not start a screen recording.
The short strip by the top edge marks when a press began, so a film can be compared with the
existing records. It carries only a repeating clock, no account, device or session identifier.
There are no additional requests or stored events. The strip is 24 bits, most significant bit
first: `0xb2`, 12 bits of device time in 4 ms ticks modulo 4096, then the XOR of the three
time nibbles. The time marks the page receiving the press, not the display presenting a frame.

## Routes (the owner only; anyone else gets 403)

- `PUT /client/telemetry/setting {on}`: on or off for the hub. The owner's open pages follow at
  once (the `TELEMETRY {on}` event). `/client/state` carries `telemetry` for the owner, and the
  feature `telemetry`.
- `POST /client/telemetry`: a batch `{gen, session, sent, size: [w, h], app, dropped, felt?, events}`; answers
  `{on, gen}` (a page told `on: false` stops; a batch with another `gen` is not kept). At most 256 KB and 500 events.
- `GET /client/telemetry/days`: `{on, days: [{device, name, day, bytes, hub}]}`: `bytes` of batches and
  `hub` of connections kept for that device and day.
- `GET /client/telemetry/felt`: `{marks}`, the latest 20 "felt wrong" batches with `device` and `name`.
- `GET /client/telemetry?device=<id>&day=<YYYY-MM-DD>`: `{batches}`.
- `GET /client/telemetry/timeline?days=<ms>,<ms>...`: `{days: [{since, devices: [{name, minutes}]}]}`. The times are where each
  day begins in the reader's zone, and the end of the last; 31 days at most.
- `GET /client/telemetry/timeline/day?since=<ms>&until=<ms>`: `{since, lanes: [{id, name, minutes, used, offline, slow, wrong}], most, again}`.
- `GET /client/telemetry/timeline/lines?device=<id>&since=<ms>&until=<ms>&skip=<n>`: `{lines: [{at, text, tone?}], total}`, 60 at a time.
- `GET /client/telemetry/timeline/speed`: `{days, devices: [{name, rows: [{id, n, mid?, tenth?, was?}], counts, wrong}]}` of the last seven days, in ms.
- `DELETE /client/telemetry`: erases everything recorded, and answers `{erased, gen}`.

**An erase draws a line.** The hub keeps a generation number (`telemetry_gen` in the owner's
`/client/state`, `gen` in the `TELEMETRY` event and in every answer above). A batch is kept only when
its `gen` is the current one. Erasing, and turning recording off, move the number on: a batch another
device still held, or one on its way while Erase was pressed, is dropped when it arrives, and a page
that hears the new number throws away what it had waiting. Recording that is on stays on after an
erase and starts from nothing.

An event: `{k, t, m, v?, n?, s?, x?, y?, dx?, dy?, ms?, c?}`. `k` is the kind (`view`, `tap`,
`hold`, `swipe`, `scroll`, `focus`, `keys`, `layer`, `app`, `keyboard`, `network`, `resize`, `fault`, `notice`, `chat-open`, `app-start`, `move-start`, a
gesture's kind above, or an app's move), `t`
the device's clock in ms, `m` ms since the page loaded, `v` the kind of view, `n` the control or
list, `s` a state word (a direction, `front`, `up` ...), `x`, `y` a share of the window, `dx`, `dy`
px, `ms` a duration, `c` a count; an app's move alone carries `frames`, `late`, `longestMs`, `hz`.
