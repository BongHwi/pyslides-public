"""PySlides command line: python3 -m pyslides <command> <deck>.

A deck is decks/<name>/ in this repository, or any folder path that holds a deck.py."""
from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import os
import json
import re
import shutil
import subprocess
import sys
import threading
import time
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .build import DECKS, REPO, build_site, deck_dir, is_junk, load_deck, resolve_profile

TEMPLATE = REPO / "templates" / "new-deck"


_ETAGS: dict[str, tuple[int, int, str]] = {}


def file_etag(path: Path) -> str:
    """A strong ETag from the file's content. One entry per path, kept with the file's (mtime, size): a file is hashed
    again only when it changed, and old versions are not kept."""
    st = path.stat()
    known = _ETAGS.get(str(path))
    if known and known[:2] == (st.st_mtime_ns, st.st_size):
        return known[2]
    digest = hashlib.sha256()
    with path.open("rb") as source:
        while chunk := source.read(1 << 20):
            digest.update(chunk)
    etag = f'"{digest.hexdigest()[:20]}"'
    _ETAGS[str(path)] = (st.st_mtime_ns, st.st_size, etag)
    return etag


GZIP_TYPES = {".html", ".js", ".mjs", ".css", ".svg", ".json", ".txt", ".map"}
_GZIPPED: dict[str, tuple[int, int, bytes]] = {}


def gzipped(path: Path) -> bytes:
    """The file compressed, kept per path with its (mtime, size) like the ETag, so each version is compressed once."""
    st = path.stat()
    known = _GZIPPED.get(str(path))
    if known and known[:2] == (st.st_mtime_ns, st.st_size):
        return known[2]
    data = gzip.compress(path.read_bytes(), 6, mtime=0)
    _GZIPPED[str(path)] = (st.st_mtime_ns, st.st_size, data)
    return data


PDF_PATH = "/__pyslides__/deck.pdf"
VERSION_PATH = "/__pyslides__/version"


def handler_for(root: Path, quiet: bool = False, pdf=None, watch=None):
    """Serve the build in root. With pdf (a WebPdf), GET PDF_PATH answers a fresh PDF of the deck and HEAD says it is available.
    With watch (a Watcher), GET VERSION_PATH answers the build's version, which open pages poll to reload themselves."""
    root = root.resolve()

    class DeckHandler(SimpleHTTPRequestHandler):
        # Keep-alive: a page load reuses a few connections instead of opening one per file and per version poll.
        # Every response must then say where it ends: a Content-Length, or none for 304.
        protocol_version = "HTTP/1.1"

        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(root), **kwargs)

        def do_GET(self):
            if self.path.split("?")[0] == PDF_PATH and pdf:
                return self.send_pdf(body=True)
            if self.path.split("?")[0] == VERSION_PATH and watch:
                data = watch.version.encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/plain")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
            return super().do_GET()

        def do_HEAD(self):
            if self.path.split("?")[0] == PDF_PATH and pdf:
                return self.send_pdf(body=False)
            return super().do_HEAD()

        def send_pdf(self, body: bool):
            if not body:
                # A probe: the page shows its PDF button only when this answers 200. Nothing is exported here.
                self.send_response(200 if pdf.available() else 503)
                self.send_header("Content-Type", "application/pdf")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            path, status, error = pdf.get()
            if path is None:
                data = error.encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/pdf")
            self.send_header("Content-Length", str(path.stat().st_size))
            self.send_header("Content-Disposition", f'attachment; filename="{pdf.filename}"')
            self.end_headers()
            with path.open("rb") as source:
                try:
                    shutil.copyfileobj(source, self.wfile)
                except (BrokenPipeError, ConnectionResetError):
                    pass

        def translate_path(self, path):
            # Serve only real files inside the build; symlinks that leave it resolve to a 404.
            candidate = Path(super().translate_path(path)).resolve()
            if candidate == root or root in candidate.parents:
                return str(candidate)
            return str(root / "__pyslides_forbidden_request__")

        def send_head(self):
            # Browsers seek a <video> only when the server answers byte ranges, which http.server does not.
            self.range_left = None
            match = re.fullmatch(r"bytes=(\d*)-(\d*)", self.headers.get("Range", "").strip())
            path = Path(self.translate_path(self.path))
            # Revalidation by content, not by date: http.server answers 304 whenever the file is not newer than the
            # browser's copy, so a file put back with an older modification time (a revert, a sync, cp -p) stayed stale.
            # "/" (or any "dir/") answers the folder's index.html, so it is validated the same way.
            served = path / "index.html" if path.is_dir() and self.path.split("?")[0].endswith("/") else path
            self.etag = file_etag(served) if served.is_file() else None
            if self.etag:
                # The compressed form of a file carries the same tag with -gz, so either one matches.
                if self.etag in [t.strip().replace('-gz"', '"') for t in self.headers.get("If-None-Match", "").split(",")]:
                    self.send_response(304)
                    self.end_headers()
                    return None
                del self.headers["If-Modified-Since"]
            if not match or not any(match.groups()) or not path.is_file():
                # Text (scripts, styles, the page, SVG) goes out gzipped to a browser that accepts it: about a fifth of
                # the bytes, which is what a phone on another network waits for. Fonts, images and video are already packed.
                if served.is_file() and served.suffix.lower() in GZIP_TYPES and served.stat().st_size >= 1024 \
                        and re.search(r"\bgzip\b", self.headers.get("Accept-Encoding", "")):
                    data = gzipped(served)
                    self.etag = self.etag[:-1] + '-gz"'
                    self.send_response(200)
                    self.send_header("Content-Type", self.guess_type(str(served)))
                    self.send_header("Content-Encoding", "gzip")
                    self.send_header("Vary", "Accept-Encoding")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    return io.BytesIO(data)
                return super().send_head()
            size = path.stat().st_size
            first, last = match.groups()
            start, end = (int(first), min(int(last) if last else size - 1, size - 1)) if first else (max(0, size - int(last)), size - 1)
            if start >= size or start > end:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return None
            source = path.open("rb")
            source.seek(start)
            self.send_response(206)
            self.send_header("Content-Type", self.guess_type(str(path)))
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.send_header("Content-Length", str(end - start + 1))
            self.send_header("Accept-Ranges", "bytes")
            self.end_headers()
            self.range_left = end - start + 1
            return source

        def list_directory(self, path):
            # A folder without index.html is not a page of the deck; do not show what is in it.
            self.send_error(404, "File not found")
            return None

        def copyfile(self, source, outputfile):
            left, self.range_left = getattr(self, "range_left", None), None
            if left is None:
                return super().copyfile(source, outputfile)
            try:
                while left > 0 and (chunk := source.read(min(left, 1 << 16))):
                    outputfile.write(chunk)
                    left -= len(chunk)
            except (BrokenPipeError, ConnectionResetError):
                pass  # the browser dropped a range it no longer needs, which it does while seeking

        def end_headers(self):
            # Revalidate on every load: a browser that cached last edit's deck.js would otherwise run stale code.
            # Unchanged files still come back as a cheap 304 (If-None-Match against a hash of the content).
            self.send_header("Cache-Control", "no-cache")
            if getattr(self, "etag", None):
                self.send_header("ETag", self.etag)
                self.etag = None
            super().end_headers()

        def log_request(self, code="-", size="-"):
            # Open pages poll VERSION_PATH every couple of seconds and probe PDF_PATH once; logging those would bury
            # "Rebuilt ..." and real errors under a line per poll per tab.
            path = self.path.split("?")[0]
            if (self.command == "GET" and path == VERSION_PATH and code == 200) or (self.command == "HEAD" and path == PDF_PATH):
                return
            super().log_request(code, size)

        def log_message(self, fmt, *args):
            if not quiet:
                print("http:", fmt % args)

    return DeckHandler


def cmd_new(a) -> int:
    folder = deck_dir(a.deck)
    if folder.exists() and any(folder.iterdir()):
        print(f"{folder} already exists and is not empty", file=sys.stderr)
        return 1
    shutil.copytree(TEMPLATE, folder, dirs_exist_ok=True)
    source = folder / "deck.py"
    source.write_text(source.read_text(encoding="utf-8").replace("__TITLE__", json.dumps(a.title or folder.name, ensure_ascii=False)[1:-1]), encoding="utf-8")
    print(f"New deck: {folder}\nEdit {source}, then: python3 -m pyslides serve {a.deck}")
    return 0


def cmd_list(a) -> int:
    failed = 0
    for folder in sorted(p for p in DECKS.iterdir() if (p / "deck.py").is_file()):
        try:
            deck = load_deck(folder)
        except (Exception, SystemExit) as error:
            failed += 1
            print(f"{folder.name:24} ERROR {error}")
            continue
        steps = sum(len(s.steps) for s in deck.slides)
        print(f"{folder.name:24} {len(deck.slides):3} slides {steps:3} steps  {deck.title}")
    return 1 if failed else 0


def cmd_build(a) -> int:
    print(f"Built {build_site(deck_dir(a.deck), profile=a.profile)}")
    return 0


class WebPdf:
    """The PDF behind the deck's PDF button: a vector export of the served build, made on the first request and kept in
    <deck>/export/web/<name>.pdf with a fingerprint of the build, so it is made again only when the build changes.
    One export runs at a time; requests that arrive during it wait for it and get the same file."""

    def __init__(self, folder: Path, output: Path):
        self.output, self.filename = output, re.sub(r"[^A-Za-z0-9._-]", "_", folder.name) + ".pdf"
        self.path = folder / "export" / "web" / self.filename
        self.key = self.path.with_suffix(".key")
        self.lock = threading.Lock()

    def available(self) -> bool:
        return bool(shutil.which("node"))

    def fingerprint(self) -> str:
        digest = hashlib.sha256()
        for path in sorted(p for p in self.output.rglob("*") if p.is_file()):
            digest.update(str(path.relative_to(self.output)).encode() + b"\0")
            try:
                with path.open("rb") as source:
                    while chunk := source.read(1 << 20):
                        digest.update(chunk)
            except OSError:
                pass   # swapped out by a rebuild while it was read; the export below uses the build as it is then
        return digest.hexdigest()

    def get(self) -> tuple[Path | None, int, str]:
        """(path, 200, "") when the PDF is ready, else (None, HTTP status, message)."""
        if not self.available():
            return None, 503, "The PDF download needs Node.js and the engine's Playwright (npm ci) on the machine that runs serve."
        with self.lock:
            key = self.fingerprint()
            if self.path.is_file() and self.key.is_file() and self.key.read_text() == key:
                return self.path, 200, ""
            print(f"PDF: exporting {self.filename} for a download ...", flush=True)
            self.key.unlink(missing_ok=True)
            result = run_capture(self.output, "--pdf", str(self.path), "--vector", quiet=True)
            if result.returncode != 0 or not self.path.is_file():
                tail = "\n".join((result.stdout + result.stderr).strip().splitlines()[-12:])
                print(f"PDF: export failed\n{tail}", file=sys.stderr, flush=True)
                return None, 500, f"The PDF export failed:\n{tail}"
            self.key.write_text(key)
            print(f"PDF: {self.path}", flush=True)
            return self.path, 200, ""


def scan(folder: Path, suffix: str = "", recursive: bool = True):
    """(path, mtime_ns, size) of the files in folder whose names end with suffix, skipping OS and editor junk.
    os.scandir hands over the file type with each name, so only files are stat()ed; symlinked folders are not entered."""
    try:
        entries = os.scandir(folder)
    except OSError:
        return
    with entries:
        for entry in entries:
            try:
                if entry.is_dir(follow_symlinks=False):
                    if recursive:
                        yield from scan(Path(entry.path), suffix)
                    continue
                if not entry.name.endswith(suffix) or is_junk(entry.name):
                    continue
                st = entry.stat()
            except OSError:
                continue   # removed between the listing and the stat
            yield entry.path, st.st_mtime_ns, st.st_size


NOT_SOURCE = {"assets", "build", "export", "__pycache__", "node_modules"}


def scan_modules(folder: Path, depth: int = 2):
    """(path, mtime_ns, size) of the *.py files in the deck's subfolders, down to `depth` levels: helper packages that
    deck.py imports. assets/ is watched whole elsewhere; build/, export/, caches and hidden folders are not sources."""
    try:
        entries = os.scandir(folder)
    except OSError:
        return
    with entries:
        for entry in entries:
            try:
                if not entry.is_dir(follow_symlinks=False) or entry.name in NOT_SOURCE or entry.name.startswith("."):
                    continue
            except OSError:
                continue
            yield from scan(Path(entry.path), ".py", recursive=False)
            if depth > 1:
                yield from scan_modules(Path(entry.path), depth - 1)


class Watcher:
    """serve's watch on what the served deck is made of. Every second it compares the modification times of
    - the deck: every file directly in its folder (deck.py, helper modules, data files that deck.py reads), the *.py
      files of its subfolders two levels down (helper packages) and assets/; build/ and export/ are not read by the build,
    - the profile: profile.json and assets/,
    - the engine's runtime: static/,
    - the engine's Python: pyslides/*.py.
    A change in the first three rebuilds the deck into a fresh folder and swaps it in, so the server never serves a half
    build and a failed build (a typo in deck.py) leaves the last good one in place. A change in the engine's Python
    (after `git pull` and `git submodule update`) restarts the whole process on the same port with the same arguments.
    Open pages poll VERSION_PATH and reload, keeping their slide, when the version changes."""

    def __init__(self, folder: Path, output: Path, profile, pdf=None):
        self.folder, self.output, self.profile, self.pdf = folder, output, profile, pdf
        # A restart keeps the process id (exec), so the start time tells the two processes apart.
        self.started = time.time_ns()
        self.builds = 0
        self.version = f"{self.started}-0"
        self.port = 0

    def deck_files(self):
        """(path, mtime_ns, size) of every watched file. Folders themselves are not stamped: a file added, removed or
        changed inside one shows up as a file of its own."""
        yield from scan(self.folder, recursive=False)
        yield from scan_modules(self.folder)
        yield from scan(self.folder / "assets")
        profile = resolve_profile(self.profile)
        if profile:
            yield from scan(profile, "profile.json", recursive=False)
            yield from scan(profile / "assets")
        yield from scan(REPO / "static")

    @staticmethod
    def stamp(entries) -> tuple:
        return tuple(sorted(entries))

    def engine_stamp(self) -> tuple:
        return self.stamp(scan(REPO / "pyslides", ".py", recursive=False))

    def start(self, server) -> None:
        self.port = server.server_address[1]
        threading.Thread(target=self.run, daemon=True).start()

    def run(self) -> None:
        deck = engine = None
        reported = None
        while True:
            # An unexpected error (a folder that vanished mid-scan, a full disk) is reported once and watching goes on.
            try:
                if deck is None:
                    deck, engine = self.stamp(self.deck_files()), self.engine_stamp()
                time.sleep(1)
                now_engine = self.engine_stamp()
                if now_engine != engine:
                    time.sleep(.5)   # a pull or checkout writes several files; let it finish
                    engine = self.engine_stamp()
                    self.restart()
                now_deck = self.stamp(self.deck_files())
                if now_deck != deck:
                    time.sleep(.3)
                    deck = self.stamp(self.deck_files())
                    self.rebuild()
                reported = None
            except Exception as error:
                if repr(error) != reported:
                    reported = repr(error)
                    print(f"Watching failed, still trying: {error!r}", file=sys.stderr, flush=True)
                time.sleep(1)

    def rebuild(self) -> None:
        try:
            build_site(self.folder, profile=self.profile, output=self.output)
        except (Exception, SystemExit) as error:
            print(f"Rebuild failed, still serving the last good build: {error}", file=sys.stderr, flush=True)
            return
        self.builds += 1
        self.version = f"{self.started}-{self.builds}"
        print(f"Rebuilt {self.output} after a change; open pages reload.", flush=True)

    def restart(self) -> None:
        # Restart only into an engine that imports: a pull that breaks it leaves this server running as it is.
        check = subprocess.run([sys.executable, "-c", f"import sys; sys.path.insert(0, {str(REPO)!r}); import pyslides.__main__"],
                               capture_output=True, text=True)
        if check.returncode != 0:
            print("The engine changed but does not import; not restarting:\n" + check.stderr.strip()[-800:], file=sys.stderr, flush=True)
            return
        print("The engine changed: restarting serve on the same port.", flush=True)
        if self.pdf:
            self.pdf.lock.acquire()   # let a running PDF export finish first
        os.environ["PYSLIDES_SERVE_RESTART"] = str(self.port)
        sys.stdout.flush()
        sys.stderr.flush()
        # sys.orig_argv keeps `-m pyslides` (or the bin/pyslides wrapper), so the restart runs the same command.
        os.execv(sys.executable, [sys.executable, *sys.orig_argv[1:]])


def cmd_serve(a) -> int:
    folder = deck_dir(a.deck)
    restarted = os.environ.pop("PYSLIDES_SERVE_RESTART", "")
    if restarted:
        a.port, a.no_browser = int(restarted), True   # --port 0 keeps the port it got; no second browser tab
    try:
        output = build_site(folder, profile=a.profile)
    except (Exception, SystemExit) as error:
        if not (restarted and (folder / "build" / "index.html").is_file()):
            raise
        output = folder / "build"
        print(f"Build failed, serving the last good build: {error}", file=sys.stderr, flush=True)
    pdf = None if a.no_pdf else WebPdf(folder, output)
    watch = None if a.no_watch else Watcher(folder, output, a.profile, pdf)
    try:
        server = ThreadingHTTPServer((a.host, a.port), handler_for(output, pdf=pdf, watch=watch))
    except OSError as error:
        print(f"Cannot listen on {a.host}:{a.port} ({error.strerror}). If the deck is already served there, "
              f"run `build` and reload the browser; otherwise use --port N, or --port 0 for any free port.", file=sys.stderr)
        return 1
    # The ready line always names a loopback URL, which this machine can open whatever --host is.
    url = f"http://127.0.0.1:{server.server_address[1]}/"
    print(f"PySlides ready: {url}", flush=True)
    if a.host not in ("127.0.0.1", "localhost"):
        print(f"Listening on {a.host}:{server.server_address[1]}: other devices on that network can open the deck too.", flush=True)
    if not a.no_browser:
        threading.Timer(.6, lambda: webbrowser.open(url)).start()
    if watch:
        watch.start(server)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


def run_capture(output: Path, *extra: str, quiet: bool = False):
    """Serve a build on a free loopback port and let tools/capture.mjs walk every slide and step.
    quiet=True collects its output in the result instead of printing it."""
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler_for(output, quiet=True))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        url = f"http://127.0.0.1:{server.server_address[1]}/"
        return subprocess.run([shutil.which("node"), str(REPO / "tools" / "capture.mjs"), url, *extra], cwd=REPO,
                              capture_output=quiet, text=True)
    finally:
        server.shutdown()
        server.server_close()


def capture(a, *extra: str) -> int:
    if not shutil.which("node"):
        print("This command needs Node.js and the repository's Playwright (npm ci).", file=sys.stderr)
        return 2
    return run_capture(build_site(deck_dir(a.deck), profile=a.profile), *extra).returncode


def cmd_pdf(a) -> int:
    folder = deck_dir(a.deck)
    out = Path(a.output).resolve() if a.output else folder / "export" / f"{folder.name}.pdf"
    return capture(a, "--pdf", str(out), "--scale", str(a.scale), *(["--vector"] if a.vector else []))


def cmd_check(a) -> int:
    folder = deck_dir(a.deck)
    return capture(a, "--shots", str(a.output and Path(a.output).resolve() or folder / "export" / "check"), "--scale", "1")


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="python3 -m pyslides", description="Build, present and export Python-authored interactive decks.")
    sub = p.add_subparsers(dest="command", required=True)
    n = sub.add_parser("new", help="create a deck from the template")
    n.add_argument("deck")
    n.add_argument("--title")
    n.set_defaults(run=cmd_new)

    def profile_option(parser):
        parser.add_argument("--profile", metavar="DIR", help="profile folder with profile.json and optional assets/ (default: $PYSLIDES_PROFILE); "
                            "its values sit between the default theme and Deck.theme")

    sub.add_parser("list", help="list decks in decks/").set_defaults(run=cmd_list)
    b = sub.add_parser("build", help="validate and build to <deck>/build")
    b.add_argument("deck")
    profile_option(b)
    b.set_defaults(run=cmd_build)
    s = sub.add_parser("serve", help="build and present on 127.0.0.1 (or --host)")
    s.add_argument("deck")
    s.add_argument("--port", type=int, default=8765)
    s.add_argument("--host", default="127.0.0.1", help="address to listen on (default 127.0.0.1, this machine only); "
                   "0.0.0.0 lets phones on the same network or tailnet open it")
    s.add_argument("--no-browser", action="store_true")
    s.add_argument("--no-pdf", action="store_true", help="hide the PDF button: no PDF of the deck can be downloaded from this server")
    s.add_argument("--no-watch", action="store_true", help="do not rebuild on changes to the deck, profile or engine, "
                   "do not restart when the engine's Python changes, and do not reload open pages")
    profile_option(s)
    s.set_defaults(run=cmd_serve)
    f = sub.add_parser("pdf", help="export every slide and step to PDF (needs Node.js + Playwright)")
    f.add_argument("deck")
    f.add_argument("-o", "--output", help="default: <deck>/export/<name>.pdf")
    f.add_argument("--scale", type=float, default=2, help="pixel density of PDF pages (default 2)")
    f.add_argument("--vector", action="store_true", help="selectable text, vector figures and PDF links; retained WebGL uses native pixels, other canvases use --scale")
    profile_option(f)
    f.set_defaults(run=cmd_pdf)
    c = sub.add_parser("check", help="screenshot every slide and step, report overflow and page errors")
    c.add_argument("deck")
    c.add_argument("-o", "--output", help="default: <deck>/export/check")
    profile_option(c)
    c.set_defaults(run=cmd_check)
    a = p.parse_args(argv)
    return a.run(a)


if __name__ == "__main__":
    sys.exit(main())
