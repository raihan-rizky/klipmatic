"""Versioned film references and the drawable contract for selected styles."""
import base64
import json
import re
from functools import lru_cache

from app.hyperframes import swiss_grid
from app.hyperframes.brief_art import fail, paint, scalar
from app.hyperframes.brief_profiles import CATALOG

DIRECTORY = CATALOG.parent / "generation-references"
BOLD = "doorless-infographics-flat-motion"
ACTORS = ("chair", "broker", "dean", "agent", "clerk", "trader")
GESTURES = ("explain", "point", "offer", "receive", "listen", "celebrate")
MESHES = ("box", "sphere", "cylinder", "cone", "torus", "lathe", "loft", "tube")
MATERIALS = ("matte", "metal", "glass", "stone", "wood", "glow")
SURFACES = ("flat", "ink", "paper", "foil", "luminous")


@lru_cache(maxsize=1)
def catalog():
    return json.loads((DIRECTORY / "index.json").read_text(encoding="utf-8"))


def selected(run):
    if run.get("referenceArt") != 1:
        return None
    key = (run.get("profile") or {}).get("id")
    if key not in catalog():
        fail("needs the published film for the selected style.")
    if run.get("referenceDigest", catalog()[key]["sourceDigest"]) != catalog()[key]["sourceDigest"]:
        fail("needs the same example film revision as the editor. Reopen the picker and generate with the current film.")
    return key


def film_image(key):
    if key not in catalog():
        fail("needs a known reference film.")
    return base64.b64encode((DIRECTORY / f"{key}.jpg").read_bytes()).decode("ascii")


def attach_images(body, provider, images):
    """Images are local JPEGs. The user's prompt and uploads never become asset URLs."""
    if not images:
        return
    if provider == "gemini":
        parts = body["contents"][0]["parts"]
        parts.extend({"inlineData": {"mimeType": "image/jpeg", "data": data}} for data in images)
    else:
        message = body["messages"][0]
        parts = [{"type": "text", "text": message["content"]}]
        if provider == "anthropic_compat":
            parts.extend({"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": data}}
                         for data in images)
        else:
            parts.extend({"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + data}} for data in images)
        message["content"] = parts


def art_direction(key):
    reference = catalog()[key]
    rules = [
        "The attached image is the selected film. Top row: shots across the example. Bottom row: consecutive poses from "
        "one continuous movement. Read both left to right. Study staging, scale, drawing or materials, "
        "lighting, which parts move against which, and what holds. Re-stage an original shot about the brief in this medium. "
        "Never paste the film, reproduce its plot, invent facts from the example, or reduce the subject to a diagram unless "
        "that is the selected visual language. Frame the final aspect ratio edge to edge. Keep captions legible near the bottom.",
        "Source techniques: " + ", ".join(reference["techniques"]) + ". Reference shot: " + reference["description"],
        "Film timing (milliseconds and fraction of visibly changing pixels in four successive quarters): " +
        json.dumps({field: reference[field] for field in ("durationMs", "frameTimesMs", "motionTimesMs", "movingAreaByQuarter")}) +
        ". Preserve this balance of action and holds while fitting the requested duration.",
        "Use the example's distinctive silhouettes, materials, framing and part or camera choreography in each shot. "
        "Build the subject at the scale of the reference's main artwork. Motion only on small trim, lettering over a "
        "still subject, or a new palette on the same geometry cannot establish the style. For a brief about a wordmark, "
        "compose the word in the film's actual visual medium and animate the surrounding construction.",
    ]
    if reference["medium"] in ("volume", "mixed"):
        rules.append(
            'Build the subject, its moving parts and the setting as a real WebGL model. Put model on a kind:shape element '
            'tagged with the subjectId. Coordinates of the element are still normalized on the final frame. '
            'model:{view:[yaw,pitch],orbit:degrees,parts:[{mesh,at:[x,y,z],size:[width,height,depth],color,material,'
            'rotation:[rx,ry,rz],to:[x,y,z],spin:[rx,ry,rz],parent:index,window:[startPercent,endPercent]}]}. '
            'Model axes are X right, Y up, Z forward. The shorter viewport axis spans about 2.6 world units. Center at the origin. '
            'projection can be perspective or orthographic. For a focus change, tracking shot or macro dive, optional cameraStops '
            'takes 2–8 [percent,yawDegrees,pitchDegrees,zoom,focusX,focusY,focusZ] stops from 0 to 100. '
            'Use 1–64 parts. Pick box, sphere, cylinder, cone, torus, lathe, loft or tube. A lathe takes profile:[[radius,y],...] '
            'with radii 0–1 and ascending y in -1..1. Materials: matte, metal, glass, stone, wood, glow. '
            'Build an organic hull with mesh:loft and stations:[[centerX,y,centerZ,radiusX,radiusZ],...] or a curved cable with '
            'mesh:tube and stations:[[x,y,z,radius],...]. Use 2–32 stations in local -1..1 space with radii 0..1. '
            'Optional model.floor is {y,color} for a receiving surface and projected shadows. Optional light:[x,y,z] is the key direction. '
            'Film illumination is applied automatically. Dimensions are full sizes. Optional parent is an earlier zero-based part index. Child positions are parent-local '
            'and independent of parent size. Angles are degrees. to and spin animate translation and rotation over window, default 0–100. '
            'Model the identifying contour, seams, meaningful interacting components, material highlights and supporting environment. '
            'In a turntable or flythrough, use the camera to reveal different sides or a spatial relationship. '
            'For actions such as exchanging goods or operating a machine, animate the action itself.'
        )
    if reference["medium"] == "mixed":
        rules.append("This film mixes dimensional and illustrated shots. Match the treatment of the relevant shot. "
                     "Use the WebGL model for dimensional shots and illustrated contours for a flat shot.")
    if key == "editorial-cutout":
        rules.append("Articulate pierced silhouettes at paper rivets. Use 12 fps for joint poses, smooth camera slides on "
                     "parallel paper planes, short overshoots, hard holds and backlighting through the holes.")
    if key == "animation-diagram":
        rules.append("Open the subject as a cutaway with a feed, working stations and a destination in view. Follow one object "
                     "along the line, then move in to the working station as the object arrives. Keep the belt, inked room edges "
                     "and leader lines registered. Time the separate machine strokes to the object's arrival.")
    if key == swiss_grid.STYLE_ID:
        rules.extend(swiss_grid.DIRECTION)
    if key == BOLD:
        rules.append(
            'Stage the action with the actual illustrated cast and a colored setting. Each person is an editable kind:shape element '
            'with figure:{actor,gesture,facing,crop}. Actors: chair (woman with bun), broker, dean, agent, clerk, trader. '
            'Gestures: explain, point, offer, receive, listen, celebrate. facing is left or right, crop is full or bust. '
            'Frame at least one prominent character interacting with a brief-specific prop, another person, or the setting. '
            'For economics show people making buying and selling decisions. Draw their goods, changing stock and market surroundings. '
            'A quantitative chart may support the action. Where a brief explicitly excludes people, illustrate the staged objects in this same flat technique.'
        )
    elif reference["medium"] != "volume":
        rules.append("Build the original subject out of layered filled vector contours, cutouts and articulated parts or the supplied images. "
                     "Use compound contours for pierced paper and ink details. Animate subparts on their own tracks. "
                     "Match the reference's amount of detail, background treatment, use of negative space and pose changes.")
    rules.append(
        'For detailed custom art add painting to a kind:shape element in place of drawing: an ordered array of 1–48 '
        'painted pieces. Each piece has d (SVG path data in a 0–100 viewBox), color, optional stroke (width in viewBox units, '
        '0 fills even-odd), surface (flat, ink, paper, foil, luminous), shade (second paint color), pivot:[x,y], swing:degrees, '
        'shift:[dx,dy], window:[startPercent,endPercent], and parent:earlierPieceIndex. Use closed contours for silhouettes, '
        'holes for cut-paper, grain for prints and parent-local poses for joints. '
        'On any painted piece or model part, optional travel:[[percent,amount],...] controls the fraction of its swing/shift '
        'or spin/to inside its window. Use 2–16 stops from 0 to 100 with amounts -2 to 2 for rebounds, reversals, impacts '
        'and held poses. interpolation:smooth|linear|hold selects the in-between. poseFps:1–30 steps only this part. '
        'Keep the surrounding world steady when the reference subject moves.'
    )
    return rules


def choice(value, allowed):
    if value not in allowed:
        fail("needs a supported reference artwork option: " + ", ".join(allowed) + ".")
    return value


def vector(value, length, lower, upper, field):
    if not isinstance(value, list) or len(value) != length:
        fail(f"needs {length} numbers for {field}.")
    return [scalar(n, lower, upper, field=field) for n in value]


def stops(raw, limits, count, name):
    if not isinstance(raw, list) or not 2 <= len(raw) <= count:
        fail(f"needs two to {count} {name} stops.")
    result = []
    for row in raw:
        if not isinstance(row, list) or len(row) != len(limits):
            fail(f"needs {len(limits)} values in each {name} stop.")
        result.append([scalar(n, low, high, field=name) for n, (low, high) in zip(row, limits)])
    if result[0][0] != 0 or result[-1][0] != 100 or any(a[0] >= b[0] for a, b in zip(result, result[1:])):
        fail(f"needs ordered {name} stops from 0 to 100.")
    return result


def pose_timing(raw):
    result = {}
    if "window" in raw:
        a, b = vector(raw["window"], 2, 0, 100, "pose interval")
        if a >= b:
            fail("needs an increasing pose interval.")
        result["window"] = [a, b]
    if "travel" in raw:
        result["travel"] = stops(raw["travel"], [(0, 100), (-2, 2)], 16, "pose")
    if "poseFps" in raw:
        result["poseFps"] = scalar(raw["poseFps"], 1, 30, field="pose frame rate")
    if "interpolation" in raw:
        result["interpolation"] = choice(raw["interpolation"], ("smooth", "linear", "hold"))
    return result


def figure(value):
    if not isinstance(value, dict):
        fail("needs an illustrated actor and gesture.")
    return {"actor": choice(value.get("actor"), ACTORS), "gesture": choice(value.get("gesture"), GESTURES),
            "facing": choice(value.get("facing", "right"), ("left", "right")),
            "crop": choice(value.get("crop", "full"), ("full", "bust"))}


def model(value):
    if not isinstance(value, dict) or not isinstance(value.get("parts"), list) or not 1 <= len(value["parts"]) <= 64:
        fail("needs between one and 64 modeled parts.")
    parts = []
    for i, raw in enumerate(value["parts"]):
        if not isinstance(raw, dict):
            fail("needs a modeled part.")
        mesh = choice(raw.get("mesh"), MESHES)
        part = {"mesh": mesh, "at": vector(raw.get("at"), 3, -8, 8, "position"),
                "size": vector(raw.get("size"), 3, .002, 16, "dimensions"), "color": paint(raw.get("color")),
                "material": choice(raw.get("material", "matte"), MATERIALS)}
        for field, low, high in (("rotation", -360, 360), ("spin", -720, 720), ("to", -8, 8)):
            if field in raw:
                part[field] = vector(raw[field], 3, low, high, field)
        if "parent" in raw:
            part["parent"] = scalar(raw["parent"], 0, i - 1, field="earlier parent index", whole=True)
        part.update(pose_timing(raw))
        if mesh == "lathe":
            profile = raw.get("profile")
            if not isinstance(profile, list) or not 2 <= len(profile) <= 24:
                fail("needs a lathe profile with two to 24 stations.")
            points = [vector(p, 2, -1, 1, "lathe profile") for p in profile]
            if any(p[0] < 0 for p in points) or any(a[1] > b[1] for a, b in zip(points, points[1:])):
                fail("needs nonnegative radii and ordered lathe heights.")
            part["profile"] = points
        if mesh in ("loft", "tube"):
            stations = raw.get("stations")
            if not isinstance(stations, list) or not 2 <= len(stations) <= 32:
                fail("needs two to 32 cross sections in the model.")
            width = 5 if mesh == "loft" else 4
            part["stations"] = [vector(s, width, -1, 1, "cross section") for s in stations]
            if any(min(s[3:]) < 0 for s in part["stations"]):
                fail("needs nonnegative section radii.")
        parts.append(part)
    result = {"parts": parts, "view": vector(value.get("view", [18, 12]), 2, -180, 180, "view angle"),
              "orbit": scalar(value.get("orbit", 0), -180, 180, field="camera orbit")}
    if "light" in value:
        result["light"] = vector(value["light"], 3, -4, 4, "light direction")
        if not any(result["light"]):
            fail("needs a nonzero key light direction.")
    if "projection" in value:
        result["projection"] = choice(value["projection"], ("perspective", "orthographic"))
    if "cameraStops" in value:
        result["cameraStops"] = stops(value["cameraStops"], [(0, 100), (-720, 720), (-89, 89), (.2, 6)] + [(-4, 4)]*3,
                                      8, "camera")
    if "floor" in value:
        floor = value["floor"]
        if not isinstance(floor, dict):
            fail("needs a floor height and color.")
        result["floor"] = {"y": scalar(floor.get("y"), -4, 4, field="floor height"), "color": paint(floor.get("color"))}
    return result


def intrinsic_motion(item):
    if item.get("figure"):
        return [(0, 100)]
    result = []
    for piece in item.get("painting", []):
        if abs(piece.get("swing", 0)) >= 3 or any(abs(v) >= 1 for v in piece.get("shift", [])):
            result.append(piece.get("window", [0, 100]))
    model = item.get("model", {})
    # The model painter uses the authored camera track in preference to its orbit.
    camera = model.get("cameraStops")
    if camera:
        result.extend((a[0], b[0]) for a, b in zip(camera, camera[1:]) if a[1:] != b[1:])
    elif model.get("orbit"):
        result.append((0, 100))
    for part in model.get("parts", []):
        if any(abs(a - b) > .01 for a, b in zip(part["at"], part.get("to", part["at"]))) or any(part.get("spin", [])):
            result.append(part.get("window", [0, 100]))
    return result


def painting(raw):
    if not isinstance(raw, list) or not 1 <= len(raw) <= 48:
        fail("needs one to 48 contours in a painted object.")
    pieces = []
    for i, item in enumerate(raw):
        if not isinstance(item, dict):
            fail("needs a painted contour.")
        d = item.get("d")
        if (not isinstance(d, str) or len(d) > 1536 or not re.fullmatch(r"[Mm][\s\d.,+eEMmLlHhVvCcSsQqTtAaZz-]+", d)
                or not re.search(r"[LlHhVvCcSsQqTtAa]", d) or not re.search(r"\d", d)
                or any(abs(float(n)) > 10000 for n in re.findall(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?", d))):
            fail("needs an SVG contour starting with M and containing a drawn segment.")
        piece = {"d": d, "color": paint(item.get("color")), "surface": choice(item.get("surface", "flat"), SURFACES),
                 "stroke": scalar(item.get("stroke", 0), 0, 20, field="contour stroke width")}
        if "shade" in item:
            piece["shade"] = paint(item["shade"])
        for field in ("pivot", "shift"):
            if field in item:
                piece[field] = vector(item[field], 2, -200, 200, field)
        if "swing" in item:
            piece["swing"] = scalar(item["swing"], -360, 360, field="joint angle")
        if "parent" in item:
            piece["parent"] = scalar(item["parent"], 0, i-1, field="earlier contour index", whole=True)
        piece.update(pose_timing(item))
        pieces.append(piece)
    return pieces


def check_art(key, beats, mode):
    if not key:
        return
    for scene in beats:
        objects = scene["elements"]
        if any(o.get("figure") for o in objects) and key != BOLD:
            fail("uses a character from a different reference film.")
        if key == swiss_grid.STYLE_ID:
            swiss_grid.check_art(scene)
            continue
        if key == BOLD:
            cast = any(o.get("figure") and o["width"] * o["height"] >= .075 for o in objects)
            colors = {p.get("color", o.get("color")) for o in objects for p in [*o.get("painting", []), *o.get("drawing", [])]
                      if p["stroke"] == 0}
            if not cast and len(colors) < 3 and not any(o["kind"] == "image" for o in objects):
                fail("needs an illustrated actor using the reference rig or a detailed, staged cutaway of the brief subject.")
        elif catalog()[key]["medium"] == "volume":
            if not any(o.get("model") and len(o["model"]["parts"]) >= 3 for o in objects):
                fail("needs a modeled subject or setting with independently built parts in the selected 3D medium.")
        elif mode == "typography" and all(o["kind"] == "text" for o in objects):
            continue
        elif not any(o.get("model") or o["kind"] == "image" or any(p["stroke"] == 0 for p in
                     [*o.get("drawing", []), *o.get("painting", [])]) for o in objects):
            # Some films are intentionally sparse line diagrams. Their actual rendered frames get checked below.
            linework = sum(len(o.get("painting", [])) + len(o.get("drawing", [])) for o in objects)
            if linework < 3 and key not in ("doorless-algorithm-manim-canvas", "doorless-engineering-force-diagram", "doorless-structural-load-sketch"):
                fail("needs illustrated contours or supplied artwork staged in the selected medium.")
