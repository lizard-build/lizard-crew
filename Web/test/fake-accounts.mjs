// The accounts of the agents' stand-ins (accounts.mjs): who one is signed in as, its sign-in to one
// more, and whose plan has nothing left. Only with FAKE_ACCOUNTS: the other tests sign in nobody.
//   $HOME/spent.json   { "b@x.y": 1800000000 }: nothing left until then, whatever it is asked
//   $HOME/next-login   the address of the next sign-in, for an agent that takes no code
// A sign-in's code is the address: "b@x.y#state".
import { createServer } from "node:http";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ON = !!process.env.FAKE_ACCOUNTS, HOME = process.env.HOME || "/root";
const read = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; } };
const put = (file, v) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(v), { mode: 0o600 }); };
const token = (email) => "h." + Buffer.from(JSON.stringify({ email, "https://api.openai.com/auth": { chatgpt_plan_type: "pro", chatgpt_account_id: "acc-" + email, chatgpt_user_id: "user-" + email } })).toString("base64url") + ".s";
const of = {
  claude: (dir, home = HOME) => ({ creds: join(dir || join(home, ".claude"), ".credentials.json"), config: dir ? join(dir, ".claude.json") : join(home, ".claude.json") }),
  codex: (dir, home = HOME) => join(dir || join(home, ".codex"), "auth.json"),
  grok: (dir, home = HOME) => join(dir || join(home, ".grok"), "auth.json"),
};

// Writes a sign-in as the agent does; `dir` is the folder its CLAUDE_CONFIG_DIR, CODEX_HOME or GROK_HOME names.
export function signIn(agent, email, dir, home) {
  if (agent === "codex") return put(of.codex(dir, home), { auth_mode: "chatgpt", tokens: { id_token: token(email), access_token: "at-" + email, refresh_token: "rt-" + email, account_id: "acc-" + email } });
  if (agent === "grok") return put(of.grok(dir, home), { "https://auth.x.ai::1": { key: "k-" + email, email, user_id: "user-" + email, refresh_token: "rt-" + email } });
  const f = of.claude(dir, home), ids = { accountUuid: "acc-" + email, organizationUuid: "org-" + email };
  put(f.creds, { ...read(f.creds), claudeAiOauth: { accessToken: "at-" + email, refreshToken: "rt-" + email, expiresAt: Date.now() + 8 * 3600_000, scopes: ["user:inference"], subscriptionType: "max", ...ids } });
  put(f.config, { ...read(f.config), oauthAccount: { ...ids, emailAddress: email } });
}

// Who the agent works as: what it read when it started.
export function who(agent) {
  if (!ON) return;
  if (agent === "claude") return process.env.CLAUDE_CODE_OAUTH_TOKEN ? "project" : read(of.claude(process.env.CLAUDE_CONFIG_DIR).config).oauthAccount?.emailAddress && read(of.claude(process.env.CLAUDE_CONFIG_DIR).creds).claudeAiOauth?.refreshToken?.slice(3);
  if (agent === "grok") return Object.values(read(of.grok(process.env.GROK_HOME)))[0]?.email;
  const id = read(of.codex(process.env.CODEX_HOME)).tokens?.id_token;
  return id && JSON.parse(Buffer.from(id.split(".")[1], "base64url")).email;
}

// Until when this account has nothing left (Unix seconds), or nothing.
export function spent(email) {
  const until = ON && email && read(join(HOME, "spent.json"))[email];
  return until > Date.now() / 1000 ? until : undefined;
}

// `claude auth login`: a link, then a code from its page.
export async function claudeLogin() {
  process.stdout.write("Opening browser to sign in…\nIf the browser didn't open, visit: https://claude.ai/oauth/authorize?code=true&client_id=test&state=s\n\nPaste code here if prompted > ");
  for await (const text of process.stdin) {
    const email = String(text).trim().split("#")[0];
    if (!email.includes("@")) { process.stdout.write("Invalid code. Please make sure the full code was copied\n"); continue; }
    signIn("claude", email, process.env.CLAUDE_CONFIG_DIR);
    console.log("Login successful."); process.exit(0);
  }
}
// `codex login`: a link, then the page it ends on, which this server answers.
export async function codexLogin() {
  const server = createServer((req, res) => {
    const u = new URL(req.url, "http://localhost");
    if (u.pathname !== "/auth/callback" || !u.searchParams.get("code")) { res.writeHead(400); return res.end(); }
    signIn("codex", u.searchParams.get("code"), process.env.CODEX_HOME);
    res.writeHead(302, { Location: "/success" }); res.end(() => { console.error("Successfully logged in"); process.exit(0); });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  if (process.env.FAKE_CODEX_LOG) appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify({ login: port }) + "\n");
  console.error(`Starting local login server on http://localhost:${port}.\nIf your browser did not open, navigate to this URL to authenticate:\n\nhttps://auth.openai.com/oauth/authorize?response_type=code&client_id=test&redirect_uri=http%3A%2F%2Flocalhost%3A${port}%2Fauth%2Fcallback&state=s\n`);
}
// `grok login --device-auth` takes nothing: who signs in is in a file.
export function grokLogin() {
  let email; try { email = readFileSync(join(HOME, "next-login"), "utf8").trim(); } catch {}
  if (ON && email) signIn("grok", email, process.env.GROK_HOME);
  return ON && !!email;
}
