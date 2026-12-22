"""Editable poster studies for the Swiss Grid Typography reference."""
import re
from math import cos, radians, sin

from app.hyperframes.brief_art import fail

STYLE_ID = "doorless-swiss-kinetic"
PAPER = "#f4f1ea"
INK = "#0d0d0d"
ORANGE = "#ff3b00"
COBALT = "#2563eb"

_LITERAL = re.compile(
    r'(?:(?:wordmark|judul|teks|title|text)\s*:\s*)?'
    r'(?:"([^"\r\n]{1,64})"|“([^”\r\n]{1,64})”|([^\W_][\w.-]{0,31}))',
    re.I,
)

DIRECTION = (
    "Stage each shot as a Swiss print poster. Use a visible six-column portrait or twelve-column landscape "
    "grid with continuous hairlines and aligned edges. Leave paper between the columns. Make the actual brief "
    "words dominant in heavy, flush-left grotesk type (size at least 0.085). The headline belongs to the poster, "
    "so place it in an editable text element, even when the caption record is omitted.",
    "Use large orange and cobalt printing blocks and a dense counterform occupying a major part of the frame. "
    "Build it from repeated ink strokes, nested open circles, counter-sliding bands or diagonal rules. "
    "Every art layer must follow the brief or the poster's construction. Use different constructions across cuts. "
    "Shift the ink and color plates in opposite directions, then register them to the grid and hold.",
    "For a product or character brief, give the actual subject distinctive contours and animate it independently. "
    "Reserve a clear band for a short headline. The renderer can build the paper grid and moving ink plate "
    "when your illustrated scene does not supply them.",
)


def path(d, color, *, stroke=0, surface="flat", **motion):
    return {"d": d, "color": color, "stroke": stroke, "surface": surface, **motion}


def rect(x, y, width, height):
    return f"M{x} {y}h{width}v{height}h{-width}Z"


def register(dx, dy, start, end, *, swing=0, pivot=None):
    # The contours are drawn at their final registration marks.
    return {"shift": [dx, dy], "swing": swing, "window": [start, end],
            "travel": [[0, 1], [63, -.07], [83, .025], [100, 0]],
            **({"pivot": pivot} if pivot else {})}


def grid(columns):
    vertical = " ".join(f"M{7.5 + 85*i/columns:.3f} 7V91" for i in range(columns + 1))
    horizontal = " ".join(f"M7.5 {y}H92.5" for y in (7, 18, 29, 40, 51, 62, 73, 84, 91))
    return [path(rect(0, 0, 100, 100), PAPER, surface="ink"),
            path(vertical + " " + horizontal, "#d9d1c3", stroke=.10),
            path("M7.5 7H92.5M7.5 91H92.5", "#a49a8b", stroke=.13)]


def arc(x, y, radius, start, end):
    def point(angle):
        return f"{x + radius*cos(radians(angle)):.2f} {y + radius*sin(radians(angle)):.2f}"

    large = int(end - start > 180)
    return f"M{point(start)}A{radius} {radius} 0 {large} 1 {point(end)}"


def ink_columns():
    parts = [
        path(rect(5, 4, 57, 23), ORANGE, **register(-28, 0, 0, 48)),
        path(rect(66, 65, 32, 28), COBALT, **register(26, 0, 8, 64)),
    ]
    for i in range(16):
        x = 11 + i*5.1
        height = 26 + 31 * abs(cos(i*.158))**1.6
        parts.append(path(f"M{x:.2f} {92-height:.2f}V92", INK, stroke=1.72,
                          **register(0, 12 + i*.5, 4 + i*1.5, 48 + i*1.5)))
    return parts


def ink_intervals():
    return [
        path(rect(3, 24, 43, 63), ORANGE, **register(-26, 0, 0, 56)),
        path(rect(67, 7, 31, 30), COBALT, **register(24, 0, 0, 55)),
        *(path(arc(52, 76, 18 + i*3.4, 181 + i*2, 350 - i*2), INK, stroke=1.76,
               **register(14 - i*5, -10 + i*2, 5 + i*2, 58 + i*2, swing=22 - i*4, pivot=[52, 76]))
          for i in range(9)),
    ]


def open_circle():
    return [
        path(rect(5, 64, 31, 31), COBALT, **register(-23, 0, 0, 62)),
        *(path(arc(48, 51, 13 + i*3.35, -19, 275), INK, stroke=1.62,
               **register(0, 0, i*2, 58 + i*2, swing=-54 + i*6, pivot=[48, 51]))
          for i in range(10)),
        path(rect(60, 6, 36, 40), ORANGE, **register(31, -9, 2, 60)),
    ]


def diagonal_rules():
    return [
        path(rect(7, 28, 29, 65), COBALT, **register(-22, 0, 4, 55)),
        path(rect(7, 6, 86, 18), ORANGE, **register(23, 0, 1, 51)),
        *(path(f"M{11 + i*4.1:.2f} 92L{39 + i*4.1:.2f} 18", INK, stroke=1.68,
               **register(0, 0, i*1.8, 51 + i*1.8, swing=-22, pivot=[11 + i*4.1, 92]))
          for i in range(14)),
    ]


def opposing_weights():
    return [
        path(rect(61, 7, 34, 41), ORANGE, **register(29, 0, 3, 63)),
        path(rect(8, 51, 32, 41), COBALT, **register(-29, 0, 3, 63)),
        *(path(arc(33, 47, 6 + i*3.05, 180, 360) + " " + arc(69, 51, 6 + i*3.05, 0, 180),
               INK, stroke=1.58, **register((-1)**i * 22, 0, i*2, 64 + i*2))
          for i in range(8)),
    ]


def poster(output, title, paint, index):
    width, height = output["width"], output["height"]
    portrait = height > width
    if portrait:
        art_x, art_y, art_width = .075, .302, .85
        text_x, text_y, text_width, text_height = .075, .14, .85, .145
    else:
        art_x, art_width = .50, .425
        art_y = (1 - art_width*width/height)/2
        text_x, text_y, text_width, text_height = .075, .345, .425, .30
    advance = .06 if index % 2 == 0 else -.06
    # Keep the wordmark inside the paper edge while its plate slides in the opposite direction.
    keys = [[0, advance, 0, 1, 0, 1, 1], [42, 0, 0, 1, 0, 1, 1], [100, 0, 0, 1, 0, 1, 1]]
    return [
        {"id": "paper-grid", "name": "Kisi kertas", "kind": "shape", "x": 0, "y": 0, "width": 1, "height": 1,
         "painting": grid(6 if portrait else 12)},
        {"id": "ink-plate", "name": "Pelat cetak", "kind": "shape", "subjectId": "title",
         "x": art_x, "y": art_y, "width": art_width, "height": art_width*width/height, "painting": paint()},
        {"id": "heading", "name": "Wordmark", "kind": "text", "subjectId": "title", "text": title,
         "x": text_x, "y": text_y, "width": text_width, "height": text_height, "size": .165 if portrait else .137,
         "font": "Archivo Black", "color": ORANGE if index == 1 else INK, "align": "left", "keyframes": keys},
    ]


def literal_records(brief, output):
    matched = _LITERAL.fullmatch(brief.strip())
    if not matched:
        return None
    title = next(group for group in matched.groups() if group is not None).strip()
    if not re.search(r"[^\W_]", title):
        return None
    acts = (
        ("kolom", "Kolom tinta", ink_columns, 3), ("jarak", "Jarak cetak", ink_intervals, 6),
        ("lingkaran", "Lingkaran terbuka", open_circle, 2), ("diagonal", "Garis diagonal", diagonal_rules, 2),
        ("imbang", "Bobot berlawanan", opposing_weights, 2),
    )
    scenes = [
        {"id": name, "name": label, "weight": weight, "shot": "wide", "subjects": ["title"],
         "before": "Type and ink enter on opposite tracks.", "action": f"{title} registers to the column grid.",
         "payoff": "The poster comes to rest on the grid.", "captions": False, "camera": "locked",
         "palette": {"background": PAPER, "foreground": INK}, "elements": poster(output, title, paint, index)}
        for index, (name, label, paint, weight) in enumerate(acts)
    ]
    return [{"type": "intent", "mode": "typography", "subjects": [{"id": "title", "evidence": title}]},
            {"type": "storyboard", "scenes": scenes}, {"type": "done"}]


def has_headline(objects):
    return any(item["kind"] == "text" and item["size"] >= .085 and item["width"] >= .24 for item in objects)


def ink_strokes(objects):
    large = [item for item in objects if item["width"] * item["height"] >= .12]
    return sum(
        len(re.findall(r"[mM]", piece["d"])) for item in large for piece in item.get("painting", [])
        if piece["stroke"] >= .6
    ) + sum(
        sum(command[0] == "M" for command in piece["commands"])
        for item in large for piece in item.get("drawing", []) if piece["stroke"] >= .005
    )


def supporting_plates(objects, output, index):
    if ink_strokes(objects) >= 6:
        return []
    occupied = {item["id"] for item in objects}

    def layer(key, name, box, pieces):
        suffix = 1
        identifier = key
        while identifier in occupied:
            suffix += 1
            identifier = f"{key}-{suffix}"
        x, y, width, height = box
        return {"id": identifier, "name": name, "kind": "shape", "x": x, "y": y, "width": width, "height": height,
                "painting": pieces}

    aspect = output["width"] / output["height"]
    if aspect < 1:
        width = min(.85, .62 / aspect)
        box = ((1 - width) / 2, .273, width, width * aspect)
    else:
        side = min(.65, .82 / aspect)
        box = ((1 - side) / 2, .09, side, side * aspect)
    builds = (ink_columns, ink_intervals, diagonal_rules, open_circle, opposing_weights)
    return [layer("print-grid", "Kisi kertas", (0, 0, 1, 1), grid(6 if aspect < 1 else 12)),
            layer("print-plate", "Pelat tinta", box, builds[index % len(builds)]())]


def check_art(scene):
    objects = scene["elements"]
    if ((scene["hasCaption"] or any(item["kind"] == "text" for item in objects))
            and not has_headline(objects) and not scene.get("captionAsHeading")):
        fail("needs the Swiss reference's large, editable poster headline.")
    if ink_strokes(objects) < 6:
        fail("needs a substantial Swiss ink plate made from repeated columns, arcs, or diagonal strokes.")
