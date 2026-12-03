import pathlib
import re
import sys
import urllib.parse
from playwright.sync_api import sync_playwright

ORIGIN = "brisbane-streets.pages.dev"
START = f"https://{ORIGIN}/"
EXTRA_PAGES = ["safety.html", "terms.html", "privacy.html", "credits.html"]
OUT = pathlib.Path("site").resolve()
TEXT_EXT = {".js", ".mjs", ".json", ".css", ".html"}
AUDIO_RE = re.compile(
    r"""["'`]([^"'`\s]{1,300}?\.(?:mp3|ogg|wav|m4a|aac|opus|flac))(?:\?[^"'`\s]*)?["'`]""",
    re.I,
)
HASH_RE = re.compile(r"(?<![0-9a-fA-F])[0-9a-f]{24}(?![0-9a-fA-F])")
MIN_FILES = 20
saved = set()
partial = set()


def rel_path(url):
    parts = urllib.parse.urlsplit(url)
    if parts.netloc != ORIGIN:
        return None
    rel = urllib.parse.unquote(parts.path).lstrip("/")
    if rel == "" or rel.endswith("/"):
        rel += "index.html"
    return rel


def store(url, body):
    rel = rel_path(url)
    if rel is None or rel in saved:
        return False
    dest = (OUT / rel).resolve()
    if OUT not in dest.parents:
        return False
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(body)
    saved.add(rel)
    print("ok", rel)
    return True


def on_response(response):
    try:
        req = response.request
        if req.method != "GET" or rel_path(req.url) is None:
            return
        if response.status == 206:
            partial.add(req.url)
            return
        if response.status != 200:
            return
        store(req.url, response.body())
    except Exception as exc:
        print("skip", exc)


def fetch_full(ctx, url):
    rel = rel_path(url)
    if rel is None:
        return False
    if rel in saved:
        return True
    try:
        resp = ctx.request.get(url, timeout=60000)
        if resp.status != 200:
            return False
        return store(url, resp.body())
    except Exception as exc:
        print("skip", url, exc)
        return False


def fetch_voice(ctx, h):
    url = f"{START}assets/voices/cache/{h}.mp3"
    if rel_path(url) in saved:
        return True
    try:
        resp = ctx.request.get(url, timeout=60000)
        ctype = resp.headers.get("content-type", "")
        if resp.status == 200 and ctype.startswith("audio"):
            return store(url, resp.body())
    except Exception as exc:
        print("skip", url, exc)
    return False


def safe_goto(page, url):
    try:
        page.goto(url, wait_until="load", timeout=120000)
    except Exception as exc:
        print("goto warning:", url, exc)


missing = []
with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(service_workers="block", viewport={"width": 1280, "height": 720})
    page = ctx.new_page()
    page.on("response", on_response)
    safe_goto(page, START)
    page.wait_for_timeout(20000)
    try:
        page.get_by_text("New game", exact=False).first.click(timeout=10000)
    except Exception as exc:
        print("could not click New game:", exc)
    page.wait_for_timeout(90000)
    for name in EXTRA_PAGES:
        safe_goto(page, START + name)

    for url in sorted(partial):
        fetch_full(ctx, url)

    refs = set()
    hashes = set()
    for rel in list(saved):
        f = OUT / rel
        if f.suffix.lower() not in TEXT_EXT:
            continue
        text = f.read_text(encoding="utf-8", errors="ignore")
        hashes.update(HASH_RE.findall(text))
        for m in AUDIO_RE.finditer(text):
            ref = m.group(1)
            if ref.startswith(("data:", "blob:")):
                continue
            if ref.startswith(("http://", "https://")) and ORIGIN not in ref:
                continue
            refs.add((ref, START + rel))

    for ref, base in sorted(refs):
        candidates = [urllib.parse.urljoin(START, ref), urllib.parse.urljoin(base, ref)]
        if not any(fetch_full(ctx, c) for c in dict.fromkeys(candidates)):
            missing.append(ref)

    voice_ok = sum(1 for h in sorted(hashes) if fetch_voice(ctx, h))
    print("voice hashes found:", len(hashes), "fetched:", voice_ok)

    browser.close()

print("files saved:", len(saved))
print("audio references that could not be fetched:", len(missing))
for ref in missing:
    print("missing", ref)

if len(saved) < MIN_FILES:
    print("ERROR: too few files saved, not publishing")
    sys.exit(1)
