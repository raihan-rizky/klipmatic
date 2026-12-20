"""Native 2D artwork for sliding interlocks and external spur gears."""

import math

from app.hyperframes.brief_art import fail, identifier, paint, scalar


# The last tenth of the shot holds the final contact state.
FINISH = 90


def path(commands, color=None, stroke=0):
    result = {"commands": commands, "stroke": stroke}
    if color:
        result["color"] = color
    return result


def rectangle(x, y, width, height):
    return [["M", x, y], ["L", x + width, y], ["L", x + width, y + height], ["L", x, y + height], ["Z"]]


def ring(cx, cy, radius):
    k = radius * .552285
    return [
        ["M", cx + radius, cy], ["C", cx + radius, cy + k, cx + k, cy + radius, cx, cy + radius],
        ["C", cx - k, cy + radius, cx - radius, cy + k, cx - radius, cy],
        ["C", cx - radius, cy - k, cx - k, cy - radius, cx, cy - radius],
        ["C", cx + k, cy - radius, cx + radius, cy - k, cx + radius, cy], ["Z"],
    ]


def tint(source, target, amount):
    return "#" + "".join(f"{round(int(source[i:i+2], 16) * (1 - amount) + target * amount):02x}"
                         for i in (1, 3, 5))


def track(key, name, subject, color, box, drawing, keys=None):
    x, y, width, height = box
    item = {"id": key, "name": name, "subjectId": subject, "kind": "shape", "color": color,
            "x": x, "y": y, "width": width, "height": height, "drawing": drawing}
    if keys:
        item["keyframes"] = [*keys, [100, *keys[-1][1:]]]
    return item


def orient(item, direction, area):
    """Project a vertical part and its displacement into the same illustration box."""
    horizontal = direction in ("left", "right")
    reverse = direction in ("down", "right")

    def map_point(x, y):
        if reverse:
            y = 1 - y
        return [y, x] if horizontal else [x, y]

    x, y = item["x"], item["y"]
    width, height = item["width"], item["height"]
    item["x"], item["y"] = map_point(x, y + height if reverse else y)
    if horizontal:
        item["width"], item["height"] = height, width
    for contour in item["drawing"]:
        for cmd in contour["commands"]:
            for i in range(1, len(cmd), 2):
                cmd[i:i+2] = map_point(*cmd[i:i+2])
    for key in item.get("keyframes", []):
        dx, dy = key[1], -key[2] if reverse else key[2]
        if horizontal:
            dx, dy = dy, dx
        key[1], key[2] = dx * area[0], dy * area[1]
    return item


def tape(side, subject, fabric, thread):
    border = tint(fabric, 0, .38)
    seam = tint(fabric, 255, .14)
    drawing = [path(rectangle(0, 0, 1, 1)), path(rectangle(.77, 0, .23, 1), border),
               path(rectangle(.065, 0, .012, 1), seam), path(rectangle(.205, 0, .006, 1), seam),
               path(rectangle(.95, 0, .05, 1), "#101728")]
    for start in (0, 20):
        stitches = []
        for i in range(start, start + 20):
            stitches.extend([["M", .14, (i + .16) / 40], ["L", .14, (i + .65) / 40]])
        drawing.append(path(stitches, thread, .008))
    if side == "R":
        for contour in drawing:
            for cmd in contour["commands"]:
                if cmd[0] != "Z":
                    cmd[1] = 1 - cmd[1]
    return track(f"tape-{side}", f"Tape {side}", subject, fabric, (0 if side == "L" else .5, 0, .5, 1), drawing)


def tooth_profile(right, metal):
    # Bulb and neck occupy complementary widths on successive half-pitches.
    silhouette = [
        ["M", 0, .16], ["L", .46, .16], ["L", .59, .28], ["L", .80, .28],
        ["L", .86, .065], ["Q", 1, 0, 1, .25], ["L", 1, .75], ["Q", 1, 1, .86, .935],
        ["L", .80, .72], ["L", .59, .72], ["L", .46, .84], ["L", 0, .84], ["Z"],
    ]
    under = tint(metal, 0, .5)
    shine = tint(metal, 255, .60)
    paths = [path(silhouette), path([["M", 0, .7], ["L", .49, .7], ["L", .46, .84], ["L", 0, .84], ["Z"]], under),
             path(rectangle(.065, .25, .32, .096), shine), path(rectangle(.15, .43, .04, .22), under),
             path(rectangle(.872, .18, .075, .105), shine)]
    if right:
        for contour in paths:
            for cmd in contour["commands"]:
                for i in range(1, len(cmd), 2):
                    cmd[i] = 1 - cmd[i]
    return paths


def slider(subject, color, top, bottom):
    shadow = tint(color, 0, .48)
    light = tint(color, 255, .5)
    outline = [
        ["M", .08, 0], ["L", .92, 0], ["Q", 1, 0, .99, .12], ["L", .83, .86],
        ["Q", .8, 1, .65, 1], ["L", .35, 1], ["Q", .2, 1, .17, .86],
        ["L", .01, .12], ["Q", 0, 0, .08, 0], ["Z"],
    ]
    face = [["M", .07, .07], ["L", .93, .07], ["L", .75, .86], ["L", .25, .86], ["Z"]]
    plate = [path(outline, shadow), path(face), path([["M", .12, .13], ["L", .88, .13]], light, .029),
             path([["M", .13, .22], ["L", .26, .74]], light, .018)]
    tab = [["M", .21, .05], ["L", .79, .05], ["L", .99, .88], ["Q", 1, 1, .83, 1],
           ["L", .17, 1], ["Q", 0, 1, .01, .88], ["Z"], *rectangle(.29, .50, .42, .29)]
    keys = [[0, 0, 0, 1, 0, 1, 1], [FINISH, 0, bottom - top, 1, 0, 1, 1]]
    # Independent key arrays keep projection and subsequent edits local to each object.
    yield track("slider", "Slider", subject, color, (.337, top - .081, .326, .158), plate, [k.copy() for k in keys])
    yield track("pull", "Pull tab", subject, color, (.432, top - .024, .136, .143),
                [path(tab), path([cmd.copy() for cmd in tab], shadow, .052),
                 path([["M", .27, .37], ["L", .19, .85]], light, .044)],
                [k.copy() for k in keys])
    yield track("bail", "Slider bail", subject, light, (.457, top - .048, .086, .066),
                [path(rectangle(.04, 0, .92, 1), shadow), path(rectangle(.13, .03, .74, .83), color),
                 path(rectangle(.21, .1, .58, .17))], keys)


def interlock(config, driver, follower, area, ground, pairs):
    direction = config.get("direction", "up")
    if direction not in ("up", "down", "left", "right"):
        fail("needs a closing direction up, down, left or right.")
    support = identifier(config.get("support", follower))
    fabric = paint(config.get("fabric", "#203f6a"))
    metal = paint(config.get("teeth", "#ffdfa0"))
    red = paint(config.get("slider", "#ec4229"))
    start = scalar(config.get("start", 0), 0, 100, field="initial closure")
    end = scalar(config.get("end", 100), 0, 100, field="final closure")
    if abs(start - end) < 5:
        fail("needs visible travel between two different closure percentages.")
    # Along the seam the slider apex travels from 88% to 8.8%. The
    # top of the V stays anchored while its sides keep a constant slope.
    length = .88
    first, last = (length * (1 - .009 * p) for p in (start, end))
    parts = [tape(side, support, fabric, tint(metal, 255, .22)) for side in ("L", "R")]
    slope = .33
    half = slope * length
    opening = [path([["M", 0, 0], ["L", 1, 0], ["L", .5, 1], ["Z"]])]
    opening_keys = [[at, 0, (front - length) / 2, front / length, 0, 1, 1]
                    for at, front in ((0, first), (FINISH, last))]
    for side, sign in (("L", -1), ("R", 1)):
        # Extend the dark webbing along each rail. The inner corner and the
        # first unengaged tooth travel at the same lateral velocity.
        edge = .5 + sign * .115
        triangle = path([["M", 0, 0], ["L", 1, 0], ["L", 0 if sign > 0 else 1, 1], ["Z"]])
        band_keys = [[at, sign * slope * dy, dy, scale, 0, 1, 1] for at, _, dy, scale, *_ in opening_keys]
        parts.append(track(f"rail-{side}", f"Webbing {side}", support, tint(fabric, 0, .38),
                           (min(edge, edge + sign * half), 0, half, length), [triangle], band_keys))
    parts.append(track("opening", "Seam opening", support, ground, (.5 - half, 0, 2 * half, length),
                       opening, opening_keys))
    # Quantize contacts to the native percentage grid. Each tooth translates
    # on its own rail until the apex crosses it, then stays on the centerline.
    pitch = .90 / (2 * pairs)
    contacts = []
    for i in range(2 * pairs):
        center = .997 - pitch * (i + .66)
        crossing = FINISH * (center - first) / (last - first)
        times = [0, FINISH]
        if 0 < crossing < FINISH:
            at = round(crossing)
            if 0 < at < FINISH:
                times.insert(1, at)
                contacts.append(at)
        right = i % 2 == 1
        side = "R" if right else "L"
        number = 1 + i // 2
        keys = []
        for at in times:
            front = first + (last - first) * at / FINISH
            offset = slope * max(0, front - center)
            if at not in (0, FINISH):
                offset = 0
            keys.append([at, offset if right else -offset, 0, 1, 0, 1, 1])
        box = (.48 if right else .397, center - pitch * .65, .123, pitch * 1.30)
        finish = tint(metal, 255, .23) if right else metal
        parts.append(track(f"tooth-{side}-{number}", f"Tooth {side} {number:02}", follower, finish,
                           box, tooth_profile(right, finish), keys if keys[0][1] != keys[-1][1] else None))
    parts.extend(slider(driver, red, first, last))
    return [orient(item, direction, area) for item in parts], sorted(contacts)


def gear_profile(count, phase, color, ground):
    # Unit module, 20 degree pressure angle. The angular thickness at the
    # pitch circle is just under half a pitch to leave running clearance.
    pitch = count / 2
    outer = pitch + .82
    base = pitch * math.cos(math.radians(20))
    root = pitch - 1.05

    def point(angle, radius):
        scale = radius * .499 / outer
        return [round(.5 + scale * math.cos(angle), 6), round(.5 + scale * math.sin(angle), 6)]

    def involute(radius):
        angle = math.acos(base / radius)
        return math.tan(angle) - angle

    half = .48 * math.pi / count + involute(pitch)
    flank = [(half - involute(radius), radius) for radius in (base, pitch, outer)]
    teeth = []
    for i in range(count):
        center = phase + math.tau * i / count
        vertices = [(center - half, root - .14), *((center - angle, r) for angle, r in flank),
                    *((center + angle, r) for angle, r in reversed(flank)), (center + half, root - .14)]
        teeth.extend([["M" if j == 0 else "L", *point(a, r)] for j, (a, r) in enumerate(vertices)])
        teeth.append(["Z"])
    rim = .5 * root / outer
    cutouts = ring(.5, .5, rim)
    for i in range(4):
        cx, cy = point(phase + i * math.pi / 2, root * .62)
        cutouts.extend(ring(cx, cy, rim * .22))
    return [
        *[path(teeth[i:i+45]) for i in range(0, len(teeth), 45)],
        path(cutouts), path(ring(.5, .5, rim * .28), tint(color, 0, .46)),
        path(ring(.5, .5, rim * .14), ground),
        path(ring(*point(phase + math.pi / 4, root * .74), rim * .09), tint(color, 255, .80)),
    ]


def gear_pair(config, driver, follower, area, ground, output):
    counts = config.get("teeth", [16, 10])
    if not isinstance(counts, list) or len(counts) != 2:
        fail("needs two gear tooth counts.")
    large, small = [scalar(n, 8, 20, field="gear teeth", whole=True) for n in counts]
    turn = scalar(config.get("degrees", 180), -360, 360, field="gear rotation")
    if abs(turn) < 10 or abs(turn * large / small) > 720:
        fail("needs visible gear rotation up to two turns on the driven gear.")
    width, height = area[0] * output["width"], area[1] * output["height"]
    module = min(width / (large + small + 3.28), height / (max(large, small) + 2)) * .975
    left = (width - (large + small + 1.64) * module) / 2
    specs = [
        ("driver", "Driving gear", driver, large, paint(config.get("primary", "#17517a")), turn, 0),
        ("driven", "Driven gear", follower, small, paint(config.get("secondary", "#f06b31")),
         -turn * large / small, math.pi + math.pi / small),
    ]
    parts = []
    for key, name, subject, count, color, degrees, phase in specs:
        diameter = module * (count + 1.64)
        box = (left / width, .5 - diameter / (2 * height), diameter / width, diameter / height)
        # Center long sweeps around zero; remove the initial offset from
        # the drawing so the first frame still places a tip in a valley.
        angle = -degrees / 2 if abs(degrees) > 360 else 0
        drawing = gear_profile(count, phase - math.radians(angle), color, ground)
        keys = [[0, 0, 0, 1, angle, 1, 1], [FINISH, 0, 0, 1, degrees + angle, 1, 1]]
        parts.append(track(key, name, subject, color, box, drawing, keys))
        left += count * module
    engagements = max(1, round(abs(turn) * large / 360))
    return parts, [round(i * FINISH / engagements) for i in range(engagements)]


def expand_mechanism(config, subjects, area, ground, output, pairs):
    if not isinstance(config, dict):
        fail("needs a scene mechanism with a type and subject IDs.")
    driver = identifier(config.get("driver", subjects[0]))
    follower = identifier(config.get("follower", subjects[-1]))
    if config.get("type") == "interlock":
        return interlock(config, driver, follower, area, ground, pairs)
    if config.get("type") == "gears":
        return gear_pair(config, driver, follower, area, ground, output)
    fail("needs interlock or gears for a mechanical assembly. Use drivenBy for other motion.")
