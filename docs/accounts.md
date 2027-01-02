# Several accounts of one agent

Settings → Agents shows the accounts of Claude Code, ChatGPT and Grok that this computer is signed in
to, ten of each at most. One of them is in use, in every chat. "Add account" signs in to one more, "Use"
changes to another one, the bin removes one from this computer.

When the plan of the account in use has nothing left, the chat goes on with the next account that has
something, by itself. With "Switch when a plan runs out" off, the card at the end of the chat asks
instead: "Continue with b@x.y" comes first on it (docs/limits.md). When all of them are out, it waits for the
first that is back. Nothing goes back to the first account by itself.

In the chat a line says "Continued with b@x.y".

## Where the sign-ins are

The account in use is the agent's own sign-in, where the agent keeps it:

| Agent | File |
| --- | --- |
| Claude Code | `~/.claude/.credentials.json` (`claudeAiOauth`; other keys of the file stay), `oauthAccount` in `~/.claude.json` |
| ChatGPT | `~/.codex/auth.json` |
| Grok | `auth.json` in Grok's folder |

So a terminal sees a normal sign-in, and the agent renews it there. The others wait in
`<state>/accounts/<id>.json` (mode 0600). `<state>/accounts.json` keeps the choices. No token goes to an
app. `host/src/logins.rs` has all of this.

A new account signs in with an empty folder as the agent's home (`<state>/accounts/sign-in`), so the one
in use is not touched until the new one is there.

Claude's sign-in from the project's Agents page on Lizard is in the list too, without a file: while
another account of Claude is in use, `briefing::agent_env` leaves the project's token out.

## What a chat does then

`host/src/switch.rs` decides it.

**Claude Code and Grok** go on in the same conversation. Their process starts again with the next prompt.
While a background job of the chat runs it stays, unless its account has nothing left.

**ChatGPT** can't do that: OpenAI seals what the model thought for the account it thought for. The chat
goes on in a new conversation that gets what was said so far, as with another agent (docs/handoff.md). The chat
book keeps whose each conversation is (`owners`), from its first turn on. Codex's server is one for
all chats, so it starts again once no chat of the last account works.

A bot's chat does not go on by itself; its next message uses the account that has something left. With
ChatGPT the host begins the new conversation then (`bot_leaves` in `host/src/bots/hub.rs`), for a message of the
user's, a routine or another bot: the bot's chat is no chat of the list, so no app knows whose it is. A
conversation in a bot's History stays the last account's: OpenAI refuses a message there until that one is in use.

## Frames

    { type: "agentAccounts" }                         asks; the answer has the same type:
    { agents, lists: { claude: [{ id, email, plan, used, until, project }], codex, grok }, auto }
    { type: "accountUse" | "accountRemove", agent, account }
    { type: "accountAuto", on }
    { type: "authLogin", id, agent, account: "new" }  then authUrl, authCode, authDone as for any sign-in
    { type: "chatAccount", sessionId, account }       "Continue with b@x.y" on the card

`until` is when an account has something left again. An action that failed answers `accountError`.

In the chat list, `limit.next` is the account to go on with and `limit.with` says that it does.
`account` on a ChatGPT line is the name of the account in use, when the conversation is another one's:
the app then sends the next message with `handoff`.

`cloudHello` has `accounts: true`. With an older host Settings shows one sign-in, as before.

## Tests

`node Web/test/accounts.mjs` tests the host on stand-ins for the agents, each with sign-ins of its own
(`Web/test/fake-accounts.mjs`). `node Web/test/pwa.mjs accounts` tests the screens, `--width 390` on a phone.
