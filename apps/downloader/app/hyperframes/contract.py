from __future__ import annotations

import hashlib
import json
import re

from app.errors import JobError


def invalid(message: str):
    raise JobError("COMPOSITION_INVALID", message, terminal=True)


def validate_generation_response(text: str, output: dict) -> dict:
    if not isinstance(text, str) or len(text.encode("utf-8")) > 512 * 1024:
        invalid("The composition response exceeded its size limit.")
    try:
        data = json.loads(text)
    except (ValueError, TypeError):
        invalid("The model must return one complete JSON composition object.")
    if not isinstance(data, dict) or data.get("version") != 1 or data.get("output") != output:
        invalid("The composition must keep the requested output settings and bundle version.")
    files = data.get("files")
    if not isinstance(files, dict) or not 1 <= len(files) <= 24 or not isinstance(files.get("index.html"), str):
        invalid("The composition needs index.html and at most 24 files.")
    count = 0
    scenes = 0
    seen = set()
    for path, content in files.items():
        if len(path) > 180 or not re.fullmatch(r"[a-zA-Z0-9_/-]+(?:\.[a-zA-Z0-9_-]+)+", path):
            invalid("The composition contains an invalid file path.")
        if len(path.split("/")) > 5 or any(not part or re.match(r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)", part, re.I) for part in path.split("/")):
            invalid("The composition contains a reserved file path.")
        if path != "index.html" and not re.fullmatch(r"(?:compositions/.+\.html|styles/.+\.css|scripts/.+\.js)", path):
            invalid("Only composition HTML, CSS, and browser scripts are accepted.")
        if path.lower() in seen or not isinstance(content, str):
            invalid("Composition filenames must be unique and contain text.")
        seen.add(path.lower())
        count += len(content.encode("utf-8"))
        scenes += path.startswith("compositions/")
    if count > 256 * 1024 or scenes > 8:
        invalid("Use at most eight scenes and 256 KiB of source.")
    if data.get("assets") not in (None, []):
        invalid("Use the supplied image paths. Do not generate asset data or URLs.")
    return {"version": 1, "files": files, "assets": [], "output": {key: output[key] for key in ("width", "height", "fps", "duration")}}


def bundle_hash(bundle: dict) -> str:
    canonical = {
        "version": bundle["version"],
        "output": {key: bundle["output"][key] for key in ("width", "height", "fps", "duration")},
        "files": dict(sorted(bundle["files"].items())),
        "assets": [{key: item[key] for key in ("path", "mimeType", "sha256", "base64")} for item in sorted(bundle["assets"], key=lambda asset: asset["path"])],
    }
    return hashlib.sha256(json.dumps(canonical, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()
