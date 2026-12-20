"""Build the picker media and runtime catalog from the pinned galleries."""
import argparse
import csv
import hashlib
import io
import json
import math
import shutil
import statistics
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image

from upstream import ASSETS, CACHE, DOORLESS, ESTABLISHING_MS, FILMS, LEMO, PUBLIC, REVISIONS, Sources, read_json

ENCODER = ["-an", "-c:v", "libx264", "-threads", "2", "-preset", "fast", "-crf", "18",
           "-pix_fmt", "yuv420p", "-map_metadata", "-1", "-movflags", "+faststart"]
LEMO_PALETTES = {
    "assembly-line-diagram": ["#EAE3D5", "#F4F1E7", "#2E3147", "#DCA771", "#887666"],
    "papercut-red": ["#10142B", "#3B3F6D", "#801723", "#C77C74", "#F5D4A4"],
}


def ffmpeg(*args):
    return ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", *map(str, args)]


def gallery_clip(sources, slug, clip):
    name = f"docs/cards/{slug}.webp"
    path = sources.file(DOORLESS, name)
    frames, durations = [], []
    with Image.open(path) as animation:
        source_count = animation.n_frames
        remaining = ESTABLISHING_MS.get(slug)
        for index in range(source_count):
            animation.seek(index)
            frame = animation.convert("RGB")
            duration = animation.info["duration"]
            if remaining is not None:
                duration = min(remaining, duration)
                remaining -= duration
            frames.append(frame)
            durations.append(duration)
            if remaining == 0:
                break
    tick = math.gcd(*durations)
    total = sum(durations)
    frame_count = total // tick
    poster_frame = frame_count // 2
    width, height = frames[0].size
    args = ffmpeg("-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{width}x{height}", "-framerate", f"1000/{tick}",
                  "-i", "pipe:0", *ENCODER, "-video_track_timescale", 1000, clip)
    cursor = 0
    with subprocess.Popen(args, stdin=subprocess.PIPE) as encoder:
        for frame, duration in zip(frames, durations):
            repetitions = duration // tick
            if cursor <= poster_frame < cursor + repetitions:
                poster = frame
            pixels = frame.tobytes()
            for _ in range(repetitions):
                encoder.stdin.write(pixels)
            cursor += repetitions
        encoder.stdin.close()
        if encoder.wait():
            raise RuntimeError(f"Could not encode {slug}")
    return poster, dict(frame=poster_frame, frameCount=frame_count, durationMs=total, sourceStartMs=0,
                        sourceFrameCount=source_count, sourceDigest=sources.blobs[DOORLESS][name],
                        sourceFile=f"https://github.com/{DOORLESS}/blob/{REVISIONS[DOORLESS]}/{name}")


def film_excerpt(sources, entry, clip):
    source = sources.film(entry)
    scale = "scale=960:540:flags=lanczos"
    subprocess.run(ffmpeg("-ss", entry["start"], "-i", source, "-map", "0:v:0", "-t", 5, "-vf", scale, *ENCODER, clip), check=True)
    time = entry["start"] + entry["frame"] / 24
    # A timestamp a fraction before the selected frame avoids rounding into the following one.
    pixels = subprocess.check_output(ffmpeg("-ss", f"{time - .0001:.6f}", "-i", source, "-map", "0:v:0", "-vf", scale,
                                            "-frames:v", 1, "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", 1, "pipe:1"))
    count = subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=nb_frames",
                                     "-of", "csv=p=0", str(source)], text=True).strip().strip(",")
    return Image.frombytes("RGB", (960, 540), pixels), dict(
        frame=entry["frame"], frameCount=120, durationMs=5000, sourceStartMs=round(entry["start"] * 1000),
        sourceFrameCount=int(count), sourceDigest=entry["sha256"],
        sourceFile=f"https://api.github.com/repos/{LEMO}/releases/assets/{entry['asset']}")


def palette_roles(palette, poster):
    # Upstream palettes include surface, lettering and highlight colors in differing orders.
    colors = {color: tuple(bytes.fromhex(color[1:])) for color in palette}
    swatch = poster.resize((12, 12))
    edge = [swatch.getpixel((x, y)) for x in range(12) for y in (0, 11)]
    field = [statistics.median(c) for c in zip(*edge)]
    ground = min(colors, key=lambda key: sum((x - y) ** 2 for x, y in zip(colors[key], field)))

    def luminance(rgb):
        linear = [(v/255/12.92 if v <= 10 else ((v/255+.055)/1.055)**2.4) for v in rgb]
        return sum(value * weight for value, weight in zip(linear, (.2126, .7152, .0722)))

    def contrast(color):
        a, b = sorted((luminance(colors[ground]), luminance(colors[color])))
        return (b+.05) / (a+.05)

    ink = max(colors, key=contrast)
    accents = [color for color in colors if color not in (ground, ink)]
    accent = max(accents, key=lambda key: (max(colors[key]) - min(colors[key])) * min(contrast(key), 4.5))
    return dict(background=ground, ink=ink, accent=accent)


def build(sources, profile, treatments, temp):
    key = profile["id"]
    clip = temp / (key + ".mp4")
    if key in FILMS:
        entry = FILMS[key]
        repo, slug = LEMO, entry["slug"]
        source = read_json(sources.file(repo, f"styles/{slug}/style.json"))
        title = source["en"]
        palette = LEMO_PALETTES[slug]
        poster, detail = film_excerpt(sources, entry, clip)
    else:
        repo, slug = DOORLESS, profile["sourceId"]
        source = read_json(sources.file(repo, f"styles/{slug}/style.json"))
        if source["id"] != slug:
            raise ValueError(slug)
        title, palette = source["titleEn"], source["palette"]
        poster, detail = gallery_clip(sources, slug, clip)
    row = treatments[slug]
    profile.update(sourceName=title, sourceUrl=f"https://github.com/{repo}/tree/{REVISIONS[repo]}/styles/{slug}",
                   direction=row["direction"], display=row["font"], palette=palette, **palette_roles(palette, poster))
    still = io.BytesIO()
    poster.save(still, format="WEBP", quality=91, method=4)
    poster_data = still.getvalue()
    revision = hashlib.sha256(clip.read_bytes() + poster_data).hexdigest()[:12]
    target = PUBLIC / key
    target.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(clip, target / (revision + ".mp4"))
    (target / (revision + ".webp")).write_bytes(poster_data)
    url = f"/style-examples/{key}/{revision}"
    return key, dict(clip=url+".mp4", poster=url+".webp", description=row["poster"], width=poster.width,
                     height=poster.height, **detail)


def save_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=CACHE)
    parser.add_argument("--jobs", type=int, default=3)
    args = parser.parse_args()
    sources = Sources(args.cache)
    catalog_path = ASSETS / "luna-profiles.json"
    catalog = read_json(catalog_path)
    profiles = [p for p in catalog["profiles"] if p["id"] != "auto"]
    with Path(__file__).with_name("treatments.tsv").open(encoding="utf-8", newline="") as file:
        rows = list(csv.DictReader(file, delimiter="\t"))
    treatments = {row["slug"]: row for row in rows}
    slugs = {p["sourceId"] if p.get("sourceId") else FILMS[p["id"]]["slug"] for p in profiles}
    fonts = {item["family"] for item in read_json(ASSETS / "fonts.json")}
    if len(slugs) != len(rows) or slugs != treatments.keys() or any(row["font"] not in fonts for row in rows):
        raise ValueError("The treatment table must match the source styles and installed fonts")
    with tempfile.TemporaryDirectory() as temp, ThreadPoolExecutor(max_workers=args.jobs) as pool:
        manifest = {}
        for key, record in pool.map(lambda p: build(sources, p, treatments, Path(temp)), profiles):
            manifest[key] = record
            if len(manifest) % 20 == 0:
                print(f"Imported {len(manifest)}/{len(profiles)}", flush=True)
    shutil.copyfile(sources.file(DOORLESS, "LICENSE"), PUBLIC / "DOORLESS-LICENSE.txt")
    license_text = sources.file(LEMO, "LICENSES/CC-BY-4.0.txt").read_text(encoding="utf-8")
    (PUBLIC / "CC-BY-4.0.txt").write_text(license_text.rstrip() + "\n", encoding="utf-8")
    for entry in FILMS.values():
        slug = entry["slug"]
        shutil.copyfile(sources.file(LEMO, f"styles/{slug}/demo/CREDITS"), PUBLIC / (slug + "-CREDITS.txt"))
    catalog["sourceCommit"] = REVISIONS[DOORLESS]
    catalog["sourceRevisions"] = REVISIONS
    save_json(catalog_path, catalog)
    save_json(ASSETS / "style-examples.json", dict(sorted(manifest.items())))
    print(f"Imported {len(manifest)} source examples", flush=True)


if __name__ == "__main__":
    main()
