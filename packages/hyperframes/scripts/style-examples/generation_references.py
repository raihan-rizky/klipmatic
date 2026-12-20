"""Build small chronological contact sheets for Luna from the exact clips served in the picker."""
import argparse
import json
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image
import cv2
import numpy as np

from upstream import ASSETS, CACHE, DOORLESS, PUBLIC, Sources, read_json

# The source projection/medium, including 2D films which use Three vector math.
VECTOR = set("""
algorithm-manim-canvas ancient-civ-mapboard bazbattles-war-parchment border-microcartography
casually-minimal-doodle cgpgrey-stick-logic clean-vector-explainer dayone-docu-essay
desktop-stickman-studio domain-knowledge-poster eastory-frontline-map empire-rank-timeline
engineering-force-diagram flotilla-track-diagram geohistory-map-chronicle illustrated-civilization-story
infographics-flat-motion metro-line-growth military-toe-cards mindset-minimal-ink oversimplified-history-stage
pharma-moa-whiteboard polity-year-morph polymatter-vector-econ quote-highlighter-reel receipt-expose-scroll
rise-fall-map-essay satire-punch-explainer schooloflife-vintage-collage stat-chart-race stick-qa-history
structural-load-sketch swiss-kinetic teded-editorial-cutout token-senate-diagram
kinetic-stomp-drums kurzgesagt-cosmos kinetic-data-poster
""".split())


def film_characteristics(clip, indices, duration):
    stamps = json.loads(subprocess.check_output([
        "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_frames", "-show_entries",
        "frame=best_effort_timestamp_time", "-of", "json", str(clip),
    ]))["frames"]
    ms = [round(float(frame["best_effort_timestamp_time"]) * 1000) for frame in stamps]
    raw = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(clip), "-vf", "scale=96:54",
                                   "-fps_mode", "passthrough", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
    frames = np.frombuffer(raw, np.uint8).reshape(-1, 54, 96, 3)
    if len(frames) != len(ms):
        raise ValueError(f"Reference timing lost frames for {clip.name}")
    luminance = np.stack([cv2.cvtColor(frame, cv2.COLOR_RGB2GRAY) for frame in frames])
    delta = np.max(np.abs(np.diff(frames.astype(np.int16), axis=0)), axis=-1)
    active = (delta > 14).mean(axis=(1, 2))
    # A gallery reel can cut between completely different sets. A second row follows
    # a single action so that gestures, camera travel and holds are visible in order.
    histograms = [cv2.normalize(cv2.calcHist([frame], [0, 1, 2], None, [8, 8, 8], [0, 256]*3),
                                None, norm_type=cv2.NORM_L1) for frame in frames]
    cuts = np.array([cv2.compareHist(a, b, cv2.HISTCMP_BHATTACHARYYA)
                     for a, b in zip(histograms, histograms[1:])])
    windows = []
    for stride in range(1, max(2, round(175 / max(1, np.median(np.diff(ms))))) + 1):
        span = (len(indices)-1)*stride
        for start in range(len(ms)-span):
            end = start + span
            # Prefer continuous moving detail to either a jump cut or five identical frames.
            disjoint = int((cuts[start:end] > .34).sum())
            movement = float(np.sqrt(active[start:end]).mean())
            score = (disjoint, -(movement - .4*cuts[start:end].mean()) * (1 + .16*(stride-1)), start)
            windows.append((score, list(range(start, end+1, stride))))
    motion = min(windows)[1]
    # Integrate over presentation time. Some cards preserve long holds as a single WebP frame.
    spans = np.diff(ms)
    phases = []
    for quarter in range(4):
        overlap = np.maximum(0, np.minimum(ms[1:], duration*(quarter+1)/4) - np.maximum(ms[:-1], duration*quarter/4))
        phases.append(round(float(np.dot(active, overlap) / (duration/4)), 3))
    representative = frames[indices]
    grey = luminance[indices]
    lo, hi = np.percentile(grey, [18, 86])
    lit = representative[grey >= hi].mean(axis=0)
    shade = representative[grey <= lo].mean(axis=0)
    def hexcolor(rgb):
        return "#" + "".join(f"{round(float(channel)):02x}" for channel in rgb)
    return {"durationMs": duration, "frameTimesMs": [ms[i] for i in indices],
            "motionFrameIndices": motion, "motionTimesMs": [ms[i] for i in motion],
            "medianFrameMs": round(float(np.median(spans))), "movingAreaByQuarter": phases,
            "lighting": {"key": hexcolor(.64*255+.36*lit), "fill": hexcolor(.68*255+.32*shade),
                         "ambient": round(float(np.clip(.62-(hi-lo)/620,.24,.58)), 3)}}

MIXED = set("""
ai-risk-creature-fable coldfusion-empire empire-territory-timelapse epichistory-3d-campaign
finance-diorama-3d geo-puzzle-diagram kento-bento-blueprint macro-cycle-clock nation-animated-chronicle
ops-room-track pareto-80-20-lever ponzi-pyramid-collapse rich-vs-broke-cashflow
siege-fortress-diagram sports-telestrator sunnyv2-rise-fall system-arch-iso wealth-compounding
""".split())


def main(cache):
    sources = Sources(cache)
    destination = ASSETS / "generation-references"
    destination.mkdir(exist_ok=True)
    for notice in ("DOORLESS-LICENSE.txt", "CC-BY-4.0.txt", "FLUENT-LICENSE.txt",
                   "assembly-line-diagram-CREDITS.txt", "papercut-red-CREDITS.txt"):
        shutil.copyfile(PUBLIC / notice, destination / notice)
    examples = read_json(ASSETS / "style-examples.json")

    def build(entry):
        key, item = entry
        source = key.removeprefix("doorless-")
        if key.startswith("doorless-"):
            metadata = read_json(sources.file(DOORLESS, f"styles/{source}/style.json"))
            techniques = metadata["tech"]
            medium = "mixed" if source in MIXED else "vector" if source in VECTOR else "volume"
        else:
            medium = "vector"
            techniques = (["Ink contours on warm paper", "Interconnected illustrated stations", "Travel along the process"]
                          if key == "animation-diagram" else
                          ["Pierced red paper silhouettes", "Indigo layers and warm transmitted light", "Multiplane parallax"])
        count = item["frameCount"]
        indices = sorted({0, count // 3, 2 * count // 3, count - 1, item["frame"]})
        clip = PUBLIC.parent / item["clip"].lstrip("/")
        timing = film_characteristics(clip, indices, item["durationMs"])
        ordered = indices + timing["motionFrameIndices"]
        unique = sorted(set(ordered))
        select = "+".join(f"eq(n\\,{n})" for n in unique)
        width, height = 256, round(256 * item["height"] / item["width"])
        data = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(clip), "-vf",
                                      f"select='{select}',scale={width}:{height}", "-fps_mode", "passthrough",
                                      "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
        frames = np.frombuffer(data, np.uint8).reshape(len(unique), height, width, 3)
        rows = np.vstack([np.hstack([frames[unique.index(n)] for n in row]) for row in (indices, timing["motionFrameIndices"])])
        # Keep fine colored linework and paper edges in saturated frames.
        Image.fromarray(rows).save(destination / f"{key}.jpg", quality=90, subsampling=0, optimize=True)
        technique = " ".join(techniques).lower()
        surface = ("paper" if any(t in technique for t in ("paper", "parchment", "newsprint")) else
                   "ink" if any(t in technique for t in ("ink", "engraving", "chalk", "print grain")) else "flat")
        projection = "orthographic" if any(t in technique for t in ("orthographic", "axonometric", "isometric")) else "perspective"
        return key, {"sourceDigest": item["sourceDigest"], "medium": medium, "techniques": techniques, "projection": projection,
                     "frameIndices": indices, "description": item["description"], "surface": surface,
                     **timing}

    with ThreadPoolExecutor(max_workers=4) as pool:
        catalog = dict(pool.map(build, sorted(examples.items())))
    (destination / "index.json").write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", type=Path, default=CACHE)
    main(parser.parse_args().cache)
