from __future__ import annotations

import re
from collections.abc import Collection

from app.errors import JobError
from app.hyperframes.action_direction import MOTION_STYLE_DIRECTION, VisualDirectionError, bring_action_forward, normalize_visual
from app.hyperframes.motion_tracks import motion_parts, motion_shots


SCENE_ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}\Z")
HEX_COLOR = re.compile(r"#[0-9a-fA-F]{6}\Z")
DEFAULT_FADE_FRAMES = 9
MIN_SCENE_FRAMES = 45


def invalid_storyboard(detail: str):
    raise JobError("COMPOSITION_INVALID", f"Luna's storyboard {detail}", terminal=True)


def contrast_ratio(first: str, second: str) -> float:
    def luminance(color: str) -> float:
        rgb = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        linear = [value / 12.92 if value <= .04045 else ((value + .055) / 1.055) ** 2.4 for value in rgb]
        return sum(value * weight for value, weight in zip(linear, (.2126, .7152, .0722)))

    dark, light = sorted((luminance(first), luminance(second)))
    return (light + .05) / (dark + .05)


def readable_color(background: str, preferred: str | None = None) -> str:
    if preferred and contrast_ratio(background, preferred) >= 4.5:
        return preferred
    return max(("#1a1715", "#fffaf3", "#000000", "#ffffff"), key=lambda color: contrast_ratio(color, background))


def color(value, default: str) -> str:
    return value.lower() if isinstance(value, str) and HEX_COLOR.fullmatch(value) else default


def fits_text_limit(value, limit: int) -> bool:
    if not isinstance(value, str):
        return False
    try:
        return len(value.encode("utf-16-le")) <= limit * 2
    except UnicodeEncodeError:
        return False


def distribute_frames(weights: list[int], total: int) -> list[int]:
    free = total - len(weights) * MIN_SCENE_FRAMES
    units = sum(weights)
    previous = used = 0
    durations = []
    for weight in weights:
        used += weight
        boundary = free * used // units
        durations.append(MIN_SCENE_FRAMES + boundary - previous)
        previous = boundary
    return durations


def scene_slots(beat: dict, output: dict, style_effect: dict | None, starter: dict | None) -> list[dict]:
    group = beat["group"]
    width, height = output["width"], output["height"]
    portrait = height > width
    left, right, top, bottom = (72, 960, 360, 1420) if portrait else (.06 * width, .94 * width, .06 * height, .94 * height)
    area_width, area_height = right - left, bottom - top
    foreground, background, accent = (beat[key] for key in ("foreground", "background", "accent"))
    start, end = group["start"], group["end"]
    slots = []

    def add(suffix, kind, name, x, y, w, h, **properties):
        layer = {
            "id": f"{group['id']}-{suffix}", "kind": kind, "name": name, "groupId": group["id"],
            "start": start, "end": end, "x": x / width, "y": y / height, "width": w / width, "height": h / height,
            "hidden": False, "opacity": 1, **properties,
        }
        slots.append(layer)
        return layer

    add("background", "background", "Background", 0, 0, width, height, color=background)
    if beat.get("visual"):
        motion_style = beat["visual"].get("motionStyle")
        caption_ink = "#172d36" if motion_style == "animation-diagram" else "#fff6e5"
        if motion_style:
            for suffix, name, part in motion_parts(beat["visual"], group["id"]):
                add(suffix, "motion", name, 0, 0, width, height, part=part)
        else:
            add("visual", "action", "2D action", 0, 0, width, height, visual=beat["visual"])
        opening_lead, beat_lead = (21, 11) if motion_style else (12, 7)
        caption_start = start + min(opening_lead if start == 0 else beat_lead, (end - start) // 4)
        caption_top = (.668 if portrait else .808) * height
        caption_height = bottom - caption_top
        headline_height = caption_height * (.54 if beat["hasBody"] else 1)
        add("title", "text", "Caption", left, caption_top, area_width, headline_height, start=caption_start,
            text="", font="Inter", weight=700 if motion_style else 900,
            size=(.056 if motion_style else .066) if portrait else .051, color=caption_ink, align="center")
        if beat["hasBody"]:
            extra_top = caption_top + headline_height + height * .006
            add("body", "text", "Supporting caption", left, extra_top, area_width, bottom - extra_top,
                start=caption_start, text="", font="Inter", weight=700, size=.038, color=caption_ink, align="center")
        return slots
    if style_effect and style_effect["effect"] == "grain":
        add("grain", "effect", "Film grain", 0, 0, width, height, effect="grain", targetId=None,
            intensity=style_effect["intensity"])
    role, layout = beat["role"], beat["layout"]
    text_left, text_width = left, area_width
    title_y = top + area_height * .10
    title_h = area_height * .53
    body_y = title_y + title_h + 50
    title_size = .135 if portrait else .147
    body_size = .054 if portrait else .050
    align = "left"

    if layout == "image":
        if portrait:
            add("image", "image", "Image", left, top, area_width, area_height * .40, assetId=beat["imageId"], fit="cover")
            title_y, title_h, title_size = top + area_height * .45, area_height * .29, .087
        else:
            add("image", "image", "Image", left + area_width * .52, top, area_width * .48, area_height, assetId=beat["imageId"], fit="cover")
            text_width, title_size = area_width * .46, .105
        body_y = title_y + title_h + 34
    elif layout == "steps":
        number_color = readable_color(background, accent)
        add("step", "text", "Step number", left, top, text_width, area_height * .15,
            text=f"{beat['step']:02}", font="JetBrains Mono", weight=700, size=.073, color=number_color, align="left")
        # The ruled step number carries context while the title remains the largest element.
        add("rule", "shape", "Step rule", left, top + area_height * .18, text_width, 11, shape="rectangle", color=accent)
        title_y, title_h, title_size = top + area_height * .26, area_height * .48, .116
        body_y = title_y + title_h + 34
    else:
        if role == "closing" or layout == "focus":
            align = "center"
        accent_width = area_width * (.14 if align == "center" else .21)
        marker_left = left + (area_width - accent_width) / 2 if align == "center" else left
        marker_y = title_y + title_h + 18 if beat["hasBody"] else top + area_height * .06
        add("rule", "shape", "Accent rule", marker_left, marker_y, accent_width, 11,
            shape="rectangle", color=readable_color(background, accent) if layout == "focus" else accent)

    if not beat["hasBody"]:
        title_h = bottom - title_y
    title_font = starter["display"] if starter else "Inter"
    title_weight = starter["weight"] if starter else 900
    title = add("title", "text", "Headline", text_left, title_y, text_width, title_h, text="",
                font=title_font, weight=title_weight, size=title_size, color=foreground, align=align)
    if beat["hasBody"]:
        add("body", "text", "Supporting text", text_left, body_y, text_width, bottom - body_y, text="",
            font="Inter", weight=400, size=body_size, color=foreground, align=align)

    if style_effect and style_effect["effect"] != "grain":
        add("motion", "effect", "Scene motion", 0, 0, width, height, effect=style_effect["effect"],
            targetId=title["id"], intensity=style_effect["intensity"], end=min(end, start + 18))
    elif beat["motion"] != "hold" and (role != "opening" or layout == "image"):
        reveal = beat["motion"] == "reveal"
        target = f"{group['id']}-image" if layout == "image" else title["id"]
        add("motion", "effect", "Subject reveal" if reveal else "Subject emphasis", 0, 0, width, height,
            effect="wipe" if reveal else "snap", targetId=target, intensity=.88 if reveal else .38,
            end=start + min(12, end - start - 30))
    return slots


def plan_storyboard(event: dict, output: dict, image_ids: Collection[str], *, style_effect: dict | None = None,
                    starter: dict | None = None, require_action: bool = False, motion_style: str | None = None) -> dict:
    if motion_style is not None and motion_style not in MOTION_STYLE_DIRECTION:
        invalid_storyboard("has an unsupported motion style.")
    source = event.get("scenes")
    total = output["duration"] * output["fps"]
    if not isinstance(source, list) or not 1 <= len(source) <= min(6, total // MIN_SCENE_FRAMES):
        invalid_storyboard("must contain between one and six scenes.")
    scenes = []
    seen = set()
    step = 0
    for index, item in enumerate(source):
        if not isinstance(item, dict):
            invalid_storyboard("contains an invalid scene.")
        scene_id, name = item.get("id"), item.get("name")
        if not isinstance(scene_id, str) or not SCENE_ID.fullmatch(scene_id) or not fits_text_limit(name, 80) or not name.strip():
            invalid_storyboard("needs a short ID and name for each scene.")
        if scene_id in seen:
            invalid_storyboard("contains a duplicate scene ID.")
        seen.add(scene_id)
        units = item.get("readingUnits")
        if type(units) is not int or not 1 <= units <= 180 or type(item.get("hasBody")) is not bool:
            invalid_storyboard("needs a reading estimate and body flag for each scene.")
        role = item.get("role")
        if (role == "opening" and index != 0) or (role == "closing" and index != len(source) - 1) or role not in ("opening", "beat", "closing"):
            role = "beat"
        image_id = item.get("imageId")
        layout = item.get("layout")
        visual = normalize_visual(item["visual"]) if item.get("visual") is not None else None
        if (require_action or motion_style) and visual is None:
            raise VisualDirectionError(f"is missing from scene {scene_id}.")
        if motion_style and visual:
            visual["motionStyle"] = motion_style
        if layout == "image" and (not isinstance(image_id, str) or image_id not in image_ids):
            layout = "statement"
        if layout not in ("steps", "statement", "image", "focus"):
            layout = "statement"
        if layout == "steps":
            step += 1
        palette = item.get("palette") if isinstance(item.get("palette"), dict) else {}
        starter_palette = starter.get("palette", []) if starter else []
        bg_default = color(starter_palette[0], "#f6eee4") if starter_palette else ("#242722" if role == "closing" else "#f6eee4")
        accent_default = color(starter_palette[-1], "#bc481f") if starter_palette else "#bc481f"
        background = color(palette.get("background"), bg_default)
        accent = color(palette.get("accent"), accent_default)
        if layout == "focus":
            background = accent
        scenes.append({
            "id": scene_id, "name": name.strip(), "role": role, "layout": layout, "readingUnits": units,
            "hasBody": item["hasBody"], "imageId": image_id if layout == "image" else None, "step": step,
            "foreground": readable_color(background, color(palette.get("foreground"), "#201e1a")),
            "background": background, "accent": accent,
            "motion": item.get("motion") if item.get("motion") in ("reveal", "emphasize") else "hold",
            **({"visual": visual, "cutIn": item.get("cutIn")} if visual else {}),
        })

    # Break up repeated typographic beats with one accent-led emphasis in Auto.
    if not starter and len(scenes) >= 4 and all(beat["layout"] == "statement" and not beat.get("visual") for beat in scenes):
        middle = scenes[len(scenes) // 2]
        if middle["role"] == "beat":
            middle.update(layout="focus", background=middle["accent"], foreground=readable_color(middle["accent"]))

    # A motion preset times the action beats independently of caption length.
    weights = [1 if motion_style else item["readingUnits"] for item in scenes]
    durations = distribute_frames(weights, total)
    if scenes[0].get("visual") and len(scenes) > 1 and durations[0] > 3 * output["fps"]:
        opening = 3 * output["fps"]
        durations = [opening, *distribute_frames(weights[1:], total - opening)]
    start = 0
    transitions = []
    for index, (beat, duration) in enumerate(zip(scenes, durations)):
        beat["group"] = {"id": f"scene-{beat['id']}", "name": beat["name"], "styleId": "auto-scene", "scene": True,
                         "start": start, "end": start + duration, "presentation": "grouped", "x": 0, "y": 0,
                         "scale": 1, "opacity": 1, "hidden": False}
        if not index and beat.get("visual"):
            bring_action_forward(beat["visual"], duration, output["fps"])
        if motion_style:
            beat["group"].update(motionShots=motion_shots(beat["visual"], duration, output["fps"], not index),
                                 presentation="separate")
        # Styled scenes cut on the action. The boundary remains editable in the timeline.
        if index and not motion_style and beat.get("visual") and beat.get("cutIn") in ("wipe", "fade-through-color"):
            transitions.append({"fromGroupId": scenes[index - 1]["group"]["id"], "toGroupId": beat["group"]["id"],
                                "style": beat["cutIn"], "durationFrames": DEFAULT_FADE_FRAMES})
        elif index and not beat.get("visual") and not scenes[index - 1].get("visual") and (scenes[index - 1]["role"] == "opening" or beat["role"] == "closing"):
            transitions.append({"fromGroupId": scenes[index - 1]["group"]["id"], "toGroupId": beat["group"]["id"],
                                "style": "fade-through-color", "durationFrames": DEFAULT_FADE_FRAMES})
        beat["slots"] = scene_slots(beat, output, style_effect, starter)
        start += duration

    cut_groups = [group_id for cut in transitions for group_id in (cut["fromGroupId"], cut["toGroupId"])]
    for beat, duration in zip(scenes, durations):
        covered = cut_groups.count(beat["group"]["id"]) * 5
        motion_frames = max((layer["end"] - layer["start"] for layer in beat["slots"] if layer["kind"] == "effect" and
                             layer["effect"] != "grain"), default=0)
        caption_delay = max((layer["start"] - beat["group"]["start"] for layer in beat["slots"] if layer["kind"] == "text"), default=0)
        beat["maxReadingUnits"] = max(3, (duration - covered - motion_frames - caption_delay) * 3 // output["fps"])
    ids = [part["id"] for beat in scenes for part in [beat["group"], *beat["slots"]]]
    if len(ids) != len(set(ids)):
        invalid_storyboard("contains a duplicate scene or layer ID.")
    return {"scenes": scenes, "transitions": transitions}


def reading_units(text: str) -> int:
    # Space-delimited words plus a conservative estimate for scripts without spaces.
    return sum(max(1, (len(token) + 1) // 2) if any("\u3040" <= char <= "\u9fff" for char in token) else 1
               for token in re.findall(r"\w+(?:[-‐‑’']\w+)*", text, re.UNICODE))


def compile_storyboard_scene(planned: dict, event: dict) -> list[dict]:
    if planned.get("hasCaption") is False:
        return planned["slots"]
    content = {}
    reference_heading = planned.get("captionAsHeading")
    min_heading_size = .048 if planned.get("visual") or planned.get("authoredIds") else .058
    fields = [("headline", "shortHeadline", "headlineVerbatim", "title", .085 if reference_heading else min_heading_size)]
    if planned["hasBody"]:
        fields.append(("body", "shortBody", "bodyVerbatim", "body", .034))
    remaining = planned["maxReadingUnits"]
    for field, shorter, exact, suffix, min_size in fields:
        literal = planned.get("titleQuote") if field == "headline" else None
        wording = literal if literal is not None else event.get(field)
        if not fits_text_limit(wording, 1200) or not wording.strip():
            invalid_storyboard(f"needs valid {field} copy for {planned['id']}.")
        budget = max(1, min(reading_units(wording), remaining - int(field == "headline" and planned["hasBody"]))) if field == "headline" else remaining
        remaining -= budget
        alternate = event.get(shorter)
        fit = {"minSize": min_size, "maxReadingUnits": budget, "verbatim": literal is not None or event.get(exact) is True}
        if field == "headline":
            if literal is not None:
                fit["preserveWhole"] = True
            fit["verticalAlign"] = "bottom" if planned["hasBody"] else "center"
            if planned.get("authoredIds") and planned["slots"][0]["kind"] == "background" and not reference_heading:
                fit["backingColor"] = planned["slots"][0]["color"]
        if not fit["verbatim"] and fits_text_limit(alternate, 1200) and alternate.strip():
            fit["alternate"] = alternate.strip()
        slot_id = f"{planned['group']['id']}-{suffix}"
        if field == "headline":
            slot_id = planned.get("titleLayerId", slot_id)
        content[slot_id] = {"text": wording, "textFit": fit}
    return [{**layer, **content.get(layer["id"], {})} for layer in planned["slots"]]
