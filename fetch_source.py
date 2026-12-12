import pathlib
import re
import sys
import urllib.parse
import urllib.request
import zipfile

ORIGIN = "brisbane-streets.pages.dev"
START = f"https://{ORIGIN}/"
OUT = pathlib.Path("source").resolve()
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
CODE_EXT = (".js", ".mjs", ".css", ".html")
MAX_REQUESTS = 1500
TAG_RE = re.compile(r"""(?:src|href)\s*=\s*["']([^"']+)["']""", re.I)
REF_RE = re.compile(
    r"""["'`]((?:\.{0,2}/)?[A-Za-z0-9_\-./~%@]{1,300}\.(?:m?js|css))(?:\?[^"'`\s]*)?["'`]"""
)


def get(url):
    safe = urllib.parse.quote(url, safe=":/?&=%~@")
    req = urllib.request.Request(safe, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            if resp.status != 200:
                return None
            return resp.read(), resp.headers.get("Content-Type", "")
    except Exception:
        return None


def rel_of(url):
    path = urllib.parse.unquote(urllib.parse.urlsplit(url).path).lstrip("/")
    if path == "" or path.endswith("/"):
        path += "index.html"
    return path


def candidates(ref, base_url):
    ref = ref.split("#")[0]
    if ref.startswith(("data:", "blob:", "//", "mailto:", "javascript:")):
        return []
    out = [urllib.parse.urljoin(base_url, ref), START + ref.lstrip("./")]
    keep = []
    for u in out:
        parts = urllib.parse.urlsplit(u)
        if parts.netloc != ORIGIN:
            continue
        keep.append(urllib.parse.urlunsplit((parts.scheme, parts.netloc, parts.path, "", "")))
    return keep


queue = [START]
seen = set()
saved = []
requests_made = 0

while queue and requests_made < MAX_REQUESTS:
    url = queue.pop(0)
    if url in seen:
        continue
    seen.add(url)
    requests_made += 1
    result = get(url)
    if result is None:
        continue
    body, ctype = result
    path = urllib.parse.urlsplit(url).path
    is_html_path = path in ("", "/") or path.endswith(".html")
    is_map = path.endswith(".map")
    if "text/html" in ctype and not is_html_path:
        continue
    rel = rel_of(url)
    dest = (OUT / rel).resolve()
    if OUT not in dest.parents:
        continue
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(body)
    saved.append((rel, len(body)))
    print("ok", rel, len(body))
    if is_map:
        continue
    text = body.decode("utf-8", errors="ignore")
    if is_html_path:
        for ref in TAG_RE.findall(text):
            if ref.split("?")[0].split("#")[0].lower().endswith(CODE_EXT):
                queue.extend(candidates(ref, url))
    if is_html_path or path.endswith((".js", ".mjs", ".css")):
        for m in REF_RE.finditer(text):
            queue.extend(candidates(m.group(1), url))
    if path.endswith((".js", ".mjs")):
        queue.append(url + ".map")

if len(saved) < 2:
    print("ERROR: nothing useful downloaded")
    sys.exit(1)

lines = [f"{size:>12}  {rel}" for rel, size in sorted(saved, key=lambda s: -s[1])]
(OUT / "MANIFEST.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
print("---- files by size ----")
print("\n".join(lines))

with zipfile.ZipFile("source.zip", "w", zipfile.ZIP_DEFLATED) as zf:
    for f in sorted(OUT.rglob("*")):
        if f.is_file():
            zf.write(f, f.relative_to(OUT))
print("files saved:", len(saved), "requests made:", requests_made)
