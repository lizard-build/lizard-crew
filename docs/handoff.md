# Another agent in the same chat

The model menu ends with "Continue with" and the other agents that are signed in. The pick changes only
who gets the next message: until that goes out, the old agent's conversation is untouched and the user
can go back to it.

A ChatGPT chat whose account is no longer in use goes on the same way, from ChatGPT to ChatGPT, when its next
message goes out (docs/accounts.md). `to` is then the account's name.

Each agent keeps its conversations in files of its own, so the chat goes on in a new conversation. The
user sees one chat: the older conversation stays above, with the line "Continued with …" between them.

## What the new agent gets

The first prompt carries a block the panel does not show (`host/src/handoff.rs`): the user's first
message, the latest messages with what the old agent ran (about ten thousand tokens), and the path of a
file with the whole conversation as text, `<state>/handoffs/<session id>.md`. The newest 200 files stay,
4 MB each at most.

## Frames

The next `prompt` (with the new agent's `start` before it) names the conversation it leaves:

    { type: "prompt", id, text, handoff: { agent, sessionId, cwd, name, to } }

`name` is what the user calls the old agent, `to` the new one. The host reads that conversation, holds
what the chat's apps send meanwhile, and sends the prompt with the block. Every prompt there carries the
block until the new agent begins a turn: a turn that never began told it nothing. Then the new
conversation takes the old one's place in the chat book (`Book::take_over`), with its title, its mark
and `from`, the conversation before it.

An edit of the first message after a change of agent starts that conversation again:
`{ type: "rewind", …, handoff: true }` makes the host put the block in once more.

## Reading it back

`loadTranscript` of a conversation with a `from` goes on into the older one when its own pages end
(`transcript::join`): the cursor becomes `{ kind: "earlier", agent, sessionId, cwd, cursor }`. Turns of an
older part carry no index, so the panel gives them no Edit: nothing can cut that conversation now.

Not in an incognito chat, a bot's chat (but see `docs/accounts.md`) or a cloud session that is only watched. A page finds out from
`cloudHello` (`chatHandoff: true`) whether the host can do it; with an older host, another agent opens a
new chat as before.

`node Web/test/pwa.mjs handoff` tests it on stand-ins for the agents, `--width 390` on a phone.
