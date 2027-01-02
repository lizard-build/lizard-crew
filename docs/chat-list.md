# The chat list: what each chat needs, Done and Snooze

The list has groups, in this order:

1. **Needs you**: the chat asks something, failed, or its snooze ended.
2. **Working**: a turn or a background task runs.
3. The rest, by time.

**Done** and **Snoozed** are lists of their own behind a line under the chats. A search shows what it
found as one list.

The state comes from `chatStates` frames (daemon.rs `tell_states`), the marks from the chat's line in
`chatList`. `Web/pwa/inbox.inc.js` picks the group (`botGroupOf`), `app.js` lays the groups out
(`__botListGroups`), for the first frame too: it draws the list of last time before the host answers.

## Marks

The host keeps them in the chat book (`host/src/chat_book.rs`), so every app shows one list. A chat has
one mark or none; its line carries it as a time in ms:

| In the line | Means | Ends with |
|---|---|---|
| `done` | the user is done with it | the user's next message, or a turn it begins by itself |
| `snoozed` | out of the list until that time | its time, a question, an error, the user's next message |
| `back` | its snooze ended | the user opens it or writes in it, Done, a turn |

The app sends:

    { type: "chatMark", sessionId, mark: "done" }
    { type: "chatMark", sessionId, mark: "snoozed", until: ms }
    { type: "chatMark", sessionId }                              // takes the mark off

Every 30 seconds the host looks for snoozes whose time has come and sends a push for each ("The snooze
is over."). A prompt the host sends itself (a wake, a routine) leaves a snooze as it is. A computer that
sleeps wakes for it: the host's alarm is set to the next snooze too (docs/limits.md, "The alarm").

A page finds out from `cloudHello` (`chatMarks: true`) whether the host knows marks. With an older host
the groups are there and the two buttons are not.

`node Web/test/pwa.mjs list` tests it, `--width 390` on a phone.
