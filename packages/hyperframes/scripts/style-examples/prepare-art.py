"""Fetch the catalog's referenced MIT-licensed illustrations from a pinned source."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import quote
from urllib.request import Request, urlopen

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
REV = "1ffb34c752ecf5d402f04cfb4b392c77f57c54bc"
UPSTREAM = "https://raw.githubusercontent.com/microsoft/fluentui-emoji/" + REV + "/"

def fetch(url):
    with urlopen(Request(url, headers={"User-Agent": "Klipmatic-Style-Examples"}), timeout=45) as response:
        return response.read()

def main():
    cache = Path(tempfile.gettempdir()) / "klipmatic-fluent-style-tree.json"
    tree = json.loads(cache.read_text(encoding="utf-8")) if cache.exists() else {}
    if tree.get("revision") != REV:
        index = json.loads(fetch("https://api.github.com/repos/microsoft/fluentui-emoji/git/trees/" + REV + "?recursive=1"))
        tree = {"revision": REV, "paths": [f["path"] for f in index["tree"] if "/3D/" in f["path"] and f["path"].endswith(".png")]}
        cache.write_text(json.dumps(tree), encoding="utf-8")
    paths = {}
    for path in sorted(tree["paths"], key=lambda p: (len(p.split("/")), "/Medium/" not in p, p)):
        slug = re.sub(r"[^a-z0-9]+", "-", path.split("/")[1].lower()).strip("-")
        paths.setdefault(slug, path)
    wanted = json.loads(subprocess.check_output(["node", str(HERE / "catalog.mjs")], text=True))
    missing = sorted(set(wanted) - paths.keys())
    if missing:
        raise SystemExit("Unknown Fluent artwork: " + ", ".join(missing))
    target = HERE / "artwork"
    target.mkdir(exist_ok=True)
    def save(slug):
        out = target / (slug + ".png")
        if out.exists() and out.read_bytes().startswith(b"\x89PNG"):
            return
        data = fetch(UPSTREAM + quote(paths[slug]))
        if not data.startswith(b"\x89PNG"):
            raise ValueError(slug + " is not PNG")
        out.write_bytes(data)
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(save, wanted))
    public = ROOT / "apps/web/public/style-examples"
    public.mkdir(exist_ok=True)
    (public / "FLUENT-LICENSE.txt").write_bytes(fetch(UPSTREAM + "LICENSE"))
    (target / "sources.json").write_text(json.dumps({s: paths[s] for s in wanted}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{len(wanted)} local illustrations, upstream {REV}")

if __name__ == "__main__":
    main()
