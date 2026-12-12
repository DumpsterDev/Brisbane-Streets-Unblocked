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
EXTRA_FILES = ["version.json", "manifest.json", "favicon.ico"]
OUT = pathlib.Path("site").resolve()

# Folders to leave out if the site gets too big for GitHub Pages (1 GB). Example:
# SKIP_PREFIXES = ("assets/world/d40/", "assets/world/d70/")
SKIP_PREFIXES = ()
GZ_BUDGET_MB = 650     # the .gz copies are optional (the game falls back to the plain files): skipped past this size
SITE_LIMIT_MB = 1000   # GitHub Pages refuses sites over 1 GB: stop here instead of failing at deploy
MIN_FILES = 20
CHUNK = 64
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"

TEXT_EXT = {".js", ".mjs", ".json", ".css", ".html", ".gltf", ".txt", ".webmanifest"}
EXTS = (
    "glb|gltf|bin|ktx2|basis|hdr|exr|dds|obj|fbx|mtl|png|jpe?g|webp|avif|gif|svg|ico|"
    "mp3|ogg|wav|m4a|aac|opus|flac|mp4|webm|woff2?|ttf|otf|wasm|m?js|css|json|atlas"
)
ASSET_RE = re.compile(
    r"""["'`(]([A-Za-z0-9_\-./~%@]{1,300}\.(?:""" + EXTS + r"""))(?:\?[^"'`)\s]*)?["'`)]""",
    re.I,
)
HASH_RE = re.compile(r"(?<![0-9a-fA-F])[0-9a-f]{24}(?![0-9a-fA-F])")
# src/assethash.js lists every file under assets/ and data/ with its content hash: the game's own full file list
MAP_RE = re.compile(r'"((?:assets|data)/[^"]+)"\s*:\s*"[0-9a-f]{12}"')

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
        if store(req.url, response.body()):
            print("ok", rel_path(req.url))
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
        with urllib.request.urlopen(req, timeout=120) as resp:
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
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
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


def site_mb():
    return sum(f.stat().st_size for f in OUT.rglob("*") if f.is_file()) / 1e6


def fetch_keys(keys, label):
    for i in range(0, len(keys), CHUNK):
        fetch_batch([START + k for k in keys[i:i + CHUNK]])
        if (i // CHUNK) % 10 == 0 or i + CHUNK >= len(keys):
            print(f"{label}: {min(i + CHUNK, len(keys))}/{len(keys)}  site {site_mb():.0f} MB", flush=True)


# 1. a real browser plays the title screen and starts a game, saving everything the page loads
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
fetch_batch([START + f for f in EXTRA_FILES])

# 2. every file the game's own list names (models, textures, sounds, world cells, data)
map_file = OUT / "src" / "assethash.js"
keys = MAP_RE.findall(map_file.read_text(encoding="utf-8", errors="ignore")) if map_file.exists() else []
print("asset list entries:", len(keys))
keys = [k for k in keys if not k.startswith(SKIP_PREFIXES)]
plain = [k for k in keys if not k.endswith(".gz")]
gz = [k for k in keys if k.endswith(".gz")]
fetch_keys(plain, "files")
for i in range(0, len(gz), CHUNK):
    if site_mb() >= GZ_BUDGET_MB:
        print("size budget reached: skipping the remaining .gz copies (the game loads the plain files instead)")
        break
    fetch_keys(gz[i:i + CHUNK], ".gz copies")

# 3. anything else the saved scripts and data files point to (lazy modules, manifests, voice clips)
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

voices = fetch_batch([f"{START}assets/voices/cache/{h}.mp3" for h in sorted(hashes)], need_audio=True)
print("voice hashes found:", len(hashes), "fetched:", voices)

# 4. report
not_saved = [k for k in plain if k not in saved]
print("listed files not saved:", len(not_saved))
for k in not_saved[:25]:
    print("NOT SAVED", k)
print("assets/abian.glb present:", (OUT / "assets" / "abian.glb").exists())
by_folder = {}
for f in OUT.rglob("*"):
    if f.is_file():
        top = "/".join(f.relative_to(OUT).parts[:2])
        by_folder[top] = by_folder.get(top, 0) + f.stat().st_size
for top, size in sorted(by_folder.items(), key=lambda kv: -kv[1])[:12]:
    print(f"{size / 1e6:9.1f} MB  {top}")
total = site_mb()
print(f"files saved: {len(saved)}  total size: {total:.0f} MB")

if len(saved) < MIN_FILES:
    print("ERROR: too few files saved, not publishing")
    sys.exit(1)
if total > SITE_LIMIT_MB:
    print("ERROR: over the GitHub Pages size limit. Fill in SKIP_PREFIXES at the top of mirror.py with the biggest folders above.")
    sys.exit(1)
