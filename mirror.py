import concurrent.futures
import pathlib
import re
import sys
import urllib.parse
import urllib.request
from playwright.sync_api import sync_playwright

ORIGIN = "brisbane-streets.pages.dev"
START = f"https://{ORIGIN}/"
EXTRA_PAGES = ["safety.html", "terms.html", "privacy.html", "credits.html"]
OUT = pathlib.Path("site").resolve()
TEXT_EXT = {".js", ".mjs", ".json", ".css", ".html", ".gltf", ".txt", ".webmanifest"}
EXTS = (
    "glb|gltf|bin|ktx2|basis|hdr|exr|dds|obj|fbx|mtl|png|jpe?g|webp|avif|gif|svg|ico|"
    "mp3|ogg|wav|m4a|aac|opus|flac|mp4|webm|woff2?|ttf|otf|wasm|json|atlas"
)
ASSET_RE = re.compile(
    r"""["'`(]([A-Za-z0-9_\-./~%@]{1,300}\.(?:""" + EXTS + r"""))(?:\?[^"'`)\s]*)?["'`)]""",
    re.I,
)
HASH_RE = re.compile(r"(?<![0-9a-fA-F])[0-9a-f]{24}(?![0-9a-fA-F])")
DIAG_TERMS = ["abian"]
MIN_FILES = 20
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
saved = set()
partial = set()
failed = set()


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


def safe_goto(page, url):
    try:
        page.goto(url, wait_until="load", timeout=120000)
    except Exception as exc:
        print("goto warning:", url, exc)


def http_get(url):
    safe_url = urllib.parse.quote(url, safe=":/?&=%~@")
    req = urllib.request.Request(safe_url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            if resp.status != 200:
                return url, None, ""
            return url, resp.read(), resp.headers.get("Content-Type", "")
    except Exception:
        return url, None, ""


def fetch_batch(urls, need_audio=False):
    todo = []
    for u in sorted(set(urls)):
        rel = rel_path(u)
        if rel is None or rel in saved or u in failed:
            continue
        todo.append(u)
    got = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as pool:
        for u, body, ctype in pool.map(http_get, todo):
            ok = body is not None and "text/html" not in ctype
            if ok and need_audio and not ctype.startswith("audio"):
                ok = False
            if ok and store(u, body):
                got += 1
            elif not ok:
                failed.add(u)
    return got


def candidates(ref, base_rel):
    if ref.startswith(("data:", "blob:", "//")):
        return []
    if ref.startswith(("http://", "https://")):
        return [ref] if urllib.parse.urlsplit(ref).netloc == ORIGIN else []
    clean = ref.lstrip("./")
    out = [START + clean, urllib.parse.urljoin(START + base_rel, ref)]
    if not clean.startswith("assets/"):
        out.append(START + "assets/" + clean)
    return out


def diagnose(term):
    shown = 0
    for rel in sorted(saved):
        f = OUT / rel
        if f.suffix.lower() not in TEXT_EXT:
            continue
        text = f.read_text(encoding="utf-8", errors="ignore")
        idx = text.find(term)
        while idx != -1 and shown < 5:
            snippet = text[max(0, idx - 80): idx + 80].replace("\n", " ")
            print("DIAG", term, "in", rel, ":", snippet)
            shown += 1
            idx = text.find(term, idx + 1)
        if shown >= 5:
            break
    if shown == 0:
        print("DIAG", term, "not found in any saved text file")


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
    browser.close()

fetch_batch(sorted(partial))

scanned = set()
hashes = set()
for _ in range(4):
    urls = set()
    for rel in list(saved):
        if rel in scanned:
            continue
        scanned.add(rel)
        f = OUT / rel
        if f.suffix.lower() not in TEXT_EXT:
            continue
        text = f.read_text(encoding="utf-8", errors="ignore")
        hashes.update(HASH_RE.findall(text))
        for m in ASSET_RE.finditer(text):
            urls.update(candidates(m.group(1), rel))
    if fetch_batch(urls) == 0:
        break

voice_urls = [f"{START}assets/voices/cache/{h}.mp3" for h in sorted(hashes)]
voices = fetch_batch(voice_urls, need_audio=True)
print("voice hashes found:", len(hashes), "fetched:", voices)

for term in DIAG_TERMS:
    diagnose(term)
print("assets/abian.glb present:", (OUT / "assets" / "abian.glb").exists())
print("files saved:", len(saved))

if len(saved) < MIN_FILES:
    print("ERROR: too few files saved, not publishing")
    sys.exit(1)
