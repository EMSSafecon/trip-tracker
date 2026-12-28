"""Builds the iPhone app from this folder and google-apps-script/Report.html. GitHub Actions runs it.
   python3 ios/build.py <output folder>     (SHEET_API_URL and GITHUB_RUN_NUMBER come from the environment)"""
import json, os, re, shutil, sys
from pathlib import Path

here = Path(__file__).resolve().parent
out = Path(sys.argv[1])
version = str(int(os.environ.get("GITHUB_RUN_NUMBER") or 1))
url = (os.environ.get("SHEET_API_URL") or "").strip()
if url and not re.fullmatch(r"https://script\.google\.com/[\w./-]+/exec", url):
    sys.exit("SHEET_API_URL is not a Web App link. It must start with https://script.google.com and end with /exec.")


def swap(text, old, new, name):
    if text.count(old) != 1:
        sys.exit(f"{name}: expected exactly one {old!r}, found {text.count(old)}")
    return text.replace(old, new)


out.mkdir(parents=True, exist_ok=True)
report = (here.parent / "google-apps-script" / "Report.html").read_text("utf-8")
mark = re.search(r'<svg class="mark".*?</svg>', report, re.S)
if not mark:
    sys.exit("Report.html: logo not found")
(out / "index.html").write_text(swap((here / "index.html").read_text("utf-8"), "__MARK__", mark.group(0), "index.html"), "utf-8")

# The report page runs in a frame and talks to app.js exactly as it talks to the Android app
report = swap(report, '<base target="_top">\n', "", "Report.html")
report = swap(report, "</head>", """<style>input,select,textarea{font-size:16px}body{overscroll-behavior:none}</style>
<script>if (window.parent === window || !window.parent.reportBridge) location.replace('./'); else window.Android = window.parent.reportBridge(window);</script>
</head>""", "Report.html")
(out / "report.html").write_text(report, "utf-8")

js = swap((here / "app.js").read_text("utf-8"), "'__SERVER_URL__'", json.dumps(url), "app.js")
(out / "app.js").write_text(swap(js, "__VERSION__", version, "app.js"), "utf-8")
(out / "sw.js").write_text(swap((here / "sw.js").read_text("utf-8"), "__VERSION__", version, "sw.js"), "utf-8")
for f in ["trip.js", "app.css", "leaflet.js", "leaflet.css", "leaflet-LICENSE.txt", "logo.png", "manifest.webmanifest", "icon-180.png", "icon-192.png", "icon-512.png"]:
    shutil.copy(here / f, out / f)
print(f"iPhone app ready: version {version}, server link {'added' if url else 'NOT added'}")
