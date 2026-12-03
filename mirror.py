import pathlib
import urllib.parse
from playwright.sync_api import sync_playwright

ORIGIN = "brisbane-streets.pages.dev"
START = f"https://{ORIGIN}/"
EXTRA_PAGES = ["safety.html", "terms.html", "privacy.html", "credits.html"]
OUT = pathlib.Path("site").resolve()
saved = set()


def save(response):
    req = response.request
    url = urllib.parse.urlsplit(req.url)
    if url.netloc != ORIGIN or req.method != "GET" or response.status != 200:
        return
    rel = url.path.lstrip("/")
    if rel == "" or rel.endswith("/"):
        rel += "index.html"
    dest = (OUT / rel).resolve()
    if OUT not in dest.parents or rel in saved:
        return
    try:
        body = response.body()
    except Exception as exc:
        print("skip", rel, exc)
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(body)
    saved.add(rel)
    print("ok", rel)


with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(service_workers="block", viewport={"width": 1280, "height": 720})
    page = ctx.new_page()
    page.on("response", save)
    page.goto(START, wait_until="networkidle", timeout=120000)
    page.wait_for_timeout(15000)
    try:
        page.get_by_text("New game", exact=False).first.click(timeout=10000)
    except Exception as exc:
        print("could not click New game:", exc)
    page.wait_for_timeout(90000)
    for name in EXTRA_PAGES:
        page.goto(START + name, wait_until="load", timeout=60000)
    browser.close()

print("files saved:", len(saved))
