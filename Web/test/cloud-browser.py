#!/usr/bin/env python3
# The cloud browser (host/src/cloud_browser.py) against a stand-in for Lizard's API whose browsers
# are local Chromiums. They cannot resolve "localhost" (--host-resolver-rules), as a browser on
# another machine has none of ours: what a page gets from there came through the host.
#
#   python3 Web/test/cloud-browser.py [name of one test]     needs: playwright (pip), chromium
import base64, hashlib, json, os, re, shutil, signal, socket, struct, subprocess, sys, tempfile, threading, time
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from site import getuserbase  # pip may have put Playwright in the home folder, and the server gets another one

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCRIPT = os.path.join(ROOT, "host/src/cloud_browser.py")
CHROME = next((p for p in (os.environ.get("CHROME"), "/usr/bin/chromium", "/usr/bin/google-chrome") if p and os.path.exists(p)), None)
T = tempfile.mkdtemp(prefix="crew-browser-")
ThreadingHTTPServer.daemon_threads = True
procs = []


def port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def until(f, what, secs=20):
    end = time.time() + secs
    while time.time() < end:
        try:
            v = f()
            if v:
                return v
        except (OSError, ValueError):
            pass
        time.sleep(0.05)
    raise AssertionError("never: " + what)


class Quiet(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def send(self, code, body=b"", kind="application/json", **h):
        body = body if isinstance(body, bytes) else body.encode() if isinstance(body, str) else json.dumps(body).encode()
        self.send_response(code)
        for k, v in h.items(): self.send_header(k.replace("_", "-"), v)
        self.send_header("Content-Type", kind); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)


# ---- a site on this machine: a page, a form, a redirect, a WebSocket that wants its protocol ----
PAGE = """<title>Local app</title><h1>Hello from the sandbox</h1><input id=f type=file aria-label=File>
<input aria-label=Name><button onclick="document.querySelector('h1').textContent='Clicked '+document.querySelector('[aria-label=Name]').value">Go</button><p id=ws>waiting</p><p id=api></p>
<script>const w=new WebSocket('ws://localhost:'+location.port+'/hmr','vite-hmr');w.onopen=()=>w.send('ping');w.onmessage=e=>document.querySelector('#ws').textContent='socket '+e.data;
fetch('/api').then(r=>r.text()).then(t=>document.querySelector('#api').textContent=t)</script>"""
class Site(Quiet):
    def do_GET(self):
        if self.path == "/hmr" and self.headers.get("Sec-WebSocket-Protocol") == "vite-hmr":
            key = base64.b64encode(hashlib.sha1((self.headers["Sec-WebSocket-Key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
            self.wfile.write(f"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {key}\r\nSec-WebSocket-Protocol: vite-hmr\r\n\r\n".encode())
            a, b = self.rfile.read(2); mask = self.rfile.read(4); data = bytes(c ^ mask[i % 4] for i, c in enumerate(self.rfile.read(b & 127)))
            out = b"pong to " + data; self.wfile.write(bytes([0x81, len(out)]) + out); self.wfile.flush(); time.sleep(5); self.close_connection = True; return
        if self.path == "/go": return self.send(302, Location="/")
        if self.path == "/login": return self.send(302, Location=f"http://public.test:{self.server.server_port}/consent")
        if self.path == "/consent": return self.send(302, Location=f"http://localhost:{self.server.server_port}/callback?code=7", Set_Cookie="far=1")
        if self.path == "/callback?code=7": return self.send(302, Location="/me", Set_Cookie="session=s1; HttpOnly; Path=/")
        if self.path == "/me": return self.send(200, "<h1>Signed in: " + str(self.headers.get("Cookie")) + "</h1>", "text/html")
        if self.path == "/link": return self.send(200, f"<a href=http://localhost:{self.server.server_port}/ target=_blank>Open it</a>", "text/html")
        if self.path == "/captcha": return self.send(200, "<html data-lizard-captcha=solving><p>A widget</p><script>setTimeout(() => document.documentElement.dataset.lizardCaptcha = 'solved', 3000)</script>", "text/html")
        if self.path == "/api": return self.send(200, "api answered", "text/plain", Access_Control_Allow_Origin="*")
        self.send(200, PAGE, "text/html")


# ---- Lizard's API ----
class Api(Quiet):
    rows, seen, open_, pauses, profiles, n = {}, [], True, True, [], 0
    def handle_any(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0)); body = json.loads(raw) if raw else None
        path, _, q = self.path.partition("?"); cls = type(self); cls.seen.append((self.command, self.path, body))
        if self.headers.get("Authorization") != "Bearer box-key": return self.send(401, {"error": "Unauthorized"})
        if not cls.open_ and "browser" in path: return self.send(404, {"error": "Not found"})
        if path == "/api/browsers/limits": return self.send(200, {"running": len(cls.rows)})
        if path == "/api/browsers/countries": return self.send(200, {"countries": [{"code": "de", "name": "Germany"}], "pricePerGb": 2.99})
        if path == "/api/browser-ips": return self.send(200, {"ips": []})
        if path == "/api/browser-profiles":
            if self.command == "POST": cls.profiles.append({"id": f"bprof_{len(cls.profiles)}", "name": body["name"], "projectId": body.get("projectId")}); return self.send(201, cls.profiles[-1])
            return self.send(200, {"profiles": cls.profiles})
        if path == "/api/browsers" and self.command == "GET":
            return self.send(200, {"browsers": [view(r) for r in cls.rows.values() if r["status"] == "running" and ("crew%3Dshared" not in q or r["metadata"].get("crew") == "shared")]})
        if path == "/api/browsers": return self.send(201, launch(cls, body))
        m = re.match(r"/api/(browsers|sandboxes)/([^/]+)(?:/(\w+))?(?:/(.+))?$", path); row = m and cls.rows.get(m[2])
        if not row: return self.send(404, {"code": "BROWSER_NOT_FOUND", "error": "Browser not found"})
        if self.command == "DELETE": row["status"] = "stopped"; row["proc"].kill(); return self.send(200, view(row))
        if m[3] == "proxy" and self.command == "PATCH": row["country"] = body.get("country") or row["country"]; return self.send(200, view(row))
        if m[3] == "proxy": return self.send(200, {"mode": "lizard" if row["country"] else "direct", "exitIp": "203.0.113.7"})
        if m[3] == "downloads": return self.send(200, b"x" * 3_000_000, "application/octet-stream") if m[4] else self.send(200, {"files": [{"name": "report 1.pdf", "size": 3_000_000}]})
        if m[3] == "pause":
            if not cls.pauses: return self.send(403, {"code": "BROWSER_PAUSE_UNAVAILABLE", "error": "Pausing browsers is not available on this account yet"})
            row["status"] = "paused"; return self.send(200, view(row))
        if m[3] == "resume": reopen(row); row["status"] = "running"; return self.send(200, view(row))
        if m[3] == "timeout": row["expiresAt"] = iso(time.time() + body["timeoutMs"] / 1000); return self.send(200, {"ok": True})
        self.send(200, view(row))
    do_GET = do_POST = do_PATCH = do_DELETE = handle_any
iso = lambda t: time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(t))
view = lambda r: {k: v for k, v in r.items() if k != "proc"}
def reopen(row):
    """What Chrome does after a pause: the same addresses in new tabs."""
    def chrome(method, path):
        c = HTTPConnection(row["cdpUrl"].split("/")[2]); c.request(method, path); return c.getresponse().read()
    for t in [t for t in json.loads(chrome("GET", "/json/list")) if t["type"] == "page"]: chrome("PUT", "/json/new?" + t["url"]); chrome("GET", "/json/close/" + t["id"])
def launch(cls, body):
    cls.n += 1; i = f"br-{cls.n}"; own = tempfile.mkdtemp(prefix="chrome-", dir=T)
    c = subprocess.Popen([CHROME, "--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0", f"--user-data-dir={own}",
        f"--host-resolver-rules=MAP public.test 127.0.0.1, MAP localhost ~NOTFOUND", "--proxy-bypass-list=<-loopback>", "about:blank"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    procs.append(c); there = until(lambda: open(own + "/DevToolsActivePort").read().split(), "chromium"); ws = f"ws://127.0.0.1:{there[0]}{there[1]}"
    r = {"id": i, "status": "running", "size": body["size"], "country": body.get("country"), "profileName": body.get("profile"), "solveCaptchas": body.get("solveCaptchas", True), "metadata": body["metadata"],
         "cdpUrl": ws, "liveUrl": f"https://{i}.example/live", "pricePerHour": 0.0324, "browserCost": 0.001, "proxyCost": 0, "expiresAt": iso(time.time() + body["timeoutMinutes"] * 60), "proc": c}
    cls.rows[i] = r; return view(r)


class Crew:
    """The server as the host starts it, and chats that talk to it."""
    def __init__(self, api, mcp=None, **env):
        self.dir = tempfile.mkdtemp(dir=T); self.port = mcp or port(); os.makedirs(self.dir + "/home/.lizard")
        json.dump({"api": f"http://127.0.0.1:{api}", "projectId": "p1"}, open(self.dir + "/config.json", "w")); json.dump({"credentials": {"accessToken": "box-key"}}, open(self.dir + "/home/.lizard/config.json", "w"))
        self.env = {**os.environ, "HOME": self.dir + "/home", "PYTHONUSERBASE": getuserbase(), "LIZARD_BOT_STATE": self.dir, "LIZARD_CAMOUFOX_TOKEN": "tok", "LIZARD_HOST_PID": str(os.getpid()), "LIZARD_CAMOUFOX_DIR": "/nowhere", **env}
        self.p = subprocess.Popen([sys.executable, SCRIPT, "--port", str(self.port)], env=self.env, stderr=open(self.dir + "/log", "w")); procs.append(self.p)
        until(lambda: self.post({"jsonrpc": "2.0", "id": 1, "method": "ping"})[0] == 200, "the server")
    def post(self, msg, session=None, token="tok"):
        c = HTTPConnection("127.0.0.1", self.port, timeout=120)
        c.request("POST", "/mcp", json.dumps(msg), {"Authorization": "Bearer " + token, **({"Mcp-Session-Id": session} if session else {})}); r = c.getresponse()
        return r.status, r.getheader("Mcp-Session-Id"), json.loads(r.read() or b"null")
    def chat(self):
        s = self.post({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}})[1]
        def call(tool, /, **a):
            r = self.post({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": tool, "arguments": a}}, s)[2]["result"]
            out = "\n".join(c.get("text", "[image]") for c in r["content"]); return ("ERROR " if r.get("isError") else "") + out
        call.session = s; return call
    def names(self): return [t["name"] for t in self.post({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})[2]["result"]["tools"]]


def servers():
    api = type("Api1", (Api,), {"rows": {}, "seen": [], "profiles": [], "n": 0}); a, s = ThreadingHTTPServer(("127.0.0.1", 0), api), ThreadingHTTPServer(("127.0.0.1", 0), Site)
    for x in (a, s): threading.Thread(target=x.serve_forever, daemon=True).start()
    return api, a.server_port, s.server_port
def has(out, *what):
    for w in what: assert w in out, f"no {w!r} in:\n{out[:1500]}"
    return out


def test_localhost():
    api, a, site = servers(); c = Crew(a).chat()
    has(c("navigate", url=f"localhost:{site}/go"), "Hello from the sandbox", f"URL: http://localhost:{site}/")
    has(c("wait", text="socket pong to ping"), "socket pong to ping", "api answered")
    ref = re.search(r'textbox "Name" \[ref=(\w+)\]', c("snapshot"))[1]; c("type", ref=ref, text="Yura"); has(c("click", selector="button"), "Clicked Yura")
    f = T + "/up.txt"; open(f, "w").write("hi"); c("upload", selector="#f", paths=[f]); has(c("evaluate", script="document.querySelector('#f').files[0].name"), "up.txt")
    has(c("navigate", url=f"http://localhost:{site}/login"), "Signed in: session=s1", "/me")
    c("navigate", url=f"http://public.test:{site}/link"); c("click", selector="a"); time.sleep(0.7); has(c("tabs", action="select", index=int(re.search(rf"\[(\d+)\] Local app — http://localhost:{site}/", c("tabs"))[1])), "Hello from the sandbox"); c("tabs", action="close")
    # A public page is in a tab of its own, and has nothing of this machine.
    has(c("navigate", url=f"http://public.test:{site}/"), f"URL: http://public.test:{site}/")
    has(c("evaluate", script=f"fetch('http://localhost:{site}/api').then(r=>r.text()).catch(e=>'refused')"), "refused")
    has(c("navigate", url=f"http://localhost:{a}/"), "Unauthorized"); has(c("navigate", url="http://localhost:8790/"), "ERROR")

def test_all_of_lizard_browsers():
    api, a, site = servers(); crew = Crew(a); c = crew.chat(); names = crew.names()
    assert {"browser", "proxy", "profiles", "places", "downloads", "upload", "navigate"} <= set(names), names
    has(c("browser"), "br-1: running, medium, direct", "https://br-1.example/live", "CDP"); body = next(b for m, p, b in api.seen if (m, p) == ("POST", "/api/browsers"))
    assert body["environment"] == "none" and body["agents"] == [] and body["solveCaptchas"] and body["profile"] == "bprof_0" and body["projectId"] == "p1", body
    has(c("browser", action="launch", country="de", size="small", solveCaptchas=False, profile="Shop"), "br-2: running, small, home IP in de, profile Shop", "off"); has(c("browser", action="list"), "br-2", "this chat's")
    has(c("proxy"), "203.0.113.7"); has(c("proxy", action="country", country="us"), "home IP in us"); has(c("proxy", action="own"), "ERROR", "url is needed")
    has(c("places"), "Germany"); has(c("profiles"), "Crew"); has(c("downloads"), "report 1.pdf"); has(c("downloads", name="report 1.pdf", to=T + "/dl/"), "3000000"); assert os.path.getsize(T + "/dl/report 1.pdf") == 3_000_000
    has(c("screenshot"), "[image]"); has(c("browser", action="use", id="br-1"), "URL:"); has(c("browser", action="stop", id="br-2"), "stopped"); assert api.rows["br-2"]["status"] == "stopped"

def test_chats_side_by_side():
    api, a, site = servers(); crew = Crew(a); x, y = crew.chat(), crew.chat(); u = f"http://public.test:{site}/"
    with ThreadPoolExecutor(2) as e: list(e.map(lambda c: has(c("navigate", url=u), "Hello"), (x, y)))
    assert api.n == 1, f"{api.n} browsers for two chats"
    x("type", selector="[aria-label=Name]", text="one"); y("type", selector="[aria-label=Name]", text="two"); has(x("click", selector="button"), "Clicked one"); has(y("click", selector="button"), "Clicked two")
    t = time.time()
    with ThreadPoolExecutor(2) as e: list(e.map(lambda c: c("wait", seconds=2), (x, y)))
    assert time.time() - t < 3.5, "one chat waits for the other"
    # The browser ends by itself: the next call has a new one. A new host takes over one that runs.
    api.rows["br-1"]["status"] = "stopped"; api.rows["br-1"]["proc"].kill(); time.sleep(0.5); has(x("navigate", url=u), "Hello"); assert api.n == 2
    crew.p.kill(); has(Crew(a).chat()("browser"), "br-2"); assert api.n == 2

def test_a_chat_keeps_its_tab():
    api, a, site = servers(); crew = Crew(a); x, y = crew.chat(), crew.chat(); u = f"http://public.test:{site}/"; tabs = lambda c: re.findall(r"^[* ] \[\d+\].*$", c("tabs"), re.M)
    x("navigate", url=u); y("navigate", url=u + "me"); x("evaluate", script="window.kept = 'kept'"); n = len(tabs(x))
    # A pause that is refused changes nothing.
    api.pauses = False; has(x("browser", action="pause"), "ERROR", "not available on this account"); has(x("evaluate", script="window.kept"), "kept")
    # After a pause each chat has its own page again, and no tab more.
    api.pauses = True; has(x("browser", action="pause"), "paused"); has(y("snapshot"), "ERROR", "is paused"); has(y("browser", action="resume", id="br-1"), "running")
    has(y("snapshot"), f"URL: {u}me", "Signed in"); has(x("snapshot"), f"URL: {u}\n", "Hello"); assert len(tabs(x)) == n and api.n == 1, tabs(x)
    # The agent hears that a CAPTCHA is being solved, and can wait for it.
    has(x("navigate", url=u + "captcha"), "CAPTCHA: Lizard is solving it"); has(x("wait", captcha=True), "CAPTCHA: solved"); assert "CAPTCHA" not in x("navigate", url=u)

def test_idle_and_lifetime():
    api, a, site = servers(); crew = Crew(a, LIZARD_BROWSER_TEND_S="0.3"); json.dump({"idleMinutes": 0.04, "size": "small", "country": "de"}, open(crew.dir + "/browser.json", "w")); c = crew.chat()
    has(c("browser"), "small, home IP in de"); until(lambda: api.rows["br-1"]["status"] == "stopped", "the idle browser stopped"); has(c("navigate", url=f"http://public.test:{site}/"), "Hello"); assert api.n == 2
    c("browser", action="keep", minutes=30); api.rows["br-2"]["expiresAt"] = iso(time.time() + 60); c("browser"); until(lambda: any("timeout" in p for _, p, _ in api.seen), "a longer life")

def test_not_open():
    api, a, site = servers(); api.open_ = False; crew = Crew(a); assert "browser" not in crew.names() and "navigate" in crew.names(); has(crew.chat()("navigate", url="https://example.com"), "ERROR", "not open for this account")
    # No key on the computer: said so, and one that comes counts at once.
    api.open_ = True; crew = Crew(a, LIZARD_API_KEY=""); f = crew.dir + "/home/.lizard/config.json"; os.rename(f, f + ".away")
    assert "browser" not in crew.names(); has(crew.chat()("navigate", url="https://example.com"), "ERROR", "Settings → Computer → Browser")
    os.rename(f + ".away", f); assert "browser" in crew.names()

def test_ends_with_its_host():
    api, a, _ = servers(); p = port()
    # A host that is gone before its server looks for it: the one of 2026-12-30 ran for three days.
    old = 'import subprocess,sys,os;e={**os.environ,"LIZARD_HOST_PID":str(os.getpid())};print(subprocess.Popen(sys.argv[1:],env=e,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).pid,flush=True);os._exit(0)'
    env = {**os.environ, "LIZARD_CAMOUFOX_TOKEN": "old", "LIZARD_BOT_STATE": T}; pid = int(subprocess.run([sys.executable, "-c", old, sys.executable, SCRIPT, "--port", str(p)], env=env, capture_output=True, text=True).stdout)
    until(lambda: not os.path.exists(f"/proc/{pid}"), "the end of a server without a host", 8)
    # One of an older version, which never ends: the next server takes its port.
    stuck = T + "/old/cloud_browser.py"; os.makedirs(T + "/old"); open(stuck, "w").write("import sys,time\nfrom http.server import *\ns=HTTPServer(('127.0.0.1',int(sys.argv[2])),BaseHTTPRequestHandler)\ns.serve_forever()")
    pid = int(subprocess.run([sys.executable, "-c", old, sys.executable, stuck, "--port", str(p)], env=env, capture_output=True, text=True).stdout); until(lambda: socket.create_connection(("127.0.0.1", p), 1), "the stuck one")
    c = Crew(a, mcp=p); assert not os.path.exists(f"/proc/{pid}") or open(f"/proc/{pid}/stat").read().split(")")[1].split()[0] == "Z"
    # A refusal leaves the connection fit for the next request.
    h = HTTPConnection("127.0.0.1", p, timeout=5); codes = []
    for tok in ("wrong", "tok"): h.request("POST", "/mcp", '{"jsonrpc":"2.0","id":1,"method":"ping"}', {"Authorization": "Bearer " + tok}); r = h.getresponse(); r.read(); codes.append(r.status)
    assert codes == [401, 200], codes


if __name__ == "__main__":
    failed = []; tests = [(n, f) for n, f in list(globals().items()) if n.startswith("test_") and (len(sys.argv) < 2 or sys.argv[1] in n)]
    def one(t):
        t0 = time.time()
        try: t[1](); print(f"ok    {t[0][5:]} ({time.time() - t0:.1f} s)", flush=True)
        except BaseException as e: failed.append(t[0]); import traceback; print(f"FAIL  {t[0][5:]}: {''.join(traceback.format_exception(e))[-1800:]}", flush=True)
    try:
        with ThreadPoolExecutor(3) as e: list(e.map(one, tests))
    finally:
        for p in procs:
            try: p.kill()
            except OSError: pass
        for log in ([os.path.join(d, "log") for d, _, fs in os.walk(T) if "log" in fs] if failed else []): print("----", log, "\n" + open(log).read()[-1200:])
        shutil.rmtree(T, ignore_errors=True)
    sys.exit(bool(failed))
