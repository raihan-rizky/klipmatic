import json
import os
from functools import lru_cache
from pathlib import Path


@lru_cache(maxsize=1)
def font_manifest() -> list[dict]:
    path = Path(os.environ.get("HYPERFRAMES_FONT_MANIFEST", Path(__file__).resolve().parents[4] / "packages/hyperframes/assets/fonts.json"))
    fonts = json.loads(path.read_text(encoding="utf-8"))
    return [{key: font[key] for key in ("family", "weight", "path")} for font in fonts]
