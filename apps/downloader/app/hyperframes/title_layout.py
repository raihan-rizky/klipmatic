"""Fit a role-directed title around the visible artwork in composition coordinates."""
import math

from app.hyperframes.brief_art import fail


def vertical_bounds(layer, aspect):
    keys = layer.get("keyframes") or [[0, 0, 0, 1, 0, 1, 1]]
    center = layer["y"] + layer["height"] / 2
    extent = layer["height"] / 2
    if any(key[4] for key in keys):
        extent = math.hypot(layer["width"] * aspect, layer["height"]) / 2
    reach = extent * max(key[3] for key in keys)
    return center + min(k[2] for k in keys) - reach, center + max(k[2] for k in keys) + reach


def title_region(role, layers, group, output, *, placement=None, preserve_pose=False):
    if placement not in (None, "above", "below"):
        fail("needs a title placement above or below the artwork.")
    primary = role == "primary"
    width, size = (.70, .15) if primary else (.80, .086)
    aspect = output["width"] / output["height"]
    height = min(.29, max(.13, 1.9 * size * min(aspect, 1)))
    regions = {"below": .94 - height, "above": .06}
    artwork = [layer for layer in layers if layer["kind"] in ("shape", "image", "text")
               and not layer["hidden"] and "link" not in layer]
    candidates = [placement] if placement else list(regions)
    if not artwork:
        return {"x": (1 - width) / 2, "y": regions[placement] if placement else (.5 - height / 2),
                "width": width, "height": height, "size": size}
    bounds = [vertical_bounds(layer, aspect) for layer in artwork]
    top, bottom = min(b[0] for b in bounds), max(b[1] for b in bounds)
    camera = group.get("camera") or {}
    pad = .025 + (camera.get("amount", 0) if camera.get("move") != "locked" else 0)
    gaps = {"below": regions["below"] - bottom, "above": top - regions["above"] - height}
    side = next((side for side in candidates if gaps[side] >= pad), max(candidates, key=gaps.get))
    if gaps[side] < pad:
        if preserve_pose:
            fail("needs a clear title band around the recurring object's incoming pose.")
        # Reserve one band. Scale the whole drawing uniformly, including motion
        # offsets, so rigid parts keep their proportions and contact points.
        low, high = (.03, regions[side] - pad) if side == "below" else (regions[side] + height + pad, .97)
        scale = min(1, (high - low) / max(.001, bottom - top))
        offset = (low + high - (bottom + top) * scale) / 2
        for layer in artwork:
            if min(layer["width"], layer["height"]) * scale < .005:
                fail("needs more space between the requested title and the moving artwork.")
            layer.update(x=.5 + (layer["x"] - .5) * scale, y=offset + layer["y"] * scale,
                         width=layer["width"] * scale, height=layer["height"] * scale)
            if "keyframes" in layer:
                layer["keyframes"] = [[k[0], k[1] * scale, k[2] * scale, *k[3:]] for k in layer["keyframes"]]
    elif side == "below":
        regions[side] = min(regions[side], bottom + pad + .045)
    else:
        regions[side] = max(regions[side], top - pad - .045 - height)
    return {"x": (1 - width) / 2, "y": regions[side], "width": width, "height": height, "size": size}
