"""Compare the shipped H.264 pictures, timestamps and posters to the verified source media."""
import argparse
import bisect
import hashlib
import json
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

from upstream import ASSETS, CACHE, DOORLESS, ESTABLISHING_MS, FILMS, PUBLIC, Sources, read_json


def capture(path):
    video = cv2.VideoCapture(str(path), cv2.CAP_FFMPEG, [cv2.CAP_PROP_N_THREADS, 1])
    assert video.isOpened(), path
    return video


def inspect(sources, profile, item, generation):
    key = profile["id"]
    clip = PUBLIC.parent / item["clip"].lstrip("/")
    poster = PUBLIC.parent / item["poster"].lstrip("/")
    assert hashlib.sha256(clip.read_bytes() + poster.read_bytes()).hexdigest()[:12] == clip.stem == poster.stem, key
    probe = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries",
        "stream=codec_name,width,height,duration:frame=best_effort_timestamp_time", "-of", "json", str(clip)]))
    stream, = probe["streams"]
    assert stream["codec_name"] == "h264", key
    dimensions = (stream["width"], stream["height"])
    assert dimensions == (item["width"], item["height"]), key
    pts = [float(frame["best_effort_timestamp_time"]) * 1000 for frame in probe["frames"]]
    assert pts[0] == 0 and len(pts) == item["frameCount"] and 0 <= item["frame"] < len(pts), key
    movie = None
    if key in FILMS:
        film = FILMS[key]
        assert item["sourceDigest"] == film["sha256"] and item["sourceStartMs"] == film["start"] * 1000, key
        original = sources.film(film)
        info = capture(original)
        fps = info.get(cv2.CAP_PROP_FPS)
        count = info.get(cv2.CAP_PROP_FRAME_COUNT)
        info.release()
        assert dimensions == (960, 540) and len(pts) == 5 * fps == 120, key
        assert count == item["sourceFrameCount"], key
        start = round(film["start"] * fps)
        # Decode by absolute source frame; use the reference scaler before measuring encoder loss.
        filters = f"trim=start_frame={start}:end_frame={start + len(pts)},setpts=PTS-STARTPTS,scale=960:540:flags=lanczos,format=yuv420p"
        movie = subprocess.Popen(["ffmpeg", "-v", "error", "-i", str(original), "-map", "0:v:0", "-an",
                                  "-vf", filters, "-f", "rawvideo", "-pix_fmt", "bgr24", "-threads", "1", "pipe:1"],
                                 stdout=subprocess.PIPE)
        assert all(abs(t - i * 1000 / fps) < .02 for i, t in enumerate(pts)), key
        end_ms = 5000
    else:
        slug = profile["sourceId"]
        name = f"docs/cards/{slug}.webp"
        assert item["sourceDigest"] == sources.blobs[DOORLESS][name] and item["sourceStartMs"] == 0, key
        frames, starts, elapsed = [], [], 0
        with Image.open(sources.file(DOORLESS, name)) as source:
            assert dimensions == source.size and item["sourceFrameCount"] == source.n_frames, key
            for index in range(source.n_frames):
                source.seek(index)
                frames.append(cv2.cvtColor(np.asarray(source.convert("RGB")), cv2.COLOR_RGB2BGR))
                starts.append(elapsed)
                elapsed += source.info["duration"]
        end_ms = ESTABLISHING_MS.get(slug, elapsed)
        assert set(start for start in starts if start < end_ms) <= set(round(t, 3) for t in pts), key
    assert abs(float(stream["duration"]) * 1000 - end_ms) < 1 and end_ms == item["durationMs"], key
    assert all(a < b for a, b in zip(pts, pts[1:])) and pts[-1] < end_ms, key

    output = capture(clip)
    still = cv2.imread(str(poster))
    tiles = cv2.imread(str(ASSETS / "generation-references" / (key + ".jpg")))
    tile_w, tile_h = 256, round(256 * item["height"] / item["width"])
    columns = len(generation["frameIndices"])
    assert generation["sourceDigest"] == item["sourceDigest"], key
    assert tiles is not None and tiles.shape[:2] == (2*tile_h, columns*tile_w), key
    sampled = {}
    for row, (frames_field, times_field) in enumerate([("frameIndices", "frameTimesMs"), ("motionFrameIndices", "motionTimesMs")]):
        indices = generation[frames_field]
        assert sorted(set(indices)) == indices and len(indices) == columns, key
        assert [round(pts[i]) for i in indices] == generation[times_field], key
        for col, i in enumerate(indices):
            crop = tiles[row*tile_h:(row+1)*tile_h, col*tile_w:(col+1)*tile_w]
            sampled.setdefault(i, []).append(cv2.resize(crop, (96,54), interpolation=cv2.INTER_AREA))
    assert still is not None and still.shape[:2][::-1] == dimensions, key
    samples, worst = [], 0
    try:
        for index, t in enumerate(pts):
            ok, picture = output.read()
            assert ok, (key, index)
            if movie:
                data = movie.stdout.read(picture.size)
                assert len(data) == picture.size, (key, index)
                reference = np.frombuffer(data, dtype=np.uint8).reshape(picture.shape)
            else:
                reference = frames[bisect.bisect_right(starts, round(t, 3)) - 1]
            difference = cv2.absdiff(reference, picture)
            error = float(difference.mean())
            # Also compare at viewing size to distinguish compression noise from changed framing or overlays.
            layout_error = cv2.absdiff(cv2.resize(reference, (96, 54), interpolation=cv2.INTER_AREA),
                                       cv2.resize(picture, (96, 54), interpolation=cv2.INTER_AREA)).mean()
            assert error < 6 and layout_error < 3.5, (key, index, error, layout_error)
            for tile in sampled.get(index, []):
                actual = cv2.resize(picture, (96,54), interpolation=cv2.INTER_AREA)
                assert cv2.absdiff(tile, actual).mean() < 4, (key, "generation reference", index)
            worst = max(worst, error)
            if index == item["frame"]:
                assert cv2.absdiff(still, reference).mean() < 6, (key, "poster", index)
            if index in (0, item["frame"], len(pts)-1):
                rgb = cv2.cvtColor(cv2.resize(picture, (160, 90), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB)
                samples.append(Image.fromarray(rgb))
        assert not output.read()[0], key
        if movie:
            assert not movie.stdout.read(1) and movie.wait() == 0, key
    finally:
        output.release()
        if movie:
            movie.stdout.close()
            if movie.poll() is None:
                movie.kill()
                movie.wait()
    return key, samples, worst, len(pts)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=CACHE)
    parser.add_argument("--jobs", type=int, default=3)
    parser.add_argument("--sheets", type=Path)
    args = parser.parse_args()
    cv2.setNumThreads(1)
    sources = Sources(args.cache)
    manifest = read_json(ASSETS / "style-examples.json")
    generation = read_json(ASSETS / "generation-references/index.json")
    profiles = [p for p in read_json(ASSETS / "luna-profiles.json")["profiles"] if p["id"] != "auto"]
    assert {p["id"] for p in profiles} == manifest.keys() == generation.keys() and len(profiles) == 134
    with ThreadPoolExecutor(max_workers=args.jobs) as pool:
        results = list(pool.map(lambda p: inspect(sources, p, manifest[p["id"]], generation[p["id"]]), profiles))
    if args.sheets:
        args.sheets.mkdir(parents=True, exist_ok=True)
        for first in range(0, len(results), 16):
            block = results[first:first+16]
            sheet = Image.new("RGB", (960, ((len(block)+1)//2)*112), "#20242b")
            draw = ImageDraw.Draw(sheet)
            for i, (key, samples, _, _) in enumerate(block):
                x, y = i % 2 * 480, i // 2 * 112
                for j, frame in enumerate(samples):
                    sheet.paste(frame, (x+j*160, y))
                draw.text((x+3, y+92), key, fill="white")
            sheet.save(args.sheets / f"styles-{first+1:03}.jpg", quality=88)
    print(f"Verified {len(results)} matched sources, posters and generation filmstrips, {sum(row[3] for row in results)} timed frames; "
          f"maximum mean channel error {max(row[2] for row in results):.2f}/255.")


if __name__ == "__main__":
    main()
