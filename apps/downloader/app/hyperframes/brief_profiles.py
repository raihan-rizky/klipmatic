import json
from functools import lru_cache
from pathlib import Path

from app.hyperframes.action_direction import VisualDirectionError


CATALOG = Path(__file__).resolve().parents[4] / "packages" / "hyperframes" / "assets" / "luna-profiles.json"


@lru_cache(maxsize=1)
def profiles():
    with CATALOG.open(encoding="utf-8") as file:
        document = json.load(file)
    return {(entry["id"], document["version"]): entry for entry in document["profiles"]}


def profile_for(reference):
    if not isinstance(reference, dict) or not isinstance(reference.get("id"), str) or type(reference.get("version")) is not int:
        raise VisualDirectionError("needs a supported visual rule profile.")
    entry = profiles().get((reference.get("id"), reference.get("version")))
    if entry is None:
        raise VisualDirectionError("uses an unavailable visual rule profile.")
    return entry


def style_rules(profile, fonts):
    rules = {key: profile[key] for key in ("framing", "rhythm", "direction", "palette", "background", "ink", "accent")
             if key in profile}
    if profile.get("display") in fonts:
        rules["display"] = profile["display"]
    return rules
