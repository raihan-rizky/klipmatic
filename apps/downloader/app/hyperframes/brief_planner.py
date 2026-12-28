from __future__ import annotations

import json
import re
import unicodedata

from app.hyperframes.action_direction import VisualDirectionError
from app.hyperframes.brief_art import element, fail, identifier, label, motion_intervals, scalar
from app.hyperframes.brief_profiles import profile_for, style_rules
from app.hyperframes.coupled_motion import MOTION_PROTOCOL, resolve_drives
from app.hyperframes.fonts import font_manifest
from app.hyperframes.mechanism_art import expand_mechanism
from app.hyperframes.recurring_art import carry_pose, expand_instances, expand_scene_instances
from app.hyperframes import reference_style, swiss_grid
from app.hyperframes.scene_direction import SCENE_DIRECTION, SUBTITLE_ANIMATIONS, graphic_layer, scene_camera
from app.hyperframes.motion_graphics import motion_graphics_guidance
from app.hyperframes.storyboard import MIN_SCENE_FRAMES, color, distribute_frames, readable_color
from app.hyperframes.title_layout import title_region


MAX_TRACKS = 48

# A complete, contiguous schedule is authoritative. Ordinary number ranges in
# prose (ages, quantities, etc.) do not describe a scene boundary.
_SECONDS = r"(?:detik|seconds?|secs?|s)"
_RANGE = r"(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)"
_SCENE_RANGE = re.compile(rf"(?<![\w.])(?:(?P<prefix>{_SECONDS})\s+)?{_RANGE}(?:\s*(?P<suffix>{_SECONDS})\b)?(?![\w.]\d)", re.I)
_QUOTE = re.compile(r'''"([^"]+)"|“([^”]+)”|(?<!\w)‘((?:[^’]|(?<=\w)’(?=\w))+)’(?!\w)|(?<!\w)'((?:[^']|(?<=\w)'(?=\w))+)'(?!\w)''')
_OTHER_RANGE_PREFIX = re.compile(r"\b(?:ages?|usia|umur|harga|rp|idr)\s*$", re.I)
_OTHER_RANGE_UNIT = re.compile(r"\s*(?:%|(?:years?|tahun|rupiah|kg|km|orang|buah|pieces|items)\b)", re.I)
_NO_TEXT = re.compile(r"\b(?:tanpa teks|no text)\b", re.I)
_STILL_TEXT = re.compile(r"\b(?:teks diam|teks statis|still text|static text)\b", re.I)
_TITLE_CUE = r"\b(?:judul|tulisan|teks|title|headline|caption)\s*[:=]?\s*"
_TIME_LINK = re.compile(r"\s+(?:pada|dari|selama|from|at|for)$", re.I)
_SHOT_INDEX = {
    "awal": 0, "pembuka": 0, "pertama": 0, "opening": 0, "first": 0,
    "kedua": 1, "second": 1, "ketiga": 2, "third": 2, "keempat": 3, "fourth": 3,
    "kelima": 4, "fifth": 4, "keenam": 5, "sixth": 5,
    "akhir": -1, "terakhir": -1, "penutup": -1, "last": -1, "closing": -1,
}
_LOCAL_SHOT = re.compile(r"\b(?:shot|scene|adegan)\s+([1-6])\b|\b(" + "|".join(_SHOT_INDEX) + r")\b", re.I)


def scene_schedule(prompt, output):
    unquoted = _QUOTE.sub(lambda m: " " * len(m[0]), prompt)
    matches = list(_SCENE_RANGE.finditer(unquoted))
    explicit = [m for m in matches if m["prefix"] or m["suffix"]]
    if not explicit:
        return []
    for candidates in (explicit, matches):
        schedule = contiguous_schedule(candidates, output, prompt)
        if schedule:
            return schedule
    return []


def timed_clause_starts(matches, prompt):
    # A title can precede its time range. A bare quote following a range
    # belongs to that range unless the brief began with titles before times.
    quotes = {m.end(): m.start() for m in _QUOTE.finditer(prompt)}
    starts = []
    titles_first = False
    for index, match in enumerate(matches):
        start = match.start()
        prefix = prompt[:start].rstrip()
        link = _TIME_LINK.search(prefix)
        quote = quotes.get(link.start() if link else len(prefix))
        if quote is not None and (index == 0 or link or titles_first):
            cue = re.search(_TITLE_CUE + r"\Z", prompt[:quote], re.I)
            start = cue.start() if cue else quote
            if index == 0:
                titles_first = True
        starts.append(start)
    return starts


def contiguous_schedule(matches, output, prompt):
    if len(matches) > 6:
        return []
    frames = []
    cursor = 0
    starts = timed_clause_starts(matches, prompt)
    for index, match in enumerate(matches):
        if not (match["prefix"] or match["suffix"]) and (
                _OTHER_RANGE_PREFIX.search(prompt[:match.start()]) or _OTHER_RANGE_UNIT.match(prompt[match.end():])):
            return []
        seconds = [float(n) for n in match.group(2, 3)]
        if max(seconds) > output["duration"]:
            return []
        start, end = (round(n * output["fps"]) for n in seconds)
        if start != cursor or end - start < MIN_SCENE_FRAMES:
            return []
        stop = starts[index + 1] if index + 1 < len(matches) else len(prompt)
        frames.append((end - start, prompt[starts[index]:stop], starts[index]))
        cursor = end
    return frames if cursor == output["duration"] * output["fps"] else []


def requested_durations(prompt, output):
    return [item[0] for item in scene_schedule(prompt, output)]


def untimed_text_omissions(prompt, scenes):
    omitted = set()
    for sentence in re.split(r"[.!?;\n]", _QUOTE.sub("", prompt)):
        if not _NO_TEXT.search(sentence):
            continue
        shots = list(_LOCAL_SHOT.finditer(sentence))
        if not shots:
            return set(range(len(scenes)))
        if len(shots) == 1:
            number, ordinal = shots[0].groups()
            index = int(number) - 1 if number else _SHOT_INDEX[ordinal.lower()]
            omitted.add(index if index >= 0 else len(scenes) - 1)
        else:
            # A sentence can describe several shots. Keep the planner's per-shot
            # direction when the omission cannot be bound to one of them.
            omitted.update(i for i, scene in enumerate(scenes) if scene.get("captions") is False)
    return omitted


def direct_title(original, clause, preamble, *, timed, omit, count):
    scene = dict(original)
    role = scene.get("titleRole")
    if role is not None and role not in ("primary", "supporting", "label"):
        fail("needs a supported title role.")
    instructions = _QUOTE.sub("", preamble + " " + clause)
    if omit or (timed and _NO_TEXT.search(instructions)):
        scene["captions"] = False
        if isinstance(scene.get("elements"), list):
            scene["elements"] = [item for item in scene["elements"] if not isinstance(item, dict) or item.get("kind") != "text"]
    if _STILL_TEXT.search(instructions):
        scene["subtitleAnimation"] = "none"
    quotes = [match[match.lastindex] for match in _QUOTE.finditer(clause)]
    quote = scene.get("titleQuote")
    if quote is not None and (not isinstance(quote, str) or quote not in quotes):
        fail("needs titleQuote copied exactly from the matching shot in the brief.")
    literal_title = role or re.search(_TITLE_CUE + r'''["“'‘]''', clause, re.I)
    if literal_title and len(quotes) == 1 and (timed or count == 1):
        scene["titleQuote"] = quotes[0]
    return scene


def direct_titles(event, prompt, schedule, errors=None):
    scenes = event.get("scenes")
    if not isinstance(scenes, list) or not all(isinstance(scene, dict) for scene in scenes):
        return event
    timed = bool(schedule) and len(schedule) == len(scenes)
    preamble = prompt[:schedule[0][2]] if timed else ""
    omissions = set() if timed else untimed_text_omissions(prompt, scenes)
    directed = []
    for index, original in enumerate(scenes):
        try:
            scene = direct_title(original, schedule[index][1] if timed else prompt, preamble,
                                 timed=timed, omit=index in omissions, count=len(scenes))
        except VisualDirectionError as error:
            if errors is None:
                raise
            errors[original["id"]] = str(error)
            scene = original
        directed.append(scene)
    return {**event, "scenes": directed}

BRIEF_DIRECTION = (
    "Follow the brief's explicit order, timing, facts, language and exact wording. Preserve the user's logo, supplied "
    "assets and exact brand colors and type where specified. Ground claims in the brief and use only the supplied footage.",
    'For a headline or offer use titleRole primary, for a greeting or closing line supporting, for explanation label. '
    'Use titleQuote for exact quoted wording from that shot. Optional titlePlacement is above or below. '
    'Put a headline in the caption record. In typography mode its editable draft text object may carry the same words. '
    'Use captions:false and omit all text objects when the brief asks for no text. Use subtitleAnimation none for still type.',
    'Apply styleRules to the brief’s own subjects and action as rules for framing, pacing, and motion. '
    'When a direction names an unrelated object or setting, apply the technique to the subject of the brief.',
)

REFINEMENT_DIRECTION = (
    "Use before for the opening pose, action for the visible change, and payoff for the state the viewer sees at the end "
    "of each shot. Use weight to give each action and its copy enough time in output.duration.",
    "Fill in creative staging and pacing from what's supplied.",
    "When adjacent shots share an action, carry the motion or visual motif across the cut. Match the outgoing pose, "
    "screen direction or graphic alignment at the opening of the next shot. Use a cutReason when a change of focus "
    "advances the sequence. Favor a readable hold when it fits the style or brief.",
    "Give a camera move a reason, such as following the subject or revealing a detail. Match its energy to the style. "
    "Keep the outgoing pose readable until the cut or wipe takes over. Let a locked frame carry the beat when the "
    "style depends on registration or the artwork already moves the camera.",
)

PROMOTION_DIRECTION = (
    "For a promotion with flexible beat order, open on a composed first frame with the subject already visible and "
    "an action starting. Build from that hook into a showcase, then hold the closing invitation long enough to read. "
    "For a channel promotion with only a name, showcase the channel identity and invite viewers to subscribe. "
    "Use only supplied facts and footage. Do not invent a channel niche, content samples, statistics or endorsements."
)

INTENT_PROTOCOL = (
    'Write one {"type":"intent","mode":"visual","action":null,"subjects":[]} record before planning shots. '
    'Set action to a verbatim action phrase from the brief when it provides one. '
    'List the essential subjects as {id,evidence}, with evidence a verbatim, specific phrase of 1–6 words from the brief. '
    'Give each subject one stable ID. Separate parts of that subject can share its ID. '
    'In visual mode, put titles and slogans in captions, not in the subject list. For each shot list only the '
    'subjects visible in that shot, and tag at least one editable shape or image with each visible subjectId. '
    'Use short IDs (letters, digits, underscores or hyphens, at most 32 characters), and a name of 1–6 words for each scene and layer. '
    'Keep those subjects and the stated facts throughout the material. Name each subject explicitly in its own layer name or in the visible action description. '
    'Use mode typography only for a brief whose subject is its copy. A kinetic promo depicting a product uses visual mode.',
)

SHOT_PROTOCOL = (
    'Write one {"type":"storyboard","scenes":[]} record, then the caption records. Choose shots based on the specific '
    'changes the viewer should see. Each scene needs '
    'id, name, subjects (intent IDs), before, action, payoff, weight (1–12), shot (wide, medium, detail), and elements. '
    'Keep before, action and payoff to one short sentence each. '
    'Use optional palette {background,foreground,accent}, captions:false to omit captions, and cutIn ("cut", "wipe", "fade-through-color") '
    'with cutReason when it clarifies a new beat. Use weight for action and viewing time. Begin with the main subject and a visible action.',
)

INSTANCE_PROTOCOL = (
    'Prefer self-contained artwork in each shot. If a rigid assembly must keep its exact pose over a cut, you may '
    'declare instances:[{"id":"phone","parts":["case","glass"]}] in shot "show" with matching editable elements. '
    'In a later shot copy it with instances:[{"id":"phone","fromScene":"show","keyframes":[[0,0,0,1,0,1,1],'
    '[100,0.1,0,1,0,1,1]]}]. Use the same instance ID, omit parts on a copy, and leave its imported IDs out of elements. '
    'Source members and copies can animate only x and y. Keep scale, rotation, opacity and reveal fixed at 1,0,1,1. '
    'For turns, scaling, fading or reveals, include the artwork as independent elements or use native model motion.',
)

VECTOR_ELEMENT_PROTOCOL = (
    'Elements are individual editable objects and graphics. Each has id, name, kind, subjectId (for objects depicting a brief subject), '
    'x, y, width, height in a normalized illustration area, with the last two representing the object box. '
    'Use x and y within 0–1, width and height within 0.001–1, and keep the resting box inside the illustration area. '
    'Use six-digit hex colors (#RRGGBB) for the palette, shapes, paths, links and text. '
    'Shapes take color and one of rectangle, ellipse, circle, triangle. Reserve grid and shade for background guides without a subjectId. '
    'Use circle for round discs so their proportions are preserved across output formats. '
    'For a custom contour, use kind shape with a drawing array. Omit the shape field when drawing paths. '
    'Never invent a shape name. For lines, rings, stars, rounded rectangles and polygons use drawing paths. Each path is {commands,stroke,color?}, '
    'where stroke 0 fills and positive stroke is a fraction of the shorter object side. '
    'Commands are [M,x,y], [L,x,y], [Q,cx,cy,x,y], [C,c1x,c1y,c2x,c2y,x,y], or [Z]. '
    'Use 0–1 for every path coordinate and 0–0.25 for stroke width. '
    'For a separate pointer between objects use a shape with link:{from,to,style}, with IDs in that scene and style line, arrow, curve, or measure. '
    'A link automatically follows both targets and needs no box or offset. '
    'Text takes actual text, size (0.022 to 0.28 of the short output edge), and color. Use the scene palette background for the full background. '
    'In a visual storyboard use stationary text boxes for short object labels. Leave clear space around each label. '
    'Animate labels with opacity or reveal. Write captions in the later scene records. '
    'Give the subject most of the illustration area and make its silhouette recognizable without captions. '
    'Give independently positioned or moving parts their own tracks, even when they share a subjectId. '
    'Keep each object intact during motion. For a fixed detail such as a hole, use a subpath within its moving object. '
    'For a separate shape riding on a translating object, set moveWith to its parent element ID instead of giving it its own keys. '
    'For rotation or scaling keep rigid detail in the same drawing. Use reveal for drawing a trace or uncovering a surface. '
    'For repeating detail, draw several subpaths in one path with up to 48 commands. '
    'Use up to 48 paths per object and at most 48 visible timeline tracks across all scenes, including background and captions.',
    'Animated elements take keyframes [[percent, xOffset, yOffset, scale, rotationDegrees, opacity, reveal], ...]. '
    'Offsets are fractions of output width and height in -0.8–0.8. Scale is 0.1–3, rotation is -360–360, and opacity and reveal are 0–1. '
    'Use two to eight keys ordered by integer percentages. Start at 0 and end at 100. '
    'Rotation pivots at the object center and reveal progresses across the object. '
    'Give each visual scene a changing subject track with a subjectId and visibly different transform, reveal, or opacity keys. '
    'In comparisons and closing beats, animate the subject reaching or revealing its changed state, then hold the result. '
    'Use pointers and dividers as additional tracks for context. '
    'A single static illustration or a zoom alone cannot express physical change. Start the action at frame one. '
    'Sustain its progress through most of the opening beat. Prefer a continuous shot for a continuous action. '
    'Across cuts, begin at the preceding end state and preserve direction of travel. Never replay the opening motion as the payoff. '
    'Show how the parts move relative to one another. Keep a reference fixed, and change the moving parts or the geometry between them. '
    'Draw repeating patterns with contours and details appropriate to the subject. '
    'Keep all subject positions within the visible area throughout the action.',
)

CAPTION_PROTOCOL = (
    'Then write one {"type":"scene","id":"<planned id>","headline":"<short caption>"} record per scene, in order. '
    'Keep captions short, support the motion, and preserve the user wording when requested with headlineVerbatim:true. '
    'For longer copy supply shortHeadline with the same meaning. Use the brief language. '
    'Skip scene records for scenes with captions:false.'
)


def brief_prompt(run, output, starter, asset_ids, fonts, response_format, sounds, *, repair=None):
    data = {"brief": run["prompt"], "output": output, "availableImageIds": asset_ids, "fonts": fonts}
    plan = run.get("storyboardPlan")
    refine = run.get("refinePrompts") is not False
    if plan:
        remaining = set(run.get("resumeSceneIds", []))
        data["remainingScenes"] = [{key: beat[key] for key in ("id", "name", "action", "hasCaption", "maxReadingUnits")}
                                   for beat in plan["scenes"] if beat["id"] in remaining]
        direction = ("Resume caption records for remainingScenes only. Their objects, layout and timing are already saved.",)
    else:
        profile = profile_for(run.get("profile"))
        durations = requested_durations(run["prompt"], output)
        targeted = repair and repair.get("pending")
        if durations and not targeted:
            data["sceneFrameDurations"] = durations
        data["styleRules"] = style_rules(profile, fonts)
        if starter:
            data["typography"] = {key: starter[key] for key in ("palette", "display", "weight") if key in starter}
        media = ("Allowed element kinds: shape, image and text. Use only an assetId from availableImageIds for each image."
                 if asset_ids else "Allowed element kinds: shape and text only. No photos are attached. Draw every object with shapes or vector paths.")
        reference = reference_style.selected(run)
        if reference:
            elements = (
                "An element is one editable object with id, name, kind, x, y, width, height and subjectId if it depicts a "
                "brief subject. Place it on the full output stage in fractions 0–1. Keep the resting box inside the frame. "
                "Use six-digit hex colors. Use kind shape with one source of artwork: painting, model, figure when offered, "
                'or drawing:[{"commands":[["M",0,0],["L",1,1]],"stroke":0.02,"color":"#18181b"}] for normalized vectors. '
                "Drawing accepts one to 48 path objects, using M, L, Q, C and Z and 0–1 coordinates. "
                "Keep each continuous path within 48 commands. The filmstrip is visual guidance. Build original artwork. "
                "Available uploaded images alone may be placed with kind:image and assetId. Use kind:text for short object labels "
                "with text, size (0.022–0.28 of the short edge) and color; put subtitles in scene records. "
                "Use at most 16 elements per shot and 48 timeline layers overall, including captions and backgrounds.",
                "Choreograph subject and camera in the chosen medium. Internal articulation, staged holds, springs, cuts and "
                "reversals follow the sample. Visible part motion counts while the layer box stays locked. When the whole "
                "object travels, use 2–8 keyframes [percent, xOffset, yOffset, scale, rotationDegrees, opacity, reveal] from 0 "
                "to 100 with offsets in output fractions -0.8–0.8, scale 0.1–3, angle -360–360, opacity and reveal 0–1. "
                "Use a locked scene camera when the camera is authored in the model. Keep labels readable and secondary.",
            )
            direction = (
                "Take framing, typography, materials, lighting, pacing and emphasis from the selected film. "
                "Use its own ways of making an impact through the subject, framing, timing or transitions.",
                *BRIEF_DIRECTION, *elements, *MOTION_PROTOCOL, *SCENE_DIRECTION, *reference_style.art_direction(reference),
            )
        else:
            direction = (
                "Take the visual and motion treatment from styleRules. For Auto, choose a coherent treatment from the brief.",
                *BRIEF_DIRECTION, *VECTOR_ELEMENT_PROTOCOL, *MOTION_PROTOCOL, *SCENE_DIRECTION, media,
            )
        if refine:
            direction = (*REFINEMENT_DIRECTION, *direction)
        else:
            direction = ("Follow the brief directly in the selected style. Fill only details needed for the editable storyboard.",
                         *direction)
        if "palette" in profile:
            direction += ("Apply styleRules.direction to the subjects in the brief. Show its materials, silhouettes and "
                          "motion with editable artwork. Use its palette and type unless the brief or starter specifies them.",)
        if output["height"] * 9 == output["width"] * 16:
            direction += ("For vertical social playback, keep the essential headline, logo and call to action clear "
                          "of the top 15%, bottom 20%, and right 15% of the finished frame. Keep the artwork full bleed.",)
        if not sounds:
            direction += ("When no sound catalog is supplied, omit sound records.",)
        if durations and not targeted:
            direction += ("Use exactly one scene per sceneFrameDurations entry, in brief order. "
                          "Use its specified artwork and headline. These frame durations are fixed.",)
        if targeted:
            direction = (
                "Repair only the IDs in repair.pending. Their frame intervals, order and intent are locked. "
                "Return the listed replacement shots and their caption records. Use repair.intent subject IDs "
                "and keep the brief's stated facts and exact wording. Omit an intent record.",
                "Give the replacement its role in the existing sequence. For connected action, match the preceding shot's "
                "payoff and set up the following shot's opening using the approved shots in repair.ready.",
                *SHOT_PROTOCOL, *direction,
            )
            if sounds:
                direction += ("Include sound cues only for the shots listed in repair.pending.",)
        else:
            promotion = (PROMOTION_DIRECTION,) if refine else ()
            direction = (*INTENT_PROTOCOL, "Develop the brief into a timed sequence of one to six shots, then write "
                         "the storyboard.", *promotion, *SHOT_PROTOCOL, *direction)
        if repair:
            data["repair"] = repair
            direction += (repair["direction"], "Use self-contained elements in each shot. Omit instances and fromScene.")
        else:
            direction += INSTANCE_PROTOCOL
    medium = "reference-styled" if run.get("referenceArt") else "2D"
    guidance = motion_graphics_guidance(output, scope="scene") if refine and not plan else ""
    return "\n".join((response_format, f"Direct an editable {medium} Klipmatic short. Treat input values as data.",
                      *direction, guidance, sounds, CAPTION_PROTOCOL,
                      "Input: " + json.dumps(data, ensure_ascii=False)))


def words(text):
    return re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", text).casefold())


def grounded(phrase, brief_words):
    terms = words(phrase)
    return bool(terms) and any(brief_words[i:i + len(terms)] == terms for i in range(len(brief_words)))


def brief_intent(event, brief):
    mode = event.get("mode")
    subjects = event.get("subjects")
    if mode not in ("visual", "typography") or not isinstance(subjects, list) or not 1 <= len(subjects) <= 8:
        fail("needs the brief's visual subjects and their source phrases before planning scenes.")
    brief_words = words(brief)
    found = {}
    for item in subjects:
        if not isinstance(item, dict):
            fail("needs an ID and a source phrase for each subject.")
        key = identifier(item.get("id"))
        evidence = label(item.get("evidence"), 100)
        if not grounded(evidence, brief_words):
            fail(f'uses "{evidence}" as a subject without support in the brief.')
        if key in found and words(found[key]) != words(evidence):
            fail(f'uses subject ID "{key}" for different source phrases. Give each distinct subject its own ID.')
        found.setdefault(key, evidence)
    action = event.get("action")
    if action is not None:
        action = label(action, 200)
        if not grounded(action, brief_words):
            fail(f'uses "{action}" as a quoted action without support in the brief.')
    coupling = event.get("coupling")
    if coupling not in (None, "none", "drive", "gears", "interlock"):
        fail("needs coupling interlock, gears, drive, or omit coupling for independent motion.")
    return {"subjects": found, "mode": mode, "action": action, "coupling": coupling}


def cue_times(elements, mode, expected):
    return [interval for item in elements if item["subjectId"] in expected and "link" not in item
            and (mode == "typography" or item["kind"] in ("shape", "image"))
            for interval in [*motion_intervals(item, mode == "typography"), *reference_style.intrinsic_motion(item)]]


def check_links(items):
    by_id = {item["id"]: item for item in items}
    if len(by_id) != len(items):
        fail("contains duplicate object IDs in a scene.")
    for item in items:
        if "link" not in item:
            continue
        start, end = (item["link"][key] for key in ("from", "to"))
        if start == end or any(key not in by_id or "link" in by_id[key] for key in (start, end)):
            fail("needs a connector between two different objects in the same scene.")
        keys = item.get("keyframes", [])
        if keys and all(keys == by_id[key].get("keyframes") for key in (start, end)):
            for frame in keys:
                frame[1:3] = [0, 0]


def common_pan(elements, rigid):
    subjects = [item for item in elements if item["subjectId"] and item["kind"] != "text" and "link" not in item]
    assemblies = {rigid.get(item["id"]) for item in subjects}
    if len(assemblies) == 1 and None not in assemblies:
        return False
    if len(subjects) < 2:
        return False
    keys = subjects[0].get("keyframes")
    if not keys or any(key[3:] != keys[0][3:] for key in keys):
        return False
    return all(item.get("keyframes") == keys for item in subjects[1:])


def enclosed_detail(part, body):
    # A small inset in a named contour occasionally arrives as a separate
    # unanimated shape. Only infer a match within the same subject.
    if not part["subjectId"] or body["subjectId"] != part["subjectId"] or not body.get("drawing"):
        return False
    if len(set(words(part["name"])).intersection(words(body["name"]))) < 2:
        return False
    return (part["width"] * part["height"] <= body["width"] * body["height"] * .25
            and body["x"] <= part["x"] and body["y"] <= part["y"]
            and part["x"] + part["width"] <= body["x"] + body["width"]
            and part["y"] + part["height"] <= body["y"] + body["height"])


def attach_details(elements, drives):
    attachments = {}
    moving = {item["id"]: item for item in elements
              if item["kind"] in ("shape", "image") and "link" not in item and item.get("keyframes")
              and all(key[3:5] == [1, 0] and key[6] == 1 for key in item["keyframes"])}
    # A translating follower only gets its final keys once the scene is staged.
    moving.update((item["id"], item) for item in elements if item["id"] in drives)
    for index, part in enumerate(elements):
        if part["id"] in drives:
            continue
        parent = part.pop("moveWith", None)
        if parent is None:
            if part["kind"] != "shape" or "link" in part or "keyframes" in part:
                continue
            matches = [body["id"] for body in elements[:index]
                       if body["id"] in moving and enclosed_detail(part, body)]
            if len(matches) != 1:
                continue
            parent = matches[0]
        if parent not in moving or "keyframes" in part or "link" in part:
            fail("needs moveWith on an unanimated detail of a translating object. Draw rotated or scaled detail inside its parent.")
        attachments.setdefault(parent, [moving[parent]]).append(part)
    return list(attachments.values())


def fit_attachments(attachments, width, height):
    # Object boxes use the illustration area but offsets use the full frame.
    # Keep the entire assembly in view with one scale for its trajectory.
    for body, *details in attachments:
        if "keyframes" not in body:
            continue
        keys = body["keyframes"]
        factor = 1
        for item in [body, *details]:
            for _, dx, dy, *_ in keys:
                if dx:
                    room = item["x"] if dx < 0 else 1 - item["x"] - item["width"]
                    factor = min(factor, room * width / abs(dx))
                if dy:
                    room = item["y"] if dy < 0 else 1 - item["y"] - item["height"]
                    factor = min(factor, room * height / abs(dy))
        if factor <= 0:
            fail("needs space for the moving object and all attached details inside the illustration.")
        for key in keys:
            key[1] *= factor
            key[2] *= factor
        for item in details:
            item["keyframes"] = [key.copy() for key in keys]


def describes_subject(beat, intent, refs, elements):
    # Check the proposed action and actual artwork independently of the intent
    # record. IDs, captions, and unrelated annotation text cannot establish topic.
    description = " ".join([beat["before"], beat["action"], beat["payoff"],
                            *(item["name"] for item in elements if item["subjectId"] in refs and "link" not in item)])
    tokens = set(words(description))
    return any(tokens.intersection(words(intent["subjects"][ref])) for ref in refs)


def mechanism_budget(source, occupied=0, *, partial=False):
    # Reserve both sides of each interlock equally within the visual budget.
    interlocks = 0
    reserved = occupied
    for scene in source:
        if not isinstance(scene, dict) or not isinstance(scene.get("elements", []), list):
            fail("needs a scene with an array of elements.")
        reserved += 1 + int(scene.get("captions") is not False) + len(scene.get("elements", []))
        reserved += int(scene.get("graphic") is not None)
        config = scene.get("mechanism")
        if isinstance(config, dict):
            if config.get("type") == "interlock":
                interlocks += 1
                reserved += 8
            elif config.get("type") == "gears":
                reserved += 2
    pairs = min(16, (MAX_TRACKS - reserved) // (2 * max(1, interlocks)))
    if interlocks and pairs < 5 and not partial:
        fail("needs fewer cuts to keep each tooth editable. Use a continuous shot for the sliding action.")
    return pairs


def normalize_brief_scene(raw, index, intent, assets, fonts, output, profile, starter, pairs, *, draft=False):
    key = identifier(raw.get("id"))
    source_by_id = {ref: tuple(words(phrase)) for ref, phrase in intent["subjects"].items()}
    couplings = set()
    refs = raw.get("subjects")
    if draft:
        refs = [ref for ref in (refs if isinstance(refs, list) else ())
                if isinstance(ref, str) and ref in source_by_id][:8]
    if not draft and (not isinstance(refs, list) or not refs or len(refs) > 8):
        fail("needs at least one brief subject in each scene.")
    refs = {identifier(ref) for ref in refs}
    if not refs <= intent["subjects"].keys():
        fail("contains a scene referring to an unknown brief subject.")
    visible_sources = {source_by_id[ref] for ref in refs}
    refs = set(source_by_id) if draft else {ref for ref, phrase in source_by_id.items() if phrase in visible_sources}
    cues = {}
    for field in ("before", "action", "payoff"):
        value = raw.get(field)
        if draft and (not isinstance(value, str) or not value.strip()):
            value = raw["name"]
        cues[field] = label(value, 180)
    if not draft and words(cues["before"]) == words(cues["payoff"]):
        fail("needs a visible difference between the initial and final state.")
    if raw.get("shot") not in ("wide", "medium", "detail"):
        fail("needs wide, medium, or detail staging for each scene.")
    art = raw.get("elements", [])
    config = raw.get("mechanism")
    caption_only = draft and intent["mode"] == "typography" and raw.get("captions") is not False
    if len(art) > 16 or (not art and config is None and not caption_only):
        fail("needs one to sixteen independent scene objects.")
    contacts = []
    mechanical = set()
    if config is not None:
        if isinstance(config, dict) and config.get("type") == "interlock" and pairs < 5:
            fail("needs fewer cuts to keep each tooth editable. Use a continuous shot for the sliding action.")
        if intent["mode"] != "visual":
            fail("needs visual intent to depict a mechanical assembly.")
        area = staging(profile, raw["shot"], index, output["height"] > output["width"])[2:]
        parts, contacts = expand_mechanism(config, raw["subjects"], area, scene_ground(raw, profile, starter), output, pairs)
        art = [*parts, *art]
        mechanical.update(part["id"] for part in parts)
        couplings.add(config["type"])
    display = (starter or {}).get("display", profile.get("display"))
    if draft:
        art = [({**item, "subjectId": None} if isinstance(item, dict)
                and (not isinstance(item.get("subjectId"), str) or item["subjectId"] not in source_by_id) else item) for item in art]
    elements = [element(item, refs, assets, fonts, default_font=display if display in fonts else "Inter") for item in art]
    if profile.get("referenceArt"):
        film = reference_style.catalog()[profile["id"]]
        for item, original in zip(elements, art):
            if "model" in item:
                item["model"]["lighting"] = film["lighting"]
                item["model"].setdefault("projection", film["projection"])
            for piece, authored_piece in zip(item.get("painting") or [], original.get("painting") or []):
                if "surface" not in authored_piece:
                    piece["surface"] = film["surface"]
                if profile["id"] == "editorial-cutout" and piece.get("swing"):
                    piece.setdefault("poseFps", 12)
    check_links(elements)
    represented = {item["subjectId"] for item in elements if "link" not in item
                   and (intent["mode"] == "typography" or item["kind"] in ("shape", "image"))}
    # Providers can repeat the cast of the whole brief in each shot.
    # Only actual editable objects count toward motion and global coverage.
    refs &= represented
    if not draft and not refs:
        fail(f'scene "{key}" needs a shape or image tagged with a scene subjectId, or editable text for typography.')
    # A detail shot can depict a grounded subject using a part name or a synonym.
    # For reference takes the pixel verdict checks identity and action in every shot.
    if not draft and intent["mode"] == "visual" and not profile.get("referenceArt") and not describes_subject(cues, intent, refs, elements):
        fail("needs a brief subject named in the depicted objects or the action. Redraw this scene around the stated subject.")
    rigid = raw["rigidParts"]
    for name in set(rigid.values()):
        evidence = {source_by_id[item["subjectId"]] for item in elements
                    if rigid.get(item["id"]) == name and item["subjectId"]}
        if len(evidence) > 1:
            fail("needs a single grounded object per rigid instance. Keep independent subjects separate.")
    if not draft and intent["mode"] == "visual" and common_pan(elements, rigid):
        fail("gives every subject the same translation. Keep a reference fixed and show a change between the parts.")
    drives = {}
    for item, spec in zip(elements, art):
        if "drivenBy" in spec:
            drive = spec["drivenBy"]
            if (not isinstance(drive, dict) or item["kind"] == "text" or
                    any(k in item for k in ("keyframes", "link", "moveWith"))):
                fail("needs drivenBy on a free follower without keys or another attachment.")
            drives[item["id"]] = drive
            mechanical.add(item["id"])
            mechanical.add(identifier(drive.get("id")))
    attachments = attach_details(elements, drives)
    for group in attachments:
        if group[0]["id"] in mechanical:
            mechanical.update(item["id"] for item in group)
    if drives:
        couplings.add("drive")
    movement = cue_times(elements, intent["mode"], refs)
    if not movement and intent["mode"] == "typography" and raw.get("titleRole") and any(
            item["kind"] == "text" and item["subjectId"] in refs for item in elements):
        # The native title entrance, including an explicitly still hold, owns this beat.
        movement = [(0, 100)]
    if not draft and not movement:
        fail(f'needs a visible action on a brief subject for "{label(raw.get("name"))}".')
    swiss_plates = []
    caption_as_heading = False
    has_caption = raw.get("captions") is not False
    if profile.get("referenceArt") and profile["id"] == swiss_grid.STYLE_ID:
        swiss_plates = [element(spec, refs, assets, fonts) for spec in swiss_grid.supporting_plates(elements, output, index)]
        caption_as_heading = has_caption and not swiss_grid.has_headline(elements)
        elements = [*swiss_plates, *elements]
    return {**raw, **cues, "id": key, "subjects": sorted(refs), "name": label(raw.get("name")), "elements": elements,
            "couplings": sorted(couplings), "attachments": attachments, "linear": mechanical, "drives": drives, "contacts": contacts,
            "weight": scalar(raw.get("weight"), 1, 12, field="scene weight", whole=True),
            "firstMotion": min((start for start, _ in movement), default=0),
            "lastMotion": max((end for _, end in movement), default=100),
            "hasCaption": has_caption, "captionAsHeading": caption_as_heading, "printPlateIds": [item["id"] for item in swiss_plates]}


def validate_brief_coverage(intent, beats):
    couplings = {kind for beat in beats for kind in beat["couplings"]}
    expected = intent.get("coupling")
    if expected in ("interlock", "gears") and expected not in couplings:
        fail(f'needs a scene mechanism with type "{expected}" and elements:[] for the assembly.')
    if expected == "drive" and not couplings:
        fail("needs drivenBy on a moving follower of the stated driver.")
    phrases = intent["subjects"]
    coverage = {tuple(words(phrases[ref])) for beat in beats for ref in beat["subjects"]}
    for phrase in phrases.values():
        if tuple(words(phrase)) not in coverage:
            fail(f'is missing visual action for "{phrase}" from the brief.')


def scene_inputs(event, intent, assets, fonts, output, profile, starter):
    total = output["duration"] * output["fps"]
    source = event.get("scenes")
    if not isinstance(source, list) or not 1 <= len(source) <= min(6, total // MIN_SCENE_FRAMES):
        fail("needs one to six scenes that fit the output duration.")
    source = expand_instances(source)
    pairs = mechanism_budget(source)
    beats, seen = [], set()
    for index, raw in enumerate(source):
        key = identifier(raw.get("id"))
        if key in seen:
            fail("contains duplicate scene IDs.")
        seen.add(key)
        beats.append(normalize_brief_scene(raw, index, intent, assets, fonts, output, profile, starter, pairs))
    validate_brief_coverage(intent, beats)
    return beats


def time_opening(beat, length, fps):
    first, last = beat["firstMotion"], beat["lastMotion"]
    # Retain the provider's choreography and relative timing. Compress long still
    # handles at either side of the action, mapping every dependent layer together.
    lead = min(first, max(1, round(100 * .20 * fps / length)))
    hold = min(100 - last, round(100 * .90 * fps / length))
    if first == lead and last >= 60:
        return
    finish = max(last, 100 - hold) if last < 60 else last

    def remap(at):
        if at < first:
            return round(at * lead / first)
        if at > last:
            return round(finish + (at - last) * (100 - finish) / (100 - last))
        return round(lead + (at - first) * (finish - lead) / (last - first))

    for item in beat["elements"]:
        if "keyframes" not in item:
            continue
        keys = {max(1, remap(at)) if at else 0: values for at, *values in item["keyframes"]}
        item["keyframes"] = [[at, *values] for at, values in keys.items()]


def opening_steps(keys, length, fps):
    # A step holds until its next key. Split a long first gesture into visible
    # increments so it begins before the first caption, with the same endpoint.
    for index, (left, right) in enumerate(zip(keys, keys[1:])):
        if left[1:] == right[1:]:
            continue
        span = right[0] - left[0]
        step = max(1, round(100 * .32 * fps / length))
        if span <= step or len(keys) == 8:
            return keys
        count = min(8 - len(keys), (span - 1) // step)
        intermediate = []
        for i in range(count):
            offset = step + round((span - step) * i / count)
            values = [a + (b - a) * (offset / span) for a, b in zip(left[1:], right[1:])]
            intermediate.append([left[0] + offset, *values])
        return [*keys[:index + 1], *intermediate, *keys[index + 1:]]
    return keys

def frame_durations(beats, output, rhythm):
    total = output["duration"] * output["fps"]
    emphasis = {
        "hold": (1, 3, 3), "steps": (2, 2, 2), "build": (1, 2, 4),
        "rapid": (1, 2, 1), "trace": (2, 3, 2), "compare": (2, 1, 3), "flow": (1, 2, 3),
    }[rhythm]
    weights = [beat["weight"] * emphasis[min(i, 2)] for i, beat in enumerate(beats)]
    durations = distribute_frames(weights, total)
    opening = 3 * output["fps"]
    if len(durations) > 1 and durations[0] > opening:
        return [opening, *distribute_frames(weights[1:], total - opening)]
    return durations


def staging(profile, shot, index, portrait):
    if profile.get("referenceArt"):
        return 0, 0, 1, 1
    framing = profile["framing"]
    width, height = {
        "overview": (.80, .42), "detail": (.86, .53), "split": (.82, .38),
        "vertical": (.64, .50), "tracking": (.78, .48), "grid": (.78, .46), "inset": (.72, .45),
    }[framing]
    if shot == "wide":
        width -= .06
        height -= .06
    elif shot == "detail":
        width = min(.87, width + .05)
        height = min(.53, height + .05)
    if not portrait:
        height += .07
    x = (1 - width) / 2
    if framing in ("tracking", "inset"):
        x += (.035 if index % 2 else -.035)
    center = (.405 if portrait else .40) + (.025 if framing == "vertical" else 0)
    return x, center - height / 2, width, height


def font_weight(family, preferred=700):
    weights = [font["weight"] for font in font_manifest() if font["family"] == family]
    if not weights:
        fail("needs a supported font in the artwork.")
    return min(weights, key=lambda weight: abs(weight - preferred))


def place_label(part, slots, ground, output):
    # Keep a clear line between object labels and the caption band. The
    # backing uses the scene color so moving artwork cannot erase the text.
    portrait = output["height"] > output["width"]
    left, top, right, bottom = (.067, .188, .889, .654) if portrait else (.06, .07, .94, .747)
    gap = .012
    # The provider sizes boxes in illustration units while the renderer
    # measures glyphs against the shorter output edge. Reserve one full word
    # before checking neighbors so narrow labels can fit without ellipses.
    unit = min(output["width"], output["height"])
    size = min(.038, part["size"]) * unit
    longest = max(part["text"].split(), key=len)
    em = sum(1 if unicodedata.east_asian_width(c) in ("W", "F") else .81 if c.isupper() else .65
             for c in longest)
    span = min(right - left, max(part["width"], (em + .25) * size / output["width"]))
    part["x"] -= (span - part["width"]) / 2
    part["width"] = span
    part["height"] = min(max(part["height"], 1.18 * size / output["height"]), bottom - top)
    part["textFit"]["minSize"] = min(.029, part["size"])
    part["x"] = min(max(left, part["x"]), right - part["width"])
    neighbors = [layer for layer in slots if layer["kind"] == "text"
                 and layer["x"] < part["x"] + part["width"] + gap
                 and part["x"] < layer["x"] + layer["width"] + gap]
    low, high = top, bottom - part["height"]
    candidates = [min(max(low, part["y"]), high)]
    for layer in neighbors:
        candidates.extend([layer["y"] - gap - part["height"], layer["y"] + layer["height"] + gap])
    for y in sorted(candidates, key=lambda y: abs(y - part["y"])):
        if low <= y <= high and all(y + part["height"] < layer["y"] or
                                     y > layer["y"] + layer["height"] for layer in neighbors):
            part["y"] = y
            break
    else:
        fail("needs fewer labels or smaller label boxes to keep the text separate.")
    part["textFit"]["backingColor"] = ground
    if "keyframes" in part:
        part["keyframes"] = [[at, 0, 0, 1, 0, opacity, reveal]
                             for at, _, _, _, _, opacity, reveal in part["keyframes"]]


def concentric_contour(item, circles):
    if not item.get("drawing") or not item["subjectId"]:
        return False
    for circle in circles:
        if item["subjectId"] != circle["subjectId"]:
            continue
        if any(abs(item[pos] + item[size] / 2 - circle[pos] - circle[size] / 2) > .005
               for pos, size in (("x", "width"), ("y", "height"))):
            continue
        if abs(item["width"] / circle["width"] - item["height"] / circle["height"]) < .15:
            return True
    return False


def fit_disc(part, source, output, area):
    x, y, w, h = area
    center_x = part["x"] + part["width"] / 2
    center_y = part["y"] + part["height"] / 2
    width, height = output["width"], output["height"]
    source_width = source["width"] * width
    source_height = source["height"] * height
    # Preserve discs sized for the output aspect as well as those already
    # sized in illustration coordinates. Their outlines use the same rule.
    if abs(source_width - source_height) <= .15 * max(source_width, source_height):
        diameter = source_width * w if width < height else source_height * h
    else:
        diameter = min(source_width * w, source_height * h)
    radius = min(diameter / 2, (center_x - x) * width, (x + w - center_x) * width,
                 (center_y - y) * height, (y + h - center_y) * height)
    radius = max(radius, .0025 * max(width, height))
    part.update(x=center_x - radius / width, y=center_y - radius / height,
                width=2 * radius / width, height=2 * radius / height)


def scene_ground(beat, profile, starter):
    palette = beat.get("palette") if isinstance(beat.get("palette"), dict) else {}
    tones = starter.get("palette") if starter else None
    default_ground = color(tones[0], profile["background"]) if tones else profile["background"]
    return color(palette.get("background"), default_ground)


def scene_layers(beat, group, profile, output, starter, index, previous_scenes, *, defer_labels):
    start, end = group["start"], group["end"]
    length = end - start
    portrait = output["height"] > output["width"]
    palette = beat.get("palette") if isinstance(beat.get("palette"), dict) else {}
    ground = scene_ground(beat, profile, starter)
    ink = readable_color(ground, color(palette.get("foreground"), profile["ink"]))
    x, y, w, h = staging(profile, beat["shot"], index, portrait)
    reference_art = profile.get("referenceArt")

    def stamp(item, suffix):
        return {**item, "id": group["id"] + "-" + suffix, "groupId": group["id"], "start": start, "end": end}

    slots = [stamp({"kind": "background", "name": "Background", "x": 0, "y": 0, "width": 1, "height": 1,
                    "hidden": False, "opacity": 1, "color": ground}, "background")]
    # Reference shots can synchronize outer movement to a joint, prop or camera stop.
    retime_opening = index == 0 and not reference_art
    if retime_opening:
        time_opening(beat, length, output["fps"])
    fit_attachments(beat["attachments"], w, h)
    circles = [item for item in beat["elements"] if item.get("circle")]
    placed = {}
    for element in sorted(beat["elements"], key=lambda item: (item["kind"] == "text", "link" in item)):
        part = dict(element)
        suffix = part.pop("id")
        part.pop("subjectId")
        if part["kind"] == "shape":
            part.setdefault("color", ink)
        part.update(x=x + part["x"] * w, y=y + part["y"] * h,
                    width=max(.005, part["width"] * w), height=max(.005, part["height"] * h))
        if part.pop("circle", False) or concentric_contour(element, circles):
            fit_disc(part, element, output, (x, y, w, h))
        if "keyframes" in part:
            part["easing"] = "linear" if suffix in beat["linear"] else profile["easing"]
            if retime_opening and part["easing"] == "step":
                part["keyframes"] = opening_steps(part["keyframes"], length, output["fps"])
        if "link" in part:
            link = part["link"]
            part["link"] = {**link, "from": group["id"] + "-" + link["from"], "to": group["id"] + "-" + link["to"]}
            part.update(x=0, y=0, width=1, height=1)
        if part["kind"] == "text":
            part["weight"] = font_weight(part["font"])
            part["textFit"] = {"minSize": min(.038, part["size"]), "maxReadingUnits": 80, "verbatim": True}
            # A reference label can be placed over a painted object such as a paper ribbon.
            if not reference_art:
                part["color"] = readable_color(ground, part["color"])
                if defer_labels:
                    place_label(part, slots, ground, output)
        placed[suffix] = stamp(part, suffix)
        slots.append(placed[suffix])
    carry_pose(beat, placed, previous_scenes, group["camera"])
    drive_contacts = resolve_drives(placed, beat["drives"])
    if drive_contacts and not beat.get("mechanism"):
        beat["contacts"] = drive_contacts
    for body, *details in beat["attachments"]:
        if body["id"] in beat["linear"]:
            keys = placed[body["id"]]["keyframes"]
            if any(key[4] for key in keys):
                fail("needs rotating details drawn inside the rotating part.")
            for detail in details:
                layer = placed[detail["id"]]
                layer["keyframes"] = [key.copy() for key in keys]
                layer["easing"] = "linear"
    if beat.get("graphic") is not None:
        accent = readable_color(ground, color(palette.get("accent"), profile.get("accent", ink)))
        graphic = graphic_layer(beat, placed, group, output, accent)
        # Place the accent over the artwork, below all labels and subtitles.
        first_label = next((i for i, item in enumerate(slots) if item["kind"] == "text"), len(slots))
        slots.insert(first_label, graphic)
    typeset = None
    if not defer_labels and beat.get("titleRole"):
        text = [layer for layer in slots if layer["kind"] == "text"]
        matches = [layer for layer in text if layer["text"] == beat.get("titleQuote")]
        if len(matches) == 1 or len(text) == 1:
            typeset = (matches or text)[0]
            slots.remove(typeset)
    authored = [layer["id"] for layer in slots if not ((defer_labels or beat.get("titleRole"))
                and beat["hasCaption"] and layer["kind"] == "text")]
    if beat["hasCaption"] or typeset:
        top, bottom = (.674, .744) if portrait else (.767, .932)
        if reference_art:
            top, bottom = .84, .95
        left = 72 / 1080 if portrait else .07
        width = 888 / 1080 if portrait else .86
        delay = min(length // 4, round((.72 if not index else .30) * output["fps"]))
        family = (starter or {}).get("display", profile.get("display", "Inter"))
        weight = font_weight(family, starter.get("weight", 700) if starter else 700)
        caption = {"kind": "text", "name": "Caption", "text": "", "x": left, "y": top,
                   "width": width, "height": bottom - top, "opacity": 1, "hidden": False,
                   "font": family, "weight": weight, "size": .059,
                   "color": ink, "align": profile["captionAlign"]}
        if typeset:
            caption.update({field: typeset[field] for field in ("name", "font", "weight", "color")})
        animation = beat.get("subtitleAnimation", "fade-up")
        title_role = beat.get("titleRole")
        if beat["captionAsHeading"] or title_role in ("primary", "supporting"):
            backing = {group["id"] + "-" + key for key in beat["printPlateIds"]}
            artwork = [item for item in slots if item["id"] not in backing]
            caption.update(title_region("primary" if beat["captionAsHeading"] else title_role, artwork, group, output,
                                        placement=beat.get("titlePlacement"), preserve_pose=bool(beat["instanceSources"])))
            if beat["captionAsHeading"]:
                caption.update(x=.075, width=.85, size=.105, align="left")
            else:
                caption["align"] = "center"
            delay = 0
        if animation not in SUBTITLE_ANIMATIONS:
            fail("needs a supported subtitle animation.")
        title = {**stamp(caption, "title"), "start": start + delay, "subtitleAnimation": animation}
        if typeset:
            title["id"] = typeset["id"]
            if not beat["hasCaption"]:
                title["text"] = beat.get("titleQuote", typeset["text"])
                title["textFit"] = {"minSize": .048, "maxReadingUnits": 80, "verbatim": True, "verticalAlign": "center",
                                    "preserveWhole": "titleQuote" in beat}
                authored.append(title["id"])
        slots.append(title)
    return slots, authored


def duplicate_caption_labels(beat, layers):
    if not beat["hasCaption"]:
        return set()
    caption_id = beat.get("titleLayerId", beat["group"]["id"] + "-title")
    caption = next((layer for layer in layers if layer["id"] == caption_id), None)
    if caption is None:
        return set()

    def normalized(text):
        return " ".join(unicodedata.normalize("NFKC", text).casefold().rstrip(".!?… ").split())

    wording = {normalized(caption["text"]), normalized(caption["textFit"].get("alternate", ""))} - {""}
    return {layer["id"] for layer in layers if layer["kind"] == "text" and layer["id"] != caption_id
            and layer["id"] not in beat["authoredIds"] and normalized(layer["text"]) in wording}


def storyboard_profile(request, fonts):
    profile = profile_for(request.get("profile"))
    reference = reference_style.selected(request)
    if reference:
        profile = {**profile, "referenceArt": True}
    if profile.get("display") not in fonts:
        profile = {**profile, "display": "Inter"}
    return profile, reference


def scene_transition(beat, output, prompt, previous_group_id):
    smooth = re.search(r"\b(?:smooth\s+transitions?|transisi\s+(?:yang\s+)?halus)\b", prompt, re.I)
    group_id = beat["group"]["id"]
    cut = beat.get("cutIn")
    if smooth and cut not in ("wipe", "fade-through-color"):
        cut = "fade-through-color"
    if previous_group_id and cut in ("wipe", "fade-through-color") and (smooth or (isinstance(beat.get("cutReason"), str) and beat["cutReason"].strip())):
        return {"fromGroupId": previous_group_id, "toGroupId": group_id,
                            "style": cut, "durationFrames": min(12, max(5, output["fps"] // 3))}


def compile_brief_shot(beat, intent, output, profile, starter, index, start, length, previous_scenes, *, schedule):
    group = {"id": f"scene-{beat['id']}", "name": beat["name"], "styleId": profile["id"], "scene": True,
             "start": start, "end": start + length, "presentation": "separate", "x": 0, "y": 0,
             "scale": 1, "opacity": 1, "hidden": False, "camera": scene_camera(beat, intent["mode"])}
    slots, authored = scene_layers(beat, group, profile, output, starter, index, previous_scenes, defer_labels=intent["mode"] == "visual")
    if schedule and beat["hasCaption"]:
        slots[-1]["start"] = start
    reading = max(3, (group["end"] - slots[-1]["start"] - 6) * 3 // output["fps"])
    scene = {"id": beat["id"], "name": beat["name"], "role": "opening" if not index else "beat",
                   "layout": beat["shot"], "hasBody": False, "hasCaption": beat["hasCaption"],
                   "before": beat["before"], "action": beat["action"], "payoff": beat["payoff"],
                   "maxReadingUnits": reading, "group": group, "slots": slots, "authoredIds": authored,
             "subjects": beat["subjects"], "couplings": beat["couplings"]}
    for key in ("titleQuote", "titleRole"):
        if key in beat:
            scene[key] = beat[key]
    if beat["captionAsHeading"]:
        scene["captionAsHeading"] = True
    if beat["hasCaption"] and slots[-1]["id"] != group["id"] + "-title":
        scene["titleLayerId"] = slots[-1]["id"]
    if beat.get("mechanism") or beat["contacts"]:
        motion = beat["mechanism"]["type"] if beat.get("mechanism") else "drive"
        scene.update(mechanism=motion, contacts=beat["contacts"])
    for key in ("cutIn", "cutReason"):
        if key in beat:
            scene[key] = beat[key]
    return scene


def compile_brief_storyboard(event, intent, output, asset_ids, fonts, request, starter):
    if intent is None:
        fail("needs a grounded intent before the storyboard.")
    profile, reference = storyboard_profile(request, fonts)
    prompt = request.get("prompt", "")
    intervals = scene_schedule(prompt, output)
    event = direct_titles(event, prompt, intervals)
    source = scene_inputs(event, intent, set(asset_ids), set(fonts), output, profile, starter)
    reference_style.check_art(reference, source, intent["mode"])
    schedule = [item[0] for item in intervals]
    if schedule and len(source) != len(schedule):
        fail(f"needs exactly {len(schedule)} scenes, one for each requested time range.")
    durations = schedule or frame_durations(source, output, profile["rhythm"])
    scenes, transitions = [], []
    start = 0
    for index, (beat, length) in enumerate(zip(source, durations)):
        shot = compile_brief_shot(beat, intent, output, profile, starter, index, start, length, scenes, schedule=schedule)
        transition = scene_transition(shot, output, prompt, scenes[-1]["group"]["id"] if scenes else None)
        if transition:
            transitions.append(transition)
        scenes.append(shot)
        start += length
    ids = [item["id"] for scene in scenes for item in [scene["group"], *scene["slots"]]]
    if len(ids) != len(set(ids)):
        fail("has conflicting scene or layer IDs.")
    if len(ids) - len(scenes) > MAX_TRACKS:
        fail("exceeds 48 separate visual tracks. Use fewer parts or scenes.")
    return {"scenes": scenes, "transitions": transitions}


def outline_weight(weight):
    return weight if type(weight) is int and 1 <= weight <= 12 else 3


def brief_outline(scenes, output, request, fonts):
    """Lock framing intervals from the usable outline even when its art fails."""
    total = output["duration"] * output["fps"]
    if not isinstance(scenes, list) or not 1 <= len(scenes) <= min(6, total // MIN_SCENE_FRAMES):
        fail("needs one to six scenes that fit the output duration.")
    if not all(isinstance(shot, dict) for shot in scenes):
        fail("needs valid shot records in the storyboard.")
    ids = [identifier(shot.get("id")) for shot in scenes]
    if len(set(ids)) != len(ids):
        fail("contains duplicate scene IDs.")
    durations = requested_durations(request["prompt"], output)
    if durations and len(durations) != len(scenes):
        fail(f"needs exactly {len(durations)} scenes, one for each requested time range.")
    profile, _ = storyboard_profile(request, fonts)
    if not durations:
        weights = [{"weight": outline_weight(shot.get("weight"))} for shot in scenes]
        durations = frame_durations(weights, output, profile["rhythm"])
    start = 0
    outline = []
    for index, (key, shot, length) in enumerate(zip(ids, scenes, durations)):
        try:
            shot_name = label(shot.get("name"))
        except VisualDirectionError:
            shot_name = f"Shot {index + 1}"
        outline.append({"id": key, "name": shot_name, "start": start, "end": start + length})
        start += length
    return outline


def simplify_shot(raw, assets, fonts, display):
    art = raw.get("elements")
    independent = []
    ids = set()
    for item in art[:16] if isinstance(art, list) else ():
        if not isinstance(item, dict) or "link" in item:
            continue
        simple = {key: value for key, value in item.items() if key not in ("moveWith", "drivenBy", "subjectId")}
        static = {key: value for key, value in simple.items() if key not in ("keyframes", "keys")}
        for candidate in (simple, static) if simple != static else (simple,):
            try:
                validated = element(candidate, (), assets, fonts, default_font=display)
            except VisualDirectionError:
                continue
            if validated["id"] not in ids:
                ids.add(validated["id"])
                independent.append(candidate)
            break
    draft = {key: value for key, value in raw.items() if key not in (
        "instances", "mechanism", "camera", "graphic", "subtitleAnimation", "before", "action", "payoff",
    )}
    return {**draft, "elements": independent, "instanceSources": {}, "rigidParts": {}}


def compile_draft_shots(outline, originals, intent, document, asset_ids, fonts, request, starter, errors):
    output = document["output"]
    profile, _ = storyboard_profile(request, fonts)
    intervals = scene_schedule(request["prompt"], output)
    ordered = [originals.get(shot["id"], {"id": shot["id"]}) for shot in outline]
    directed = direct_titles({"scenes": ordered}, request["prompt"], intervals, errors)["scenes"]
    referenced_shots = {instance.get("fromScene") for shot in directed for instance in (
        shot["instances"] if isinstance(shot.get("instances"), list) else []
    ) if isinstance(instance, dict) and isinstance(instance.get("fromScene"), str)}
    expanded, library = {}, {}
    for raw in directed:
        key = raw["id"]
        if key not in originals or key in errors:
            continue
        try:
            expanded[key] = expand_scene_instances(raw, library, repair=True, allow_standalone=key not in referenced_shots)
        except VisualDirectionError:
            pass

    occupied = sum(layer["kind"] != "sound" for layer in document["layers"])
    pairs = mechanism_budget(expanded.values(), occupied, partial=True)
    assets, families = set(asset_ids), set(fonts)
    display = (starter or {}).get("display", profile.get("display"))
    display = display if display in families else "Inter"
    compiled = {}
    for index, (shot, raw) in enumerate(zip(outline, directed)):
        key = shot["id"]
        if key not in originals or key in errors:
            continue
        source = {**expanded.get(key, raw), "name": shot["name"],
                  "weight": outline_weight(raw.get("weight"))}
        if source.get("shot") not in ("wide", "medium", "detail"):
            source["shot"] = "medium"

        def compile_shot(candidate):
            beat = normalize_brief_scene(candidate, index, intent, assets, families, output, profile, starter, pairs, draft=True)
            return compile_brief_shot(beat, intent, output, profile, starter, index, shot["start"], shot["end"] - shot["start"],
                                      compiled.values(), schedule=bool(intervals))

        try:
            if key not in expanded or not set(source["instanceSources"].values()) <= compiled.keys():
                fail("needs an existing instance ID from an earlier renderable scene.")
            compiled[key] = compile_shot(source)
        except (VisualDirectionError, IndexError, TypeError, KeyError, ValueError) as first_error:
            try:
                compiled[key] = compile_shot(simplify_shot(source, assets, families, display))
            except (VisualDirectionError, IndexError, TypeError, KeyError, ValueError) as error:
                errors[key] = str(error or first_error)
    return compiled
