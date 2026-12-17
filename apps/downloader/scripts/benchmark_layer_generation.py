"""Compare supported Luna effort settings through the configured worker route."""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import math
import os
import statistics
import time
from pathlib import Path

import httpx

from app.errors import JobError
from app.hyperframes.fonts import font_manifest
from app.hyperframes.layer_generation import normalize_layer, prompt_for, slot
from app.hyperframes.layer_prompt import build_scoped_prompt, scoped_layer_fields
from app.hyperframes.layer_stream import output_chunks, records
from app.hyperframes.provider import hyperframe_provider
from app.providers.llm import GenerationSettings, _request


BRIEFS = (
    "A clear explanation of why ice floats. Open with a question, compare ice and water, and end with the answer.",
    "Explain why the sky appears blue. Use three timed beats, a short diagram label, and an ending takeaway.",
    "Explain why metal feels colder than wood at the same room temperature. Compare the materials in two panels.",
    "Explain how a paper airplane glides. Use a title, directional comparison, and a concise conclusion.",
    "Explain why the Moon appears to change shape. Use simple silhouettes, an explanatory callout, and a recap.",
)


def fixture(mode, index, module_catalog=None):
    output = {"width": 1080, "height": 1920, "duration": (10, 15, 30)[index % 3], "fps": 30}
    frames = output["duration"] * output["fps"]
    document = {"version": 1, "output": output, "layers": [], "groups": []}
    fonts = sorted({item["family"] for item in font_manifest()})
    images = ["fixture-image"] if index % 4 == 3 else []
    if mode in ("scene", "modules"):
        request = {"mode": "scene", "prompt": BRIEFS[index % len(BRIEFS)]}
        authored = mode == "scene" and index % 4 == 1
        bases = []
        if authored:
            bases = [normalize_layer({"id": "heading", "kind": "text", "text": "A science question"},
                                     {"id": "heading", "kind": "text", "start": 0, "end": min(120, frames)},
                                     frames, images, fonts, set())]
        if module_catalog:
            from app.hyperframes.layer_modules import module_prompt
            prompt = module_prompt(module_catalog, request, document, images, fonts)
        else:
            prompt = prompt_for(request, document, {}, None, None, bases, images, fonts)
        return document, images, fonts, bases, authored, prompt
    kind = ("text", "shape", "text", "effect", "image")[index % 5]
    title = normalize_layer({"id": "headline", "kind": "text", "text": "A science question"},
                            {"id": "headline", "kind": "text", "start": 15, "end": 140}, frames, images, fonts, set())
    document["layers"].append(title)
    layer_id = "starter" if mode == "change" else "new-layer"
    base = normalize_layer({"id": layer_id, "kind": kind, **({"targetId": "headline"} if kind == "effect" else {})},
                           {"id": layer_id, "kind": kind, "start": 30, "end": 180}, frames, images, fonts, {"headline"})
    if mode == "change":
        document["layers"].append(base)
    instruction = {
        "text": "Use the exact headline 'Why Ice Floats'. Make it centered and slightly smaller.",
        "shape": "Use a pale blue circle at the top right. Keep the layer's starting frame.",
        "image": "Fit the supplied image inside the frame. Make the layer half opaque.",
        "effect": "Use the existing target and make the entrance a soft bounce at 40% intensity.",
    }[kind]
    request = {"mode": mode, "prompt": instruction, "slots": [base],
               **({"expected": base, "targetId": base["id"]} if mode == "change" else {})}
    return document, images, fonts, [base], False, build_scoped_prompt(request, document, images, fonts)


def sample(key, mode, index, effort, catalog=None):
    document, images, fonts, bases, authored, prompt = fixture(mode, index, catalog)
    frames = document["output"]["duration"] * 30
    expected = {base["id"]: slot(base, frames) for base in bases}
    originals = {base["id"]: base for base in bases}
    ready = {}
    first_text = first_layer = first_plan = None
    path = "modules" if catalog else "layers"
    module_plan = False
    configured = GenerationSettings(reasoning_effort=effort)
    url, headers, body = _request(key, prompt, configured)
    body.pop("response_format", None)
    body["stream"] = True
    start = time.monotonic()
    status = "incomplete"

    def timed(response):
        nonlocal first_text
        for chunk in output_chunks(response):
            if first_text is None and chunk.strip():
                first_text = time.monotonic() - start
            yield chunk

    try:
        with httpx.Client(timeout=httpx.Timeout(240, connect=12)) as http:
            with http.stream("POST", url, headers=headers, json=body) as response:
                if response.status_code != 200:
                    return {"mode": mode, "case": index, "effort": effort, "path": path, "status": f"http_{response.status_code}"}
                for event in records(timed(response)):
                    if event.get("type") == "plan" and not expected:
                        if catalog and "modules" in event:
                            from app.hyperframes.layer_modules import expand_module_plan
                            expanded, groups = expand_module_plan(event, catalog, document, 48)
                            document["groups"].extend(groups)
                            document["layers"].extend(item for item in expanded if item["kind"] != "text")
                            originals = {item["id"]: item for item in expanded if item["kind"] == "text"}
                            items = [slot(item, frames) for item in originals.values()]
                            module_plan = True
                        else:
                            items = [slot(item, frames) for item in event["slots"]]
                        expected = {item["id"]: item for item in items}
                        if not 1 <= len(expected) <= 48 or len(expected) != len(items):
                            break
                        first_plan = time.monotonic() - start
                    elif event.get("type") == "layer":
                        raw = event["layer"]
                        layer_id = raw["id"]
                        current = expected[layer_id]
                        base = originals.get(layer_id)
                        targets = {item["id"] for item in [*document["layers"], *expected.values()] if item["kind"] != "effect"}
                        if mode in ("new", "change"):
                            raw = scoped_layer_fields(raw, {**base, "mode": mode, "validTargets": sorted(targets)})
                        if module_plan and (not isinstance(raw.get("text"), str) or not raw["text"].strip()):
                            status = "invalid_content"
                            break
                        ready[layer_id] = normalize_layer(raw, current, frames, images, fonts, targets, base,
                                                          authored=authored or module_plan, new=mode == "new")
                        if first_layer is None and ready[layer_id]["kind"] != "effect":
                            first_layer = time.monotonic() - start
                        if ready.keys() == expected.keys():
                            status = "valid"
                            break
                    elif event.get("type") == "done":
                        break
                    else:
                        status = "invalid_record"
                        break
    except JobError as error:
        status = error.code
    except (ValueError, TypeError, KeyError, httpx.HTTPError):
        status = "invalid_or_interrupted"
    elapsed = time.monotonic() - start
    return {"mode": mode, "case": index, "effort": effort, "path": path, "module_plan": module_plan,
            "status": status, "first_text": first_text,
            "first_plan": first_plan, "first_layer": first_layer if first_layer is not None else elapsed if ready else None,
            "seconds": elapsed, "prompt_bytes": len(prompt.encode("utf-8")), "layers": list(ready.values())}


def summarize(entries):
    groups = {}
    for row in entries:
        groups.setdefault((row["mode"], row["effort"], row["path"]), []).append(row)
    result = []
    for (mode, effort, path), rows in sorted(groups.items()):
        valid = [row for row in rows if row["status"] == "valid"]
        first = sorted(row["first_layer"] for row in valid)
        complete = sorted(row["seconds"] for row in valid)
        result.append({
            "mode": mode, "effort": effort, "path": path, "attempts": len(rows), "valid": len(valid),
            "median_first_layer": statistics.median(first) if first else None,
            "p95_first_layer": first[math.ceil(.95 * len(first)) - 1] if first else None,
            "p95_completion": complete[math.ceil(.95 * len(complete)) - 1] if complete else None,
            "median_completion": statistics.median(complete) if complete else None,
        })
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pairs", type=int, default=30)
    parser.add_argument("--parallel", type=int, choices=(1, 2, 3, 4), default=2)
    parser.add_argument("--modes", nargs="+", choices=("scene", "new", "change", "modules"), default=("scene", "new", "change"))
    parser.add_argument("--catalog", type=Path, help="Compiled catalogs keyed by duration for the modules comparison.")
    args = parser.parse_args()
    if not 1 <= args.pairs <= 100:
        parser.error("Use 1 to 100 pairs per mode.")
    key = hyperframe_provider()
    raw_catalog = args.catalog.read_text(encoding="utf-8") if args.catalog else os.getenv("KLIPMATIC_BENCH_CATALOG")
    catalogs = json.loads(raw_catalog) if raw_catalog else {}
    if "modules" in args.modes and not all(key in catalogs for key in ("10", "15", "30")):
        parser.error("The modular comparison requires catalogs for 10, 15 and 30 seconds.")

    def pair(work):
        mode, index = work
        if mode == "modules":
            catalog = catalogs[str((10, 15, 30)[index % 3])]
            return [sample(key, mode, index, "medium", choice) for choice in ((None, catalog) if index % 2 == 0 else (catalog, None))]
        candidate = "medium" if mode == "scene" else "low"
        order = ("max", candidate) if index % 2 == 0 else (candidate, "max")
        return [sample(key, mode, index, effort) for effort in order]

    entries = []
    work = [(mode, index) for index in range(args.pairs) for mode in args.modes]
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.parallel) as executor:
        for pair_entries in executor.map(pair, work):
            entries.extend(pair_entries)
            for entry in pair_entries:
                print(json.dumps(entry, ensure_ascii=True), flush=True)
    print(json.dumps({"summary": summarize(entries)}), flush=True)


if __name__ == "__main__":
    main()
