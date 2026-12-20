"""Decode the released files and make contact sheets for visual review.

Run with Python, numpy, OpenCV and Pillow. By default, inspect the entire picker.
"""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import struct

import cv2
import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[4]
ASSETS = ROOT / "packages/hyperframes/assets"
PUBLIC = ROOT / "apps/web/public"

def atoms(data):
    cursor = 0
    while cursor + 8 <= len(data):
        size, kind = struct.unpack_from(">I4s", data, cursor)
        head = 8
        if size == 1:
            size = struct.unpack_from(">Q", data, cursor + 8)[0]
            head = 16
        if size == 0:
            size = len(data) - cursor
        if size < head or cursor + size > len(data):
            raise ValueError("Invalid MP4 atom")
        yield kind, data[cursor + head:cursor + size]
        cursor += size

def track_types(data):
    result = []
    for k, moov in atoms(data):
        if k != b"moov":
            continue
        for k, trak in atoms(moov):
            if k == b"trak":
                for k, mdia in atoms(trak):
                    if k == b"mdia":
                        result.extend(body[8:12] for kind, body in atoms(mdia) if kind == b"hdlr")
    return result

def inspect(profile_id, item):
    clip = PUBLIC / item["clip"].lstrip("/")
    poster = PUBLIC / item["poster"].lstrip("/")
    data = clip.read_bytes()
    assert track_types(data) == [b"vide"], profile_id
    assert hashlib.sha256(data + poster.read_bytes()).hexdigest()[:12] == clip.stem == poster.stem, profile_id
    capture = cv2.VideoCapture(str(clip))
    try:
        assert capture.isOpened(), clip
        assert round(capture.get(cv2.CAP_PROP_FPS), 3) == 30, clip
        assert int(capture.get(cv2.CAP_PROP_FOURCC)).to_bytes(4, "little") in (b"h264", b"avc1"), clip
        image = cv2.imread(str(poster))
        assert image.shape[:2] == (768, 432), poster
        picked = {}
        count = 0
        delta = 0.0
        first = None
        error = None
        while True:
            ok, frame = capture.read()
            if not ok:
                break
            assert frame.shape[:2] == (768, 432), clip
            small = cv2.resize(frame, (96, 171), interpolation=cv2.INTER_AREA)
            if first is None:
                first = small
            delta = max(delta, float(cv2.absdiff(small, first).mean()))
            if count in (6, 72, 139):
                picked[count] = Image.fromarray(cv2.cvtColor(small, cv2.COLOR_BGR2RGB))
            if count == item["frame"]:
                error = float(cv2.absdiff(image, frame).mean())
            count += 1
        assert count == 150 and delta > .32 and error is not None and error < 6, (profile_id, count, delta, error)
        return picked, delta, error
    finally:
        capture.release()

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sheets", type=Path, required=True)
    ap.add_argument("--available", action="store_true")
    args = ap.parse_args()
    args.sheets.mkdir(parents=True, exist_ok=True)
    profiles = json.loads((ASSETS / "luna-profiles.json").read_text(encoding="utf-8"))["profiles"]
    manifest = json.loads((ASSETS / "style-examples.json").read_text(encoding="utf-8"))
    profiles = [p for p in profiles if p.get("sourceId") or p["id"] in ("animation-diagram", "editorial-cutout")]
    if args.available:
        profiles = [p for p in profiles if p["id"] in manifest]
    else:
        assert set(manifest) == {p["id"] for p in profiles}
    cv2.setNumThreads(1)
    worst_error, least_motion = 0., float("inf")
    for i,p in enumerate(profiles):
        frames,delta,error = inspect(p["id"], manifest[p["id"]])
        worst_error = max(worst_error,error)
        least_motion = min(least_motion,delta)
        slot = i % 18
        if slot == 0:
            sheet = Image.new("RGB",(912,1206),"#17252a")
            draw = ImageDraw.Draw(sheet)
        x=slot%3*304+6
        y=slot//3*201+3
        for j,f in enumerate(frames.values()):
            sheet.paste(f,(x+j*96,y))
        draw.text((x,y+175),p["name"],fill="#fff4d9")
        if slot == 17 or i+1 == len(profiles):
            sheet.save(args.sheets / f"scenes-{i//18+1:02}.jpg",quality=90)
    print(f"{len(profiles)} silent H.264 clips, {len(profiles)*150} frames decoded, all 432x768 at 30 fps.")
    print(f"Largest poster/frame mean channel difference {worst_error:.2f}/255, smallest clip motion {least_motion:.2f}/255.")

if __name__ == "__main__":
    main()
