"""Compile physical dependencies to ordinary, individually editable 2D tracks."""

from app.hyperframes.brief_art import animation_keys, fail, identifier, scalar


MOTION_PROTOCOL = (
    'For every physical action, identify the driver, contact point, driven parts, and what stays fixed. '
    'In intent set coupling to "interlock" for a zipper or sliding toothed seam, "gears" for two meshing gears, '
    '"drive" for other directly coupled moving parts, or omit it for independent motion. '
    'Show a force acting on the next part at contact. Preserve attachment points, physical travel, and the final state. '
    'Use one continuous shot for one mechanism unless the brief asks for multiple shots.',
    'For coupling interlock or gears, put a mechanism object on the scene, alongside elements. It generates the actual '
    'editable vector parts. Use elements:[] unless there are other objects. Use one or two subject IDs for the whole '
    'assembly, or a third for the supporting fabric. Each listed ID must be used by a part. '
    'Use the same subject ID for both parts if there is only one. '
    'For a sliding seam use mechanism:{type:"interlock",driver:"subjectId",follower:"subjectId",support:"subjectId",'
    'start:0,end:100,fabric:"#183B65",teeth:"#FFE5A3",slider:"#E74429"}. '
    'Start and end are percentages closed, 0 open and 100 closed. Opening reverses them. '
    'Use optional direction up (default), down, left, right for the CLOSING direction. '
    'For external gears use mechanism:{type:"gears",driver:"subjectId",follower:"subjectId",'
    'teeth:[16,10],degrees:180,primary:"#1F5470",secondary:"#ED6728"}. '
    'Use 8–20 teeth per wheel, positive degrees clockwise, up to one turn. '
    'Choose colors to suit the brief against the background. The engine computes all part shapes, positions, timing '
    'and matching contact sounds. Never draw duplicate parts or add unrelated explanatory labels.',
    'For other coupled motion give the driver ordinary keyframes. Instead of independent keys on a follower use '
    'drivenBy:{id:"driverElementId",channel:"x",range:[0,0.3],travel:[0,0,90]}. '
    'Channel is x, y (driver keyframe offsets in output fractions), or rotation (degrees). Range gives the input at '
    'which the follower starts and finishes. Travel gives the follower’s total x offset, y offset and rotation degrees. '
    'It stays still before contact, follows progress, holds at the stop, and retraces if reversed. '
    'Use the same driver for multiple followers. Keep its path linear between keys. Use moveWith for rigid translation. '
    'For a direct push align the two boxes on one axis, leaving a short gap. Set contact:true in drivenBy. '
    'The follower starts at edge contact, travels the remaining distance, and releases on return. '
    'Use contact:false to preserve a deliberate offset in a non-contact transmission.',
)


def contact_keys(parent, item, axis, direction):
    """Use the staged edges, not the model's estimate in illustration units."""
    pos, size, cross, extent = ("x", "width", "y", "height") if axis == 1 else ("y", "height", "x", "width")
    if min(parent[cross] + parent[extent], item[cross] + item[extent]) <= max(parent[cross], item[cross]):
        fail("needs the driver and pushed part on the same rail.")
    gap = (item[pos] - parent[pos] - parent[size] if direction > 0
           else item[pos] + item[size] - parent[pos])
    if direction * gap < -1e-6:
        fail("needs the two parts side by side before contact, without an initial overlap.")
    keys = parent["keyframes"]
    if any(k[3:5] != [1, 0] or k[3 - axis] != 0 for k in keys):
        fail("needs a straight translation for a direct push.")
    # Insert the actual crossing on both tracks, on the same integer tick.
    # This avoids penetration between keys even on the return stroke.
    split = []
    for a, b in zip(keys, keys[1:]):
        split.append(a)
        if min(a[axis], b[axis]) + 1e-7 < gap < max(a[axis], b[axis]) - 1e-7:
            ratio = (gap - a[axis]) / (b[axis] - a[axis])
            at = round(a[0] + ratio * (b[0] - a[0]))
            if at <= a[0] or at >= b[0]:
                fail("needs enough time for contact before the next key.")
            middle = [at, *(p + (q - p) * ratio for p, q in zip(a[1:], b[1:]))]
            middle[axis] = gap
            split.append(middle)
    parent["keyframes"] = animation_keys([*split, keys[-1]])
    result = []
    for key in parent["keyframes"]:
        shift = direction * max(0, (key[axis] - gap) * direction)
        if item[pos] + shift < -1e-6 or item[pos] + item[size] + shift > 1.000001:
            fail("needs space for the pushed part throughout the stroke.")
        row = [key[0], 0, 0, 1, 0, 1, 1]
        row[axis] = shift
        result.append(row)
    return result


def resolve_drives(by_id, drives):
    """Bake transmissions after staging, attachment fitting and timing changes."""
    contacts = set()
    for name, drive in drives.items():
        item = by_id[name]
        driver = identifier(drive.get("id"))
        parent = by_id.get(driver)
        if not parent or driver in drives or not parent.get("keyframes") or "link" in parent or parent["kind"] == "text":
            fail("needs a driver with motion keyframes in the same scene.")
        channel = drive.get("channel")
        limits, travel = drive.get("range"), drive.get("travel")
        if (channel not in ("x", "y", "rotation") or not isinstance(limits, list) or len(limits) != 2
                or not isinstance(travel, list) or len(travel) != 3):
            fail("needs a drivenBy channel x, y or rotation, two range endpoints and travel [dx,dy,degrees].")
        axis = {"x": 1, "y": 2, "rotation": 4}[channel]
        bound = 360 if axis == 4 else .8
        start, end = [scalar(v, -bound, bound, field="drive range") for v in limits]
        if abs(end - start) < 1e-6:
            fail("needs two distinct endpoints for a drive.")
        dx = scalar(travel[0], -.8, .8, field="follower horizontal travel")
        dy = scalar(travel[1], -.8, .8, field="follower vertical travel")
        degrees = scalar(travel[2], -360, 360, field="follower rotation")
        push = (axis in (1, 2) and degrees == 0 and travel[2 - axis] == 0 and
                abs(travel[axis - 1] - (end - start)) < .00001)
        contact = drive.get("contact", push)
        if not isinstance(contact, bool) or (contact and (axis == 4 or degrees)):
            fail("needs contact only for direct linear travel.")
        if contact:
            keys_out = contact_keys(parent, item, axis, 1 if end > start else -1)
        else:
            keys_out = transmission_keys(parent["keyframes"], axis, start, end, dx, dy, degrees)
        if all(key[1:] == keys_out[0][1:] for key in keys_out):
            fail("needs a driven part that actually moves within the driver's range.")
        item["keyframes"] = animation_keys(keys_out)
        item["easing"] = parent["easing"] = "linear"
        for a, b in zip(keys_out, keys_out[1:]):
            if a[1:5] != b[1:5]:
                contacts.update((a[0], b[0]))
    return sorted(at for at in contacts if at < 98)


def transmission_keys(keys, axis, start, end, dx, dy, degrees):
    samples = {key[0]: key[axis] for key in keys}
    for a, b in zip(keys, keys[1:]):
        for boundary in (start, end):
            if min(a[axis], b[axis]) < boundary < max(a[axis], b[axis]):
                fraction = (boundary - a[axis]) / (b[axis] - a[axis])
                at = round(a[0] + (b[0] - a[0]) * fraction)
                if at in samples:
                    fail("needs more time between contact points on the driver.")
                samples[at] = boundary
    result = []
    for at, value in sorted(samples.items()):
        progress = max(0, min(1, (value - start) / (end - start)))
        result.append([at, dx * progress, dy * progress, 1, degrees * progress, 1, 1])
    return result
