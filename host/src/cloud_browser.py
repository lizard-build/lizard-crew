#!/usr/bin/env python3
# The cloud browser of every chat, as the MCP server "cloud_browser" (Streamable HTTP, JSON answers)
# on 127.0.0.1. lizard-bot-host writes this file to its state folder and runs it (cloud_browser.rs).
#
# Two kinds of browser behind the same page tools:
#
#   Lizard Browsers  where the account has them: Chrome on a machine of its own, driven over CDP, with
#                    all that Lizard Browsers can do (home IPs by country, static IPs, own proxies,
#                    CAPTCHA solving, saved profiles, sizes, live view, downloads). A machine of its
#                    own, because a proxy there carries the whole machine: in this sandbox git, npm
#                    and the agents would go through it too, and be charged per GB.
#                    The chats share one browser with the profile "Crew", each chat in tabs of its
#                    own; `browser` launches more. One nobody uses for a while is stopped (its
#                    profile is saved first), so it costs nothing while nobody browses.
#   Camoufox         else, where the sandbox has it: an anti-detect Firefox on the sandbox's desktop.
#
# A Lizard Browser reaches this sandbox's localhost all the same: Chrome stops the requests for it and
# they are answered from here (serve_local), for pages of this sandbox only.
#
#   python3 cloud_browser.py --port 8793      (LIZARD_CAMOUFOX_TOKEN, LIZARD_HOST_PID)
import asyncio
import base64
import json
import os
import re
import signal
import struct
import subprocess
import sys
import threading
import time
import uuid
import weakref
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import Request, urlopen

STATE = os.environ.get("LIZARD_BOT_STATE") or os.path.dirname(os.path.abspath(__file__))
HOME = os.path.expanduser("~")
CAMOUFOX = os.environ.get("LIZARD_CAMOUFOX_DIR", "/usr/local/share/camoufox")
PROFILE = os.environ.get("LIZARD_CAMOUFOX_PROFILE", "/root/camoufox-profile")
FP_FILE = os.path.join(PROFILE, "lizard-fingerprint.json")
TOKEN = os.environ.get("LIZARD_CAMOUFOX_TOKEN", "")
HOST_PID = int(os.environ.get("LIZARD_HOST_PID") or 0)
PORT = int(sys.argv[sys.argv.index("--port") + 1]) if "--port" in sys.argv else 8793
SNAPSHOT_MAX = 40000
SHARED_PROFILE = "Crew"
LIFETIME_MIN = 60
CALL_MAX = 180
os.environ.setdefault("DISPLAY", ":1")


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, file=sys.stderr, flush=True)


def read_json(path):
    try:
        with open(path) as f:
            v = json.load(f)
        return v if isinstance(v, dict) else {}
    except (OSError, ValueError):
        return {}


def text(s):
    return [{"type": "text", "text": s}]


def first_line(e):
    return str(e).split("\nCall log:")[0][:2000] or type(e).__name__


# ---- Lizard's API --------------------------------------------------------------------------------

class Refused(Exception):
    def __init__(self, status, code, error):
        super().__init__(error)
        self.status, self.code = status, code


def host_config():
    return read_json(os.path.join(STATE, "config.json"))


def api_key():
    """The sandbox's own Lizard key, else the one in the environment. Read on each call: signing in counts at once."""
    c = read_json(os.path.join(HOME, ".lizard", "config.json")).get("credentials")
    return (c.get("accessToken") if isinstance(c, dict) else None) or os.environ.get("LIZARD_API_KEY") or ""


def closed(then=""):
    """Why a chat cannot have a Lizard Browser, and what the user can do about it."""
    why = ("Lizard Browsers are not open for this account yet" if api_key() else
           "this computer has no Lizard key yet: the user turns Lizard Browsers on in Settings → Computer → Browser")
    return Refused(404, "", f"{why}; {then}" if then else why)


def request(method, path, body=None, timeout=60, save_to=None):
    base = host_config().get("api") or ""
    if not re.match(r"https://|http://127\.0\.0\.1:", base):
        base = "https://lizard.build"
    key = api_key()
    if not key:
        raise Refused(401, "NO_KEY", "this computer has no Lizard key: sign in with `lizard login`")
    headers = {"Authorization": f"Bearer {key}", "User-Agent": "lizard-crew-host"}
    data = None
    if body is not None:
        data, headers["Content-Type"] = json.dumps(body).encode(), "application/json"
    try:
        with urlopen(Request(base.rstrip("/") + path, data=data, headers=headers, method=method), timeout=timeout) as r:
            if save_to is None:
                raw = r.read()
                return json.loads(raw) if raw.strip() else {}
            size = 0
            part = save_to + ".part"
            with open(part, "wb") as f:
                while chunk := r.read(1 << 20):
                    f.write(chunk)
                    size += len(chunk)
            os.replace(part, save_to)
            return size
    except HTTPError as e:
        try:
            v = json.loads(e.read() or b"{}")
        except ValueError:
            v = {}
        raise Refused(e.code, v.get("code") or "", v.get("error") or f"Lizard answered {e.code}") from None
    except (URLError, TimeoutError, OSError) as e:
        raise Refused(0, "NO_ANSWER", f"Lizard did not answer: {getattr(e, 'reason', e)}") from None


async def api(method, path, body=None, **kw):
    return await asyncio.to_thread(request, method, path, body, **kw)


def project():
    return host_config().get("projectId") or None


def ms(iso):
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000 if iso else None


# ---- a WebSocket client, for the pages of this sandbox (a dev server's live reload) ----------------

class Ws:
    """As much of RFC 6455 as a dev server needs: text and binary messages, ping, close."""

    def __init__(self, reader, writer):
        self.r, self.w = reader, writer

    @classmethod
    async def connect(cls, host, port, path, origin, protocols):
        r, w = await asyncio.wait_for(asyncio.open_connection(host, port), 10)
        key = base64.b64encode(os.urandom(16)).decode()
        head = [f"GET {path} HTTP/1.1", f"Host: localhost:{port}", "Upgrade: websocket", "Connection: Upgrade",
                f"Sec-WebSocket-Key: {key}", "Sec-WebSocket-Version: 13", f"Origin: {origin}"]
        if protocols:
            head.append("Sec-WebSocket-Protocol: " + ", ".join(protocols))
        w.write(("\r\n".join(head) + "\r\n\r\n").encode())
        answer = await asyncio.wait_for(r.readuntil(b"\r\n\r\n"), 10)
        if b" 101" not in answer.split(b"\r\n", 1)[0]:
            w.close()
            raise ConnectionError(answer.split(b"\r\n", 1)[0].decode(errors="replace"))
        return cls(r, w)

    def _frame(self, op, data):
        n, mask = len(data), os.urandom(4)
        head = bytes([0x80 | op]) + (bytes([0x80 | n]) if n < 126 else bytes([0xFE]) + struct.pack(">H", n) if n < 65536 else bytes([0xFF]) + struct.pack(">Q", n))
        self.w.write(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def send(self, message):
        self._frame(1 if isinstance(message, str) else 2, message.encode() if isinstance(message, str) else bytes(message))

    async def messages(self):
        kind, parts = 1, []
        while True:
            a, b = await self.r.readexactly(2)
            n = b & 0x7F
            if n > 125:
                n = struct.unpack(">H" if n == 126 else ">Q", await self.r.readexactly(2 if n == 126 else 8))[0]
            data, op = await self.r.readexactly(n), a & 0x0F
            if op == 8:
                return
            if op == 9:
                self._frame(10, data)
            elif op in (0, 1, 2):
                kind = op or kind
                parts.append(data)
                if a & 0x80:
                    whole, parts = b"".join(parts), []
                    yield whole.decode(errors="replace") if kind == 1 else whole

    def close(self):
        try:
            self._frame(8, b"")
            self.w.close()
        except Exception:  # noqa: BLE001
            pass


# ---- this sandbox's localhost, in a Lizard Browser ---------------------------------------------------

LOCAL = re.compile(r"^(?:https?|wss?)://(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[/?#]|$)", re.I)
# Lizard Crew's own ports: no page may reach them.
OURS = {8790, 8793, 8794, PORT - 3, PORT}


def local_address(url):
    u = urlsplit(url)
    return u, u.port or (443 if u.scheme in ("https", "wss") else 80)


# Chrome stops only requests to these addresses and lets every other go on by itself.
LOCAL_PATTERNS = [{"urlPattern": f"{scheme}://{host}*"} for scheme in ("http", "https") for host in ("localhost", "127.", "0.0.0.0", "[::1]")]
# ctx.request hands the body out unpacked and whole.
NOT_PASSED = {"content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive"}


async def serve_local(cdp, ctx, frames, event):
    """Answers one stopped request from this sandbox. What a page asks for is answered to pages of
    this sandbox only: a public page gets a closed port, and may still lead here by a link or a
    redirect (a sign-in that comes back to http://localhost)."""
    req, rid = event["request"], event["requestId"]
    url = req["url"]
    try:
        if not LOCAL.match(url):
            return await cdp.send("Fetch.continueRequest", {"requestId": rid})
        _, port = local_address(url)
        by = frames.get(event.get("frameId"), "")
        by = frames.get("main", "") if by.startswith("about:") or not by else by
        if port in OURS or (event.get("resourceType") != "Document" and not LOCAL.match(by)):
            return await cdp.send("Fetch.failRequest", {"requestId": rid, "errorReason": "ConnectionRefused"})
        body = b"".join(base64.b64decode(e.get("bytes", "")) for e in req.get("postDataEntries") or [])
        there = await ctx.request.fetch(url.replace("//0.0.0.0", "//127.0.0.1", 1), method=req["method"], headers=req["headers"], data=body or None,
                                        max_redirects=0, timeout=120000, ignore_https_errors=True)
        try:
            await cdp.send("Fetch.fulfillRequest", {"requestId": rid, "responseCode": there.status, "body": base64.b64encode(await there.body()).decode(),
                                                    "responseHeaders": [h for h in there.headers_array if h["name"].lower() not in NOT_PASSED]})
        finally:
            await there.dispose()
    except Exception as e:  # noqa: BLE001
        log("local", url[:200], first_line(e)[:200])
        try:
            await cdp.send("Fetch.failRequest", {"requestId": rid, "errorReason": "ConnectionRefused"})
        except Exception:  # noqa: BLE001
            pass  # the tab is gone


async def serve_local_ws(ws, sockets):
    u, port = local_address(ws.url)
    if port in OURS:
        return await ws.close(code=1008)
    try:
        there = await Ws.connect("127.0.0.1", port, (u.path or "/") + (f"?{u.query}" if u.query else ""), f"http://localhost:{port}", ws.protocols)
    except Exception as e:  # noqa: BLE001
        log("local ws", ws.url[:200], first_line(e)[:200])
        return await ws.close(code=1011)
    sockets.append(there)
    ws.on_message(there.send)
    ws.on_close(lambda *_: there.close())

    async def back():
        try:
            async for m in there.messages():
                ws.send(m)
        except Exception:  # noqa: BLE001
            pass
        try:
            await ws.close()
        except Exception:  # noqa: BLE001
            pass
    spawn(back())


keep = set()  # asyncio holds its tasks weakly


def spawn(coro):
    task = asyncio.ensure_future(coro)
    keep.add(task)
    task.add_done_callback(keep.discard)


# ---- the browsers ------------------------------------------------------------------------------------

targets = weakref.WeakKeyDictionary()  # page -> Chrome's own id of the tab, the same in every connection


class Remote:
    """A Lizard Browser. `row` is what Lizard last said about it."""
    kind = "lizard"

    def __init__(self, row, shared=False):
        self.row, self.id, self.shared = row, row["id"], shared
        self.pw = self.ctx = None
        self.used = time.monotonic()
        self.idle_min = settings()["idleMinutes"]
        self.local = set()  # tabs made for localhost: these have its WebSockets too
        self.watched = {}  # page -> the task that set it up
        self.lock = asyncio.Lock()

    async def context(self):
        async with self.lock:
            if self.pw is not None and self.pw.is_connected():
                return self.ctx
            self.row = await api("GET", f"/api/browsers/{quote(self.id)}")
            if self.row.get("status") == "paused":
                raise Refused(409, "PAUSED", f"browser {self.id} is paused: browser {{action: \"resume\", id: \"{self.id}\"}}")
            if self.row.get("status") != "running" or not self.row.get("cdpUrl"):
                raise Refused(410, "GONE", f"browser {self.id} is {self.row.get('status')}")
            self.pw = await (await playwright()).chromium.connect_over_cdp(self.row["cdpUrl"], timeout=60000)
            self.ctx = self.pw.contexts[0]
            self.ctx.set_default_timeout(15000)
            self.local.clear()
            self.watched.clear()
            self.ctx.on("page", lambda p: spawn(self.watch(p, True)))
            await asyncio.gather(*(self.watch(p) for p in self.ctx.pages))
            return self.ctx

    async def watch(self, page, opened=False):
        """Requests of this tab for localhost are answered from this sandbox."""
        if page not in self.watched:
            self.watched[page] = asyncio.ensure_future(self._watch(page, opened))
            page.on("close", lambda *_: self.watched.pop(page, None))
        await asyncio.shield(self.watched[page])

    async def _watch(self, page, opened):
        try:
            cdp, frames, ctx = await page.context.new_cdp_session(page), {}, page.context
            targets[page] = (await cdp.send("Target.getTargetInfo"))["targetInfo"]["targetId"]

            def seen(f):
                frames[f["id"]] = f.get("url", "")
                if not f.get("parentId"):
                    frames["main"] = f.get("url", "")
            cdp.on("Page.frameNavigated", lambda e: seen(e["frame"]))
            cdp.on("Fetch.requestPaused", lambda e: spawn(serve_local(cdp, ctx, frames, e)))
            await cdp.send("Page.enable")
            seen((await cdp.send("Page.getFrameTree"))["frameTree"]["frame"])
            await cdp.send("Fetch.enable", {"patterns": LOCAL_PATTERNS})
            # A link that opened a tab on localhost was quicker than the lines above.
            if opened and LOCAL.match(page.url):
                await page.reload(wait_until="commit")
        except Exception as e:  # noqa: BLE001
            self.watched.pop(page, None)
            log("watching a tab:", first_line(e)[:200])

    async def leave(self):
        if self.pw is not None:
            try:
                await self.pw.close()  # the connection; the browser goes on
            except Exception:  # noqa: BLE001
                pass
        self.pw = self.ctx = None

    async def new_page(self, local=False):
        ctx = await self.context()
        page = await ctx.new_page()
        await self.watch(page)
        if local:
            await self.make_local(page)
        return page

    def find(self, old, taken):
        """A chat's tab after a new connection, where every page is a new object. Chrome's id names it, or
        its address: after a pause Chrome opens its tabs again under other ids."""
        pages = [p for p in self.ctx.pages if p not in taken]
        return next((p for p in pages if targets.get(p) == targets.get(old, "")), None) or next((p for p in pages if p.url == old.url), None)

    async def make_local(self, page):
        # Replaces the page's WebSocket, which a site could notice: only where it is needed.
        self.local.add(page)
        page.on("close", lambda *_: self.local.discard(page))
        sockets = []

        def left(frame=None):
            # Playwright does not say that a page took its sockets along when it was left.
            if frame is None or frame == page.main_frame:
                while sockets:
                    sockets.pop().close()
        page.on("framenavigated", left)
        page.on("close", lambda *_: left())
        await page.route_web_socket(LOCAL, lambda ws: serve_local_ws(ws, sockets))


class Camoufox:
    kind, id, shared = "camoufox", "camoufox", True
    local = frozenset()

    def __init__(self):
        self.ctx = None
        self.used = time.monotonic()
        self.lock = asyncio.Lock()

    async def context(self):
        async with self.lock:
            if self.ctx is not None:
                try:
                    _ = self.ctx.pages
                    if self.ctx.browser is None or self.ctx.browser.is_connected():
                        return self.ctx
                except Exception:  # noqa: BLE001
                    pass
                self.ctx = None
            opts = await asyncio.to_thread(self.prepare)
            self.ctx = await (await playwright()).firefox.launch_persistent_context(PROFILE, **opts)
            self.ctx.on("close", lambda *_: setattr(self, "ctx", None))
            self.ctx.set_default_timeout(15000)
            log("Camoufox started")
            return self.ctx

    @staticmethod
    def sh(*cmd, timeout=60):
        try:
            return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        except Exception as e:  # noqa: BLE001
            log("command", cmd[0], e)
            return None

    def prepare(self):
        """The template's window service holds the profile: stopped and kept stopped while this runs.
        geoip: time zone, language and place follow the IP the sandbox goes out from."""
        self.sh("systemctl", "mask", "--runtime", "lizard-camoufox.service")
        self.sh("systemctl", "stop", "lizard-camoufox.service")
        if not os.path.exists("/tmp/.X11-unix/X1"):
            self.sh("lizard-desktop", "start", timeout=120)
            self.sh("systemctl", "stop", "lizard-camoufox.service")
        for _ in range(60):
            if os.path.exists("/tmp/.X11-unix/X1"):
                break
            time.sleep(1)
        from camoufox.utils import launch_options
        try:
            from camoufox import geolocation
            # Camoufox fetches its GeoIP data again when it is a week old: use what is on disk.
            if hasattr(geolocation, "needs_update"):
                geolocation.needs_update = lambda config=None: not geolocation.get_mmdb_path("ipv4", config or geolocation.load_geoip_config()).exists()
        except Exception:  # noqa: BLE001
            pass
        # No browser.startup.page = 3 (the last tabs again): on a new profile the start never ends.
        return launch_options(headless=False, geoip=True, fingerprint=self.fingerprint(), window=(1600, 900), i_know_what_im_doing=True)

    @staticmethod
    def fingerprint():
        try:
            with open(FP_FILE) as f:
                return json.load(f)
        except (OSError, ValueError):
            pass
        from camoufox.fingerprints import Screen, generate_fingerprint
        fp = generate_fingerprint(screen=Screen(min_width=1920, max_width=1920, min_height=1080, max_height=1080), os="windows")
        os.makedirs(PROFILE, mode=0o700, exist_ok=True)
        tmp = FP_FILE + ".tmp"
        with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
            json.dump(fp, f)
        os.replace(tmp, FP_FILE)
        return fp

    async def new_page(self, local=False):
        return await (await self.context()).new_page()


_pw = None
_pw_lock = asyncio.Lock()


async def playwright():
    global _pw
    async with _pw_lock:
        if _pw is None:
            from playwright.async_api import async_playwright
            _pw = await async_playwright().start()
        return _pw


DEFAULTS = {"size": "medium", "country": None, "city": None, "staticIp": None, "solveCaptchas": True, "idleMinutes": 10}


def settings():
    """Settings → Computer → Browser (the host keeps them in browser.json)."""
    saved = read_json(os.path.join(STATE, "browser.json"))
    return {**DEFAULTS, **{k: v for k, v in saved.items() if k in DEFAULTS and v is not None}}


class Fleet:
    """The browsers this host drives."""

    def __init__(self):
        self.all = {}  # id -> Remote
        self.camoufox = Camoufox()
        self.launching = asyncio.Lock()
        self.access = (None, 0.0)

    async def allowed(self):
        """May this account use Lizard Browsers? Asked every 10 minutes, a failed question after one."""
        if not api_key():
            return False  # not kept: a key that comes counts at once
        ok, until = self.access
        if time.monotonic() < until:
            return ok
        try:
            await api("GET", "/api/browsers/limits" + (f"?projectId={quote(project())}" if project() else ""), timeout=20)
            ok, wait = True, 600
        except Refused as e:
            # 404: not open for this account. Anything else says nothing about it.
            ok, wait = (False if e.status in (401, 403, 404) else ok), 60
        self.access = (ok, time.monotonic() + wait)
        return ok

    async def shared(self):
        """The browser the chats share: the one that runs, else a new one."""
        if not await self.allowed():
            if os.path.isdir(CAMOUFOX):
                return self.camoufox
            raise closed("this computer has no browser of its own")
        async with self.launching:
            for b in self.all.values():
                if b.shared:
                    return b
            # One a host before this one left running.
            q = urlencode([("metadata", "crew=shared"), ("status", "running")] + ([("projectId", project())] if project() else []))
            for row in (await api("GET", f"/api/browsers?{q}")).get("browsers", []):
                if row.get("status") == "running" and row.get("cdpUrl"):
                    return self.add(row, True)
            s = settings()
            where = {"staticIp": s["staticIp"]} if s["staticIp"] else {"country": s["country"], "city": s["city"]} if s["country"] else {}
            return await self.launch({"size": s["size"], "solveCaptchas": s["solveCaptchas"], "profile": await self.shared_profile(), **{k: v for k, v in where.items() if v}}, True)

    async def shared_profile(self):
        q = f"?projectId={quote(project())}" if project() else ""
        for p in (await api("GET", "/api/browser-profiles" + q)).get("profiles", []):
            if p.get("name") == SHARED_PROFILE and (not project() or p.get("projectId") == project()):
                return p["id"]
        return (await api("POST", "/api/browser-profiles", {"name": SHARED_PROFILE, **({"projectId": project()} if project() else {})}))["id"]

    def add(self, row, shared):
        b = self.all[row["id"]] = Remote(row, shared)
        return b

    async def launch(self, options, shared=False):
        # Nothing of the account's Environment goes in unless asked for: whoever has the live link could read it.
        body = {"timeoutMinutes": LIFETIME_MIN, "environment": "none", "agents": [], **options}
        if project():
            body.setdefault("projectId", project())
        body["metadata"] = {**(body.get("metadata") or {}), "crew": "shared" if shared else "chat"}
        t = time.monotonic()
        row = await api("POST", "/api/browsers", body, timeout=170)
        log(f"browser {row.get('id')} launched in {time.monotonic() - t:.1f} s")
        return self.add(row, shared)

    async def stop(self, b):
        self.all.pop(b.id, None)
        await b.leave()
        await api("DELETE", f"/api/browsers/{quote(b.id)}", timeout=120)

    async def tend(self):
        """Every half minute: stops what nobody uses, keeps alive what someone does."""
        while True:
            await asyncio.sleep(float(os.environ.get("LIZARD_BROWSER_TEND_S") or 30))
            for b in list(self.all.values()):
                idle = time.monotonic() - b.used
                try:
                    if b.idle_min and idle > b.idle_min * 60:
                        log(f"browser {b.id} idle for {idle / 60:.0f} min: stopping it")
                        await self.stop(b)
                        continue
                    ends = ms(b.row.get("expiresAt"))
                    if ends and ends - time.time() * 1000 < 15 * 60_000 and (not b.idle_min or idle < 300):
                        await api("POST", f"/api/sandboxes/{quote(b.id)}/timeout", {"timeoutMs": LIFETIME_MIN * 60_000})
                        b.row = await api("GET", f"/api/browsers/{quote(b.id)}")
                except Refused as e:
                    log(f"browser {b.id}:", e)
                    if e.status == 404:
                        self.all.pop(b.id, None)
                except Exception as e:  # noqa: BLE001
                    log(f"browser {b.id}:", first_line(e))


fleet = None  # made on the loop's own thread


# ---- what a chat does in them ---------------------------------------------------------------------------

def safe_title(pages):
    async def one(p):
        try:
            return await asyncio.wait_for(p.title(), 2)
        except Exception:  # noqa: BLE001
            return ""
    return asyncio.gather(*(one(p) for p in pages))


def money(row):
    parts = [f"${row.get('pricePerHour', 0):.4f}/h", f"${(row.get('browserCost') or 0) + (row.get('proxyCost') or 0):.4f} so far"]
    if row.get("proxyBytes"):
        parts.append(f"{row['proxyBytes'] / 1e6:.1f} MB through the Lizard proxy")
    return ", ".join(parts)


def where(row):
    ip = row.get("staticIp")
    if ip:
        return f"static IP {ip.get('ip')} ({ip.get('country')})"
    if row.get("country"):
        return "home IP in " + row["country"] + (f", {row['city']}" if row.get("city") else "")
    return f"own proxy {row['proxy']}" if row.get("proxy") else "direct"


def about(row, links=False):
    out = f"{row['id']}: {row.get('status')}, {row.get('size')}, {where(row)}, profile {row.get('profileName') or 'none'}, CAPTCHA solving {'on' if row.get('solveCaptchas') else 'off'}, {money(row)}"
    if row.get("expiresAt"):
        out += f", ends {row['expiresAt']} unless used"
    if row.get("error"):
        out += f", error: {row['error']}"
    if links:
        for name, key in (("Live view (the user can watch and take over there)", "liveUrl"), ("Whole desktop", "desktopUrl"), ("CDP for Playwright or Puppeteer", "cdpUrl")):
            if row.get(key):
                out += f"\n{name}: {row[key]}"
    return out


# What Lizard's solver in the browser says about a page, on its <html>.
CAPTCHA = {
    "solving": "CAPTCHA: Lizard is solving it, for up to 3 minutes. Stay on this page: wait {captcha: true}\n",
    "solved": "CAPTCHA: solved, go on\n",
    "failed": "CAPTCHA: not solved. Another IP may help (proxy rotate), or the user solves it in the live view (browser info)\n",
}


async def captcha(page):
    try:
        return await asyncio.wait_for(page.evaluate("document.documentElement.dataset.lizardCaptcha || ''"), 3)
    except Exception:  # noqa: BLE001
        return ""


class Chat:
    """One MCP session: its browser and its tabs."""

    def __init__(self):
        self.b = None
        self.page = None
        self.lock = asyncio.Lock()

    async def browser(self):
        if self.b is None or (self.b.kind == "lizard" and self.b.id not in fleet.all):
            self.b, self.page = await fleet.shared(), None
        self.b.used = time.monotonic()
        try:
            await self.b.context()
        except Refused as e:
            # It ended by itself: the next call gets a new one, the chat's own is not replaced silently.
            if e.status in (404, 410):
                gone, self.b, self.page = self.b, None, None
                fleet.all.pop(gone.id, None)
                if gone.shared:
                    return await self.browser()
            raise
        return self.b

    async def tab(self, url=None):
        """The current tab, or the one `url` belongs in: this sandbox's pages have tabs of their own."""
        b = await self.browser()
        if self.page is not None and self.page.context is not b.ctx:
            self.page = b.find(self.page, {c.page for c in chats.values() if c is not self}) if b.kind == "lizard" else None
            if self.page is not None and LOCAL.match(self.page.url):
                await b.make_local(self.page)
        if self.page is not None and self.page.is_closed():
            self.page = None
        local = bool(url and b.kind == "lizard" and LOCAL.match(url))
        if self.page is None or (url and (self.page in b.local) != local):
            old, self.page = self.page, await b.new_page(local)
            if old is not None and not old.is_closed():
                await old.close()
        return self.page

    async def target(self, a):
        p = await self.tab()
        if a.get("ref"):
            return p.locator(f"aria-ref={a['ref']}")
        if a.get("selector"):
            return p.locator(a["selector"]).first
        raise ValueError("give ref (from the last snapshot) or selector")

    async def state(self, snapshot=True):
        p = await self.tab()
        try:
            await p.wait_for_load_state("domcontentloaded", timeout=5000)
        except Exception:  # noqa: BLE001
            pass
        pages = p.context.pages
        titles = await safe_title(pages)
        solver = CAPTCHA.get(await captcha(p), "") if self.b.kind == "lizard" else ""
        out = f"URL: {p.url}\nTitle: {titles[pages.index(p)] if p in pages else ''}\n{solver}Tabs:\n" + "\n".join(
            f"{'*' if t == p else ' '} [{i}] {titles[i]} — {t.url}" for i, t in enumerate(pages))
        if snapshot:
            try:
                snap = await p.locator("body").aria_snapshot(mode="ai")
            except Exception as e:  # noqa: BLE001
                snap = f"(no snapshot: {first_line(e)})"
            if len(snap) > SNAPSHOT_MAX:
                snap = snap[:SNAPSHOT_MAX] + f"\n… cut at {SNAPSHOT_MAX} characters"
            out += "\n\nSnapshot (use ref=eN with the other tools):\n" + snap
        return text(out)

    # ---- the page's tools. Each returns MCP content. ----
    async def navigate(self, a):
        url = a["url"] if re.match(r"[a-z][a-z0-9+.-]*:", a["url"], re.I) and not re.match(r"localhost:", a["url"], re.I) else ("http://" if re.match(r"(localhost|127\.|0\.0\.0\.0)", a["url"], re.I) else "https://") + a["url"]
        await (await self.tab(url)).goto(url, wait_until="domcontentloaded", timeout=45000)
        return await self.state()

    async def snapshot(self, a):
        return await self.state()

    async def click(self, a):
        t, button = await self.target(a), a.get("button", "left")
        await (t.dblclick(button=button) if a.get("double") else t.click(button=button))
        await asyncio.sleep(0.5)
        return await self.state()

    async def type(self, a):
        t = await self.target(a)
        if a.get("slowly"):
            await t.click()
            await t.press_sequentially(a["text"], delay=60)
        else:
            await t.fill(a["text"])
        if a.get("submit"):
            await t.press("Enter")
            await asyncio.sleep(0.8)
        return await self.state()

    async def press(self, a):
        await (await self.tab()).keyboard.press(a["key"])
        await asyncio.sleep(0.4)
        return await self.state()

    async def hover(self, a):
        await (await self.target(a)).hover()
        return await self.state()

    async def select(self, a):
        await (await self.target(a)).select_option(a["values"])
        return await self.state()

    async def scroll(self, a):
        await (await self.tab()).mouse.wheel(0, int(a.get("dy", 800)))
        await asyncio.sleep(0.4)
        return await self.state()

    async def back(self, a):
        await (await self.tab()).go_back(wait_until="domcontentloaded")
        return await self.state()

    async def forward(self, a):
        await (await self.tab()).go_forward(wait_until="domcontentloaded")
        return await self.state()

    async def wait(self, a):
        if a.get("text"):
            await (await self.tab()).get_by_text(a["text"]).first.wait_for(timeout=int(min(float(a.get("seconds", 15)), 120) * 1000))
        elif a.get("captcha"):
            # The solver starts a few seconds after the page, and the page may load again in between.
            start = time.monotonic()
            while (t := time.monotonic() - start) < 150 and (s := await captcha(await self.tab())) not in ("solved", "failed") and (s or t < 10):
                await asyncio.sleep(1)
        else:
            await asyncio.sleep(min(float(a.get("seconds", 2)), 30))
        return await self.state()

    async def screenshot(self, a):
        png = await (await self.tab()).screenshot(full_page=bool(a.get("full_page")), type="png")
        return [{"type": "image", "data": base64.b64encode(png).decode(), "mimeType": "image/png"}] + await self.state(snapshot=False)

    async def evaluate(self, a):
        s = json.dumps(await (await self.tab()).evaluate(a["script"]), ensure_ascii=False, default=str)
        return text(s if len(s) <= SNAPSHOT_MAX else s[:SNAPSHOT_MAX] + "…")

    async def tabs(self, a):
        action = a.get("action", "list")
        if action == "new":
            b, url = await self.browser(), a.get("url")
            self.page = await b.new_page(bool(url and b.kind == "lizard" and LOCAL.match(url)))
            if url:
                await self.page.goto(url, wait_until="domcontentloaded", timeout=45000)
        elif action in ("select", "close"):
            p = await self.tab()
            pages = p.context.pages
            i = int(a["index"]) if a.get("index") is not None else pages.index(p)
            if not 0 <= i < len(pages):
                raise ValueError(f"no tab {i}: there are {len(pages)}")
            if action == "select":
                self.page = pages[i]
                await self.page.bring_to_front()
            else:
                await pages[i].close()
        return await self.state(snapshot=action != "list")

    async def upload(self, a):
        paths = [os.path.abspath(os.path.expanduser(p)) for p in a["paths"]]
        for p in paths:
            if not os.path.isfile(p):
                raise ValueError(f"no file {p} in this sandbox")
        await (await self.target(a)).set_input_files(paths)
        return await self.state()

    # ---- what only Lizard Browsers have ----
    async def remote(self, a):
        """The Lizard Browser a management call is about: `id`, else the chat's own."""
        if not await fleet.allowed():
            raise closed("the page tools use the browser in this sandbox")
        if a.get("id"):
            if a["id"] not in fleet.all:
                row = await api("GET", f"/api/browsers/{quote(a['id'])}")
                return fleet.add(row, (row.get("metadata") or {}).get("crew") == "shared")
            return fleet.all[a["id"]]
        b = await self.browser()
        return b

    async def browser_(self, a):
        action = a.get("action", "info")
        if action == "launch":
            if not await fleet.allowed():
                raise closed()
            self.b, self.page = await fleet.launch({k: v for k, v in a.items() if k in LAUNCH and v is not None}), None
            return text("This chat uses it now.\n" + about(self.b.row, links=True))
        if action == "list":
            if not await fleet.allowed():
                raise closed()
            q = urlencode([("status", a.get("status") or "running"), ("limit", 50)] + ([("projectId", project())] if project() else []))
            rows = (await api("GET", f"/api/browsers?{q}")).get("browsers", [])
            return text("\n".join(about(r) + (" ← this chat's" if self.b and self.b.id == r["id"] else "") for r in rows) or "None.")
        if action == "limits":
            return text(json.dumps(await api("GET", "/api/browsers/limits" + (f"?projectId={quote(project())}" if project() else ""))))
        b = await self.remote(a)
        if action == "use":
            self.b, self.page = b, None
            await self.browser()
            return await self.state()
        if action == "keep":
            b.idle_min = max(0, min(1440, int(a.get("minutes", 60))))
            b.used = time.monotonic()
            return text(f"{b.id} stays up {f'{b.idle_min} min after its last use' if b.idle_min else 'until someone stops it'}. It costs {money(b.row)}.")
        if action == "stop":
            await fleet.stop(b)
            if self.b is b:
                self.b = self.page = None
            return text(f"{b.id} stopped; its profile is saved.")
        if action in ("pause", "resume"):
            b.row = await api("POST", f"/api/browsers/{quote(b.id)}/{action}", {}, timeout=170)
            if action == "pause":
                await b.leave()
            b.used = time.monotonic()
            return text(about(b.row, links=True))
        b.row = await api("GET", f"/api/browsers/{quote(b.id)}")
        return text(about(b.row, links=True))

    async def proxy(self, a):
        b = await self.remote(a)
        path, action = f"/api/browsers/{quote(b.id)}/proxy", a.get("action", "show")
        if action == "show":
            return text(json.dumps(await api("GET", path)))
        body = {"rotate": {"rotate": True}, "direct": {"mode": "direct"}, "country": {"country": a.get("country"), **({"city": a["city"]} if a.get("city") else {})},
                "own": {"proxy": a.get("url")}, "static": {"staticIp": a.get("staticIp")}}[action]
        if None in body.values():
            raise ValueError({"country": "country is needed, e.g. de", "own": "url is needed, e.g. http://user:pass@host:port", "static": "staticIp is needed: an id from places"}[action])
        b.row = await api("PATCH", path, body, timeout=120)
        return text(about(b.row))

    async def profiles(self, a):
        if not await fleet.allowed():
            raise closed()
        action, base = a.get("action", "list"), "/api/browser-profiles"
        place = {k: a[k] for k in ("name", "country", "city", "staticIp") if a.get(k)}
        if action == "list":
            return text(json.dumps((await api("GET", base + (f"?projectId={quote(project())}" if project() else ""))).get("profiles", []), ensure_ascii=False))
        if action == "create":
            return text(json.dumps(await api("POST", base, {**place, **({"projectId": project()} if project() else {})}), ensure_ascii=False))
        if not a.get("id"):
            raise ValueError("id is needed: a profile's id from list")
        if action == "change":
            return text(json.dumps(await api("PATCH", f"{base}/{quote(a['id'])}", place), ensure_ascii=False))
        await api("DELETE", f"{base}/{quote(a['id'])}")
        return text("Deleted, with its sign-ins and cookies.")

    async def places(self, a):
        if not await fleet.allowed():
            raise closed()
        if a.get("country"):
            return text(json.dumps(await api("GET", f"/api/browsers/cities?country={quote(a['country'])}"), ensure_ascii=False))
        out = await api("GET", "/api/browsers/countries")
        try:
            out["staticIps"] = (await api("GET", "/api/browser-ips" + (f"?projectId={quote(project())}" if project() else ""))).get("ips", [])
        except Refused:
            pass  # not open for this account
        return text(json.dumps(out, ensure_ascii=False))

    async def downloads(self, a):
        b = await self.remote(a)
        path = f"/api/browsers/{quote(b.id)}/downloads"
        if not a.get("name"):
            return text(json.dumps((await api("GET", path)).get("files", []), ensure_ascii=False))
        to = os.path.abspath(os.path.expanduser(a.get("to") or "/workspace/downloads/"))
        if (a.get("to") or "/").endswith("/") or os.path.isdir(to):
            to = os.path.join(to, os.path.basename(a["name"]))
        os.makedirs(os.path.dirname(to), exist_ok=True)
        size = await api("GET", f"{path}/{quote(a['name'], safe='')}", timeout=CALL_MAX - 10, save_to=to)
        return text(f"Saved {to} ({size} bytes)")


# ---- the tools, as MCP lists them ------------------------------------------------------------------------

S, N, B = {"type": "string"}, {"type": "number"}, {"type": "boolean"}
TARGET = {"ref": {**S, "description": "Element ref from the last snapshot, e.g. e12"},
          "selector": {**S, "description": "Playwright selector, when there is no ref: css, text=..., role=button[name=\"...\"]"}}
LAUNCH = {
    "country": {**S, "description": "Go out from a home IP there, e.g. de (charged per GB). Clock and language follow."},
    "city": {**S, "description": "A city of that country (places lists them)"},
    "staticIp": {**S, "description": "A bought static IP's id (places lists them), instead of country"},
    "proxy": {**S, "description": "The user's own proxy, e.g. http://user:pass@host:port, instead of country"},
    "profile": {**S, "description": "\"new\", or a profile's id or name: sign-ins and cookies are kept in it. One browser at a time."},
    "size": {**S, "enum": ["small", "medium", "large", "big"]},
    "solveCaptchas": {**B, "description": "Default true"},
    "timeoutMinutes": {**N, "description": "Lifetime, 0-10080; 0 is no limit. Default 60, renewed while in use."},
    "viewport": {"type": "object", "properties": {"width": N, "height": N}, "required": ["width", "height"]},
    "fixedViewport": B, "allowResizing": B,
    "environment": {**S, "description": "The project's environment to put in: a name, id or \"default\". Default none."},
    "agents": {"type": "array", "items": S, "description": "Agent sign-ins to put in, e.g. [\"claude\"]. Default none."},
    "metadata": {"type": "object", "additionalProperties": S, "description": "Labels"},
}


def one_of(*names):
    return {**S, "enum": list(names)}


def tool(name, desc, props=None, required=None, read=False):
    return {"name": name, "description": desc,
            "inputSchema": {"type": "object", "properties": props or {}, **({"required": required} if required else {})},
            "annotations": {"readOnlyHint": read}}


PAGE_TOOLS = [
    tool("navigate", "Open a URL in this chat's tab; returns the page snapshot. http://localhost:<port> is this sandbox.", {"url": S}, ["url"]),
    tool("snapshot", "The current page: URL, tabs and an accessibility snapshot with element refs.", read=True),
    tool("click", "Click an element (ref or selector).", {**TARGET, "double": B, "button": one_of("left", "right", "middle")}),
    tool("type", "Fill a field with text (ref or selector); submit presses Enter; slowly types key by key.", {**TARGET, "text": S, "submit": B, "slowly": B}, ["text"]),
    tool("press", "Press a key or chord, e.g. Enter, Escape, Control+A.", {"key": S}, ["key"]),
    tool("hover", "Move the mouse over an element.", TARGET),
    tool("select", "Choose options in a <select>.", {**TARGET, "values": {"type": "array", "items": S}}, ["values"]),
    tool("scroll", "Scroll the page by dy pixels (negative: up).", {"dy": N}),
    tool("back", "Go back in the tab's history."),
    tool("forward", "Go forward in the tab's history."),
    tool("wait", "Wait for text to appear (at most 120 seconds), a number of seconds (at most 30), or with captcha until the browser has solved the page's CAPTCHA (at most 150 seconds).", {"text": S, "seconds": N, "captcha": B}),
    tool("screenshot", "A PNG of the current tab (full_page for the whole page).", {"full_page": B}, read=True),
    tool("evaluate", "Run JavaScript in the page and return its JSON result, e.g. \"document.title\" or \"() => [...document.links].map(a => a.href)\".", {"script": S}, ["script"]),
    tool("tabs", "List, open (url optional), select or close tabs by index. Other chats' tabs are in the list too: leave them alone.",
         {"action": one_of("list", "new", "select", "close"), "index": N, "url": S}),
    tool("upload", "Put files of this sandbox into a file field (ref or selector), at most 50 MB.", {**TARGET, "paths": {"type": "array", "items": S}}, ["paths"]),
]
ID = {"id": {**S, "description": "A browser's id; default this chat's"}}
LIZARD_TOOLS = [
    tool("browser", "Lizard Browsers. info: this chat's browser with its cost and live view link, where the user can watch, sign in or take over. launch: one more with the options "
         "below, for this chat alone (another country, size or profile, or work in parallel). list, limits. use: work in the browser `id`. keep: how many minutes it stays up "
         "after its last use (0: until stopped). pause, resume, stop.",
         {"action": one_of("info", "launch", "list", "limits", "use", "keep", "pause", "resume", "stop"), **ID, "minutes": N, "status": one_of("running", "paused", "stopped", "all"), **LAUNCH}),
    tool("proxy", "How a running browser goes out. show: mode and exit IP. country: a home IP there (charged per GB). rotate: another IP in the same country. static: a bought static IP. own: "
         "the user's proxy. direct: none.", {"action": one_of("show", "country", "rotate", "static", "own", "direct"), **ID, "country": S, "city": S, "staticIp": S, "url": S}),
    tool("profiles", "Saved browser profiles (sign-ins and cookies). change: name or the place its browsers go out from. delete only when the user asks: the sign-ins in it are lost.",
         {"action": one_of("list", "create", "change", "delete"), "id": S, "name": S, "country": S, "city": S, "staticIp": S}),
    tool("places", "Countries with home IPs, their price, and the static IPs the user has; with country: its cities.", {"country": S}, read=True),
    tool("downloads", "Files the browser downloaded; with name: saves that one in this sandbox (to: a path, default /workspace/downloads/).", {**ID, "name": S, "to": S}),
]
METHODS = {t["name"]: t["name"] for t in PAGE_TOOLS + LIZARD_TOOLS} | {"browser": "browser_"}


# ---- calls: HTTP threads hand them to the loop -----------------------------------------------------------

loop = asyncio.new_event_loop()
chats = {}


async def call(session, name, args):
    chat = chats.setdefault(session, Chat())
    async with chat.lock:
        try:
            return {"content": await getattr(chat, METHODS[name])(args or {})}
        except Refused as e:
            return {"content": text(f"Error: {e}" + (f" ({e.code})" if e.code else "")), "isError": True}
        except KeyError as e:
            return {"content": text(f"Error: {e} is needed"), "isError": True}
        except Exception as e:  # noqa: BLE001
            return {"content": text(f"Error: {first_line(e)}"), "isError": True}


def on_loop(coro, timeout):
    f = asyncio.run_coroutine_threadsafe(coro, loop)
    try:
        return f.result(timeout)
    except TimeoutError:
        f.cancel()
        return None


def tools():
    """Which there are depends on the account; a question Lizard does not answer in time counts as no."""
    return PAGE_TOOLS + (LIZARD_TOOLS if on_loop(fleet.allowed(), 21) else [])


def answer(msg, session):
    method, mid = msg.get("method"), msg.get("id")
    if mid is None:
        return None  # a notification
    if method == "initialize":
        version = (msg.get("params") or {}).get("protocolVersion") or "2025-06-18"
        result = {"protocolVersion": version, "capabilities": {"tools": {}}, "serverInfo": {"name": "cloud_browser", "version": "2"},
                  "instructions": "The cloud browser; works whether or not the user's Mac is on."}
    elif method == "tools/list":
        result = {"tools": tools()}
    elif method == "tools/call":
        p = msg.get("params") or {}
        if p.get("name") not in METHODS:
            return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": f"no tool {p.get('name')}"}}
        result = on_loop(call(session, p["name"], p.get("arguments") or {}), CALL_MAX) or {
            "content": text("Error: the browser did not answer in 3 minutes"), "isError": True}
    elif method == "ping":
        result = {}
    else:
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"no method {method}"}}
    return {"jsonrpc": "2.0", "id": mid, "result": result}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def reply(self, code, body=None, headers=None):
        data = json.dumps(body).encode() if body is not None else b""
        self.send_response(code)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        if body is not None:
            self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def allowed(self):
        if self.path.split("?")[0] != "/mcp":
            self.reply(404)
            return False
        if not TOKEN or self.headers.get("Authorization") != f"Bearer {TOKEN}":
            self.reply(401, {"error": "unauthorized"})
            return False
        return True

    def do_GET(self):
        if self.allowed():
            self.reply(405, None, {"Allow": "POST"})

    def do_DELETE(self):
        if self.allowed():
            # The chat ends: its tabs close with it, its browser only when it idles.
            chat = chats.pop(self.headers.get("Mcp-Session-Id") or "", None)
            if chat and chat.page is not None:
                asyncio.run_coroutine_threadsafe(close_quietly(chat.page), loop)
            self.reply(200, None)

    def do_POST(self):
        # Read first, whatever the answer: what stays unread would be taken for the next request.
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if not self.allowed():
            return
        try:
            msg = json.loads(raw or b"null")
        except ValueError:
            self.reply(400, {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "parse error"}})
            return
        new = isinstance(msg, dict) and msg.get("method") == "initialize"
        session = uuid.uuid4().hex if new else self.headers.get("Mcp-Session-Id") or "one"
        out = [a for a in (answer(m, session) for m in msg) if a] if isinstance(msg, list) else answer(msg if isinstance(msg, dict) else {}, session)
        if not out:
            self.reply(202)
        else:
            self.reply(200, out, {"Mcp-Session-Id": session})


async def close_quietly(page):
    try:
        await page.close()
    except Exception:  # noqa: BLE001
        pass


# ---- with the host that started it -------------------------------------------------------------------------

def watch_parent():
    # Ends with its host: a new host starts its own. Against the pid the host gave, not the parent seen
    # here first: a host that ended before this line left pid 1 as the parent, and this ran for good.
    parent = HOST_PID or os.getppid()
    while os.getppid() == parent:
        time.sleep(1)
    os._exit(0)


def end_orphans():
    """Servers whose host is gone and that still hold the port: of this script, owned by pid 1."""
    me = os.path.basename(__file__)
    for pid in (p for p in os.listdir("/proc") if p.isdigit() and int(p) != os.getpid()):
        try:
            with open(f"/proc/{pid}/cmdline", "rb") as f:
                argv = f.read().decode(errors="replace").split("\0")
            with open(f"/proc/{pid}/stat") as f:
                parent = int(f.read().rsplit(")", 1)[1].split()[1])
        except (OSError, ValueError, IndexError):
            continue
        if parent == 1 and any(os.path.basename(a) == me for a in argv[:4]) and str(PORT) in argv:
            log("ending a server whose host is gone:", pid)
            try:
                os.kill(int(pid), signal.SIGKILL)
            except OSError:
                pass


def listen():
    ThreadingHTTPServer.daemon_threads = True
    for left in range(40, -1, -1):
        try:
            return ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
        except OSError:
            if not left:
                raise
            end_orphans()
            time.sleep(0.25)


if __name__ == "__main__":
    if not TOKEN:
        sys.exit("LIZARD_CAMOUFOX_TOKEN is not set")
    threading.Thread(target=watch_parent, daemon=True).start()

    def run_loop():
        asyncio.set_event_loop(loop)
        loop.run_forever()

    async def begin():
        global fleet
        fleet = Fleet()
        spawn(fleet.tend())
    threading.Thread(target=run_loop, daemon=True).start()
    asyncio.run_coroutine_threadsafe(begin(), loop).result(10)
    server = listen()
    log(f"cloud browser MCP on 127.0.0.1:{PORT}")
    server.serve_forever()
