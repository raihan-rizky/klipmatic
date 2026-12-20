"""Pinned sources used by both the offline importer and the media audit."""
from __future__ import annotations

import hashlib
import json
import tempfile
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[4]
ASSETS = ROOT / "packages/hyperframes/assets"
PUBLIC = ROOT / "apps/web/public/style-examples"
CACHE = Path(tempfile.gettempdir()) / "klipmatic-style-references-v2"

DOORLESS = "doorlessai/explainer-video"
LEMO = "lemomo-ai/lemo-opuscar"
REVISIONS = {
    DOORLESS: "54a75ec737d3f184998b5efeff1e823d6253c048",
    LEMO: "439b98af08b04400f8fd8a8dd19cd773c0c96532",
}
# Use the establishing camera move in these reconstructions.
ESTABLISHING_MS = {"battle-map-tactics": 1020, "fern-3d-crime-room": 1105, "split-timeline-heist": 1020}
FILMS = {
    "animation-diagram": {
        "slug": "assembly-line-diagram", "asset": 738209117,
        "sha256": "d9ef43e9a1cc4e1bd570b9850131aa1b4167845458d4389f51b97ff27e885f25",
        "start": 6.5, "frame": 42,
    },
    "editorial-cutout": {
        "slug": "papercut-red", "asset": 590518366,
        "sha256": "067ce13a727d9413f9ee6f10629e156a61aecca280768f3c6640b00fdb9cb8d9",
        "start": 32.5, "frame": 67,
    },
}


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def download(url, accept):
    request = Request(url, headers={"Accept": accept, "User-Agent": "Klipmatic-style-import"})
    with urlopen(request, timeout=120) as response:
        return response.read()


def blob_id(data):
    return hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest()


class Sources:
    def __init__(self, cache):
        self.cache = cache
        self.blobs = {}
        for repo, revision in REVISIONS.items():
            path = self.directory(repo) / "tree.json"
            path.parent.mkdir(parents=True, exist_ok=True)
            if not path.exists():
                path.write_bytes(download(f"https://api.github.com/repos/{repo}/git/trees/{revision}?recursive=1", "application/json"))
            tree = read_json(path)
            if tree["sha"] != revision or tree.get("truncated"):
                raise ValueError(f"Incomplete source tree for {repo} at {revision}")
            self.blobs[repo] = {item["path"]: item["sha"] for item in tree["tree"] if item["type"] == "blob"}

    def directory(self, repo):
        return self.cache / repo.split("/")[1]

    def file(self, repo, name):
        path = self.directory(repo) / name
        expected = self.blobs[repo][name]
        if not path.exists():
            data = download(f"https://raw.githubusercontent.com/{repo}/{REVISIONS[repo]}/{name}", "application/octet-stream")
            if blob_id(data) != expected:
                raise ValueError(f"Incorrect downloaded blob for {name}")
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        elif blob_id(path.read_bytes()) != expected:
            raise ValueError(f"Incorrect cached blob for {name}")
        return path

    def film(self, entry):
        path = self.directory(LEMO) / (entry["slug"] + ".mp4")
        if not path.exists():
            data = download(f"https://api.github.com/repos/{LEMO}/releases/assets/{entry['asset']}", "application/octet-stream")
            if hashlib.sha256(data).hexdigest() != entry["sha256"]:
                raise ValueError(f"Incorrect release asset for {entry['slug']}")
            path.write_bytes(data)
        elif hashlib.sha256(path.read_bytes()).hexdigest() != entry["sha256"]:
            raise ValueError(f"Incorrect cached film for {entry['slug']}")
        return path
