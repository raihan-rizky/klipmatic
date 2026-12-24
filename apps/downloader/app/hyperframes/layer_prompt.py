from __future__ import annotations

import json
from collections.abc import Iterable, Mapping

from app.errors import JobError
from app.hyperframes import reference_style
from app.hyperframes.brief_profiles import profiles, style_rules


EFFECTS = ("rise", "focus", "grain", "snap", "wipe", "bounce", "heartbeat")
SHAPES = ("rectangle", "ellipse", "triangle", "grid", "shade")

_COMMON_FIELDS = frozenset({
    "name", "start", "end", "x", "y", "width", "height", "opacity", "hidden",
})
_KIND_FIELDS = {
    "background": frozenset({"color"}),
    "shape": frozenset({"shape", "color"}),
    "image": frozenset({"assetId", "fit"}),
    "text": frozenset({"text", "font", "weight", "size", "color", "align"}),
    "effect": frozenset({"effect", "intensity"}),
    "action": frozenset({"visual"}),
    "motion": frozenset({"part"}),
}
_LAYERS_FIELDS = frozenset({"id", "kind", "name", "groupId", *_COMMON_FIELDS})
_LAYER_CONTEXT_FIELDS = (
    "id", "name", "kind", "groupId", "start", "end", "x", "y", "width", "height", "opacity", "hidden",
)
_GROUP_CONTEXT_FIELDS = (
    "id", "name", "styleId", "presentation", "start", "end", "x", "y", "scale", "opacity", "hidden",
)
_NEIGHBOR_FIELDS = ("id", "kind", "x", "y", "start", "end")

_KIND_RULES = {
    "shape": "Use a supported shape: " + ", ".join(SHAPES) + ".",
    "image": "Image fit is cover or contain.",
    "text": "Use only the supplied fonts. The text size is a fraction of the shorter output dimension, between 0.008 and 0.45.",
    "effect": "Use a supported effect: " + ", ".join(EFFECTS) + ". Intensity is between 0 and 1.",
    "action": "When changing an action, return the complete visual object with supported actor models, poses and links.",
    "motion": (
        "For a 2D actor, patch part.actor.keys or part.actor.color to change its choreography or appearance. "
        "Keep the actor model and the part style, role and links fixed. For stage art, part.stage can be room, table, or studio. "
        "For a linked graphic change its layout, opacity, visibility or timing. Its source and target remain attached."
    ),
}

_LAYER_REFINEMENT = {
    "background": (
        "Background layer. Make the base read from the first visible frame. Use a style-matched surface color and "
        "opacity that keep the foreground legible. Keep a full-bleed base through its shot and leave the focus to the subject."
    ),
    "shape": (
        "Shape layer. Give the prop a job as a frame, divider, marker or subject accent. Match the style's geometry, "
        "alignment and spacing. Keep the silhouette distinct from its background and preserve registered parts and links. "
        "Place timed accents at the relevant beat while keeping structural shapes in view."
    ),
    "image": (
        "Image layer. Treat the supplied artwork as the focal image when the edit calls for a hero. Frame the identifying "
        "detail to suit the style. Use contain for a complete logo or UI and cover only where cropping preserves the subject. "
        "Keep brand proportions and give the image enough screen time to register."
    ),
    "text": (
        "Text layer. Decide if the line is a headline, label or caption. Match the style's type hierarchy, font, weight and "
        "alignment using the available fonts. Fit the actual words at a readable size and with strong foreground contrast. "
        "Keep essential social copy clear of platform controls in portrait and leave time to read it."
    ),
    "effect": (
        "Effect layer. Use an available treatment that fits the style, such as fine grain for print texture or a short "
        "snap for a hard graphic reveal. Tie its timing and intensity to the visible hit or reveal. Keep the subject "
        "and text readable through the effect. Honor the existing target and keep ambient texture subordinate."
    ),
    "action": (
        "Action layer. Choreograph a readable starting pose, a visible interaction or state change, and a settled result. "
        "Use the established actors and props and place the decisive gesture where the viewer can see its cause and effect. "
        "Match the style's balance of movement and holds."
    ),
    "motion": (
        "Motion layer. Fit an existing actor's keyed poses and accents to the scene's rhythm. Ease into a landing, hold "
        "a meaningful pose, or step the movement when it suits the style. For stage or linked graphics, keep the setting "
        "or pointer registered to its moving parts and preserve its role in the scene."
    ),
}


def _refinement_rules(request: Mapping, kinds: Iterable[str]) -> tuple[str, ...]:
    if request.get("refinePrompts") is False:
        return ("Apply the instruction directly within the supplied layer scope and style.",)
    return (
        "Refine missing creative details in the instruction using the selected style and existing group. Follow explicit "
        "wording, facts, language, brand assets, placement and timing. Use the example's techniques on the user's own "
        "content. Apply each direction only to members of that kind and only through the listed editable fields.",
        *(_LAYER_REFINEMENT[kind] for kind in kinds),
    )


def _selected_style(group, draft, starter, fonts):
    draft = draft or {}
    group_style = (group or {}).get("styleId")
    if group_style in ("auto", "auto-scene"):
        group_style = None
    style_id = (group_style or draft.get("styleProfileId") or draft.get("motionStyleId")
                or draft.get("layerStyleId") or draft.get("starterId"))
    if not style_id:
        return None
    profile = next((entry for (key, _), entry in profiles().items() if key == style_id), None)
    if profile:
        style = {"id": style_id, "name": profile["name"], **style_rules(profile, fonts)}
        reference = reference_style.catalog().get(style_id)
        if reference:
            style.update({key: reference[key] for key in ("medium", "techniques", "description")})
        return style
    if starter and starter.get("id") == style_id:
        return {key: starter[key] for key in ("id", "name", "description", "palette", "display", "weight") if key in starter}
    return {"id": style_id}


def _invalid(message: str):
    raise JobError("COMPOSITION_INVALID", message, terminal=True)


def _kind_fields(kind: str) -> frozenset[str]:
    fields = _KIND_FIELDS.get(kind)
    if fields is None:
        _invalid("Jenis lapisan untuk permintaan terarah tidak valid.")
    return fields


def _layer_context(layer: Mapping) -> dict:
    kind = layer.get("kind")
    fields = _kind_fields(kind)
    if kind == "effect":
        fields = fields | {"targetId"}
    return {
        key: layer[key]
        for key in (*_LAYER_CONTEXT_FIELDS, *sorted(fields))
        if key in layer
    }


def _group_context(document: Mapping, group_id) -> dict | None:
    if not group_id:
        return None
    for group in document.get("groups", []):
        if group.get("id") == group_id:
            return {key: group[key] for key in _GROUP_CONTEXT_FIELDS if key in group}
    return None


def _effect_target_context(document: Mapping, target_id) -> dict | None:
    if not target_id:
        return None
    for layer in document.get("layers", []):
        if layer.get("id") == target_id and layer.get("kind") != "effect":
            fields = ("id", "name", "kind", "assetId") if layer.get("kind") == "image" else ("id", "name", "kind")
            return {key: layer[key] for key in fields if key in layer}
    for group in document.get("groups", []):
        if group.get("id") == target_id:
            return {key: group[key] for key in ("id", "name") if key in group}
    return None


def _effect_targets(document: Mapping) -> list[dict]:
    targets = [
        {key: layer[key] for key in ("id", "name") if key in layer}
        for layer in document.get("layers", [])
        if layer.get("kind") != "effect"
    ]
    targets.extend(
        {key: group[key] for key in ("id", "name") if key in group}
        for group in document.get("groups", [])
    )
    return targets


def _insertion_index(request: Mapping, slot: Mapping, layers: list[dict]) -> int:
    for key in ("insertionIndex", "insertIndex"):
        value = request.get(key)
        if type(value) is int:
            return max(0, min(len(layers), value))

    positions = {layer.get("id"): index for index, layer in enumerate(layers)}
    before_ids = []
    for source in (request, slot):
        before_id = source.get("beforeId")
        if isinstance(before_id, str):
            before_ids.append(before_id)
        before = source.get("before")
        if isinstance(before, str):
            before_ids.append(before)
        elif isinstance(before, list):
            before_ids.extend(item for item in before if isinstance(item, str))
    for before_id in before_ids:
        if before_id in positions:
            return positions[before_id]

    for source in (request, slot):
        after_id = source.get("afterId")
        if isinstance(after_id, str) and after_id in positions:
            return positions[after_id] + 1
    # New single-layer runs append after existing rows unless they specify an anchor.
    return len(layers)


def _owned_images(kind: str, layer: Mapping, image_ids: list[str]) -> list[str]:
    if kind != "image":
        return []
    asset_id = layer.get("assetId")
    available = list(dict.fromkeys(item for item in image_ids if isinstance(item, str)))
    if asset_id is None:
        return available
    return [asset_id] if asset_id in available else []


def build_scoped_prompt(request: dict, document: dict, image_ids: list[str], fonts: list[str], *, draft=None, starter=None) -> str:
    """Build a compact add/edit request without serializing the full composition."""
    if not isinstance(request, dict) or request.get("mode") not in ("new", "change"):
        _invalid("Permintaan terarah harus menambahkan atau mengubah satu lapisan.")
    slots = request.get("slots")
    if not isinstance(slots, list) or len(slots) != 1 or not isinstance(slots[0], dict):
        _invalid("Permintaan terarah harus berisi tepat satu lapisan.")
    if not isinstance(document, dict) or not isinstance(document.get("output"), dict):
        _invalid("Pengaturan output komposisi tidak tersedia.")
    layers = document.get("layers", [])
    groups = document.get("groups", [])
    if not isinstance(layers, list) or not isinstance(groups, list):
        _invalid("Daftar lapisan atau grup komposisi tidak valid.")

    mode = request["mode"]
    slot = slots[0]
    target = request.get("expected") if mode == "change" else slot
    if not isinstance(target, dict):
        _invalid("Lapisan yang dipilih tidak tersedia.")
    if mode == "change" and target.get("id") != request.get("targetId", slot.get("id")):
        _invalid("Target perubahan tidak cocok dengan lapisan yang dipilih.")
    if mode == "change" and any(target.get(key) != slot.get(key) for key in ("id", "kind", "groupId")):
        _invalid("Slot perubahan tidak cocok dengan lapisan yang dipilih.")

    target_context = _layer_context(target)
    if not isinstance(target_context.get("id"), str):
        _invalid("ID lapisan untuk permintaan terarah tidak valid.")
    kind = target_context["kind"]
    image_inputs = _owned_images(kind, target_context, image_ids)
    group = _group_context(document, target_context.get("groupId"))
    data = {
        "mode": mode,
        "instruction": request.get("prompt") if isinstance(request.get("prompt"), str) else "",
        "output": document["output"],
        "ownedImages": image_inputs,
    }
    style = _selected_style(group, draft, starter, fonts)
    if style:
        data["selectedStyle"] = style
    if kind == "text":
        data["fonts"] = list(dict.fromkeys(font for font in fonts if isinstance(font, str)))

    if mode == "change":
        data["targetLayer"] = target_context
        data["group"] = group
        if kind == "effect":
            effect_target = _effect_target_context(document, target_context.get("targetId"))
            if effect_target and effect_target.get("kind") == "image":
                asset_id = effect_target.get("assetId")
                if asset_id in image_ids:
                    data["ownedImages"] = [asset_id]
                else:
                    effect_target.pop("assetId", None)
            data["effectTarget"] = effect_target
    else:
        index = _insertion_index(request, slot, layers)
        left = layers[max(0, index - 2):index]
        right = layers[index:index + 2]
        data["requestedLayer"] = target_context
        data["group"] = group
        data["neighbors"] = [
            {key: layer[key] for key in _NEIGHBOR_FIELDS if key in layer}
            for layer in (*left, *right)
        ]
        if kind == "effect":
            data["effectTargets"] = _effect_targets(document)

    editable = sorted(_COMMON_FIELDS | _kind_fields(kind))
    if kind == "effect" and mode == "new" and not target_context.get("targetId") and data.get("effectTargets"):
        editable.append("targetId")
    contract = {
        "type": "layer",
        "layer": {"id": target_context.get("id"), "patch": {}},
    }
    rules = [
        "After the estimate, return exactly one JSON object for the layer on its own line. No commentary.",
        "The object must match this response shape: " + json.dumps(contract, ensure_ascii=False, separators=(",", ":")),
        "Only these patch fields are editable: " + json.dumps(editable, ensure_ascii=False, separators=(",", ":")) + ".",
        "Keep the supplied layer id, kind, and group membership fixed.",
        "Omitted fields stay unchanged. Only start and end use integer frame numbers.",
        "Use 0 <= start < end <= duration * fps.",
        "For geometry, x and width are fractions of the output width, and y and height are fractions of the output height. "
        "Keep supplied decimal fractions as given. For example, x=0.16 stays x=0.16 at any resolution.",
        "Use x and y between -2 and 2, and width and height between 0.005 and 2.",
        "Never return code, URLs, or Markdown.",
        "Use only the supplied owned image IDs.",
        "Use the supplied selectedStyle and group to match the existing visual treatment.",
    ]
    if kind in _KIND_RULES:
        rules.append(_KIND_RULES[kind])
    if mode == "change":
        rules.append("Edit only targetLayer. Preserve its effect target and group membership.")
    elif kind == "effect":
        if target_context.get("targetId"):
            rules.append("Preserve the supplied effect target.")
        elif data.get("effectTargets"):
            rules.append("For targetId, choose only one of the supplied effectTargets.")
    return "\n".join([
        *rules,
        *_refinement_rules(request, (kind,)),
        "REQUEST_DATA:",
        json.dumps(data, ensure_ascii=False, separators=(",", ":")),
    ])


def build_group_prompt(request: dict, document: dict, image_ids: list[str], fonts: list[str], *, draft=None, starter=None) -> str:
    layers = request["slots"]
    kinds = tuple(dict.fromkeys(layer["kind"] for layer in layers))
    group = _group_context(document, request["groupId"])
    data = {
        "instruction": request.get("prompt", ""), "output": document["output"], "group": group,
        "layers": [{"layer": _layer_context(layer), "editable": sorted(_COMMON_FIELDS | _kind_fields(layer["kind"]))}
                   for layer in layers],
        "ownedImages": image_ids if "image" in kinds else [],
        "fonts": fonts if "text" in kinds else [],
    }
    style = _selected_style(group, draft, starter, fonts)
    if style:
        data["selectedStyle"] = style
    return "\n".join((
        'Edit only the supplied starter members. After the estimate, return one NDJSON record: {"type":"group","patches":[{"id":"member-id","patch":{"text":"..."}}]}.',
        "Return only members and fields that need changing. Keep ID, kind, group membership and effect targets.",
        "Use integer frame timing. Geometry uses fractions of output width and height. Keep all members in the group's time range.",
        "Use only the supplied images and fonts. Return data only.",
        "Use the supplied selectedStyle and group to coordinate matching layers while preserving their roles.",
        *(_KIND_RULES[kind] for kind in kinds if kind in _KIND_RULES),
        *_refinement_rules(request, kinds),
        json.dumps(data, ensure_ascii=False),
    ))


def scoped_layer_fields(raw: dict, expected: dict) -> dict:
    """Validate a scoped layer event and merge its patch over the expected layer."""
    if not isinstance(raw, dict) or not isinstance(expected, dict):
        _invalid("Data lapisan terarah tidak valid.")
    expected_id = expected.get("id")
    kind = expected.get("kind")
    if not isinstance(expected_id, str) or not isinstance(kind, str) or kind not in _KIND_FIELDS:
        _invalid("Lapisan yang dipilih tidak valid.")
    if set(raw) - {"id", "patch", "kind", "groupId"}:
        _invalid("Respons lapisan terarah memuat kolom yang tidak diizinkan.")
    if raw.get("id") != expected_id:
        _invalid("Lapisan yang dihasilkan tidak cocok dengan lapisan yang dipilih.")
    if "kind" in raw and raw["kind"] != kind:
        _invalid("Jenis lapisan tidak boleh diubah.")
    expected_group = expected.get("groupId")
    if "groupId" in raw and raw["groupId"] != expected_group:
        _invalid("Keanggotaan grup tidak boleh diubah.")

    patch = raw.get("patch")
    if not isinstance(patch, dict):
        _invalid("Respons lapisan terarah harus berisi patch.")
    allowed = _COMMON_FIELDS | _kind_fields(kind)
    mode = expected.get("mode")
    valid_targets = expected.get("validTargets")
    if valid_targets is not None and not isinstance(valid_targets, (list, tuple, set, frozenset)):
        _invalid("Pilihan target efek tidak valid.")
    if valid_targets is not None and any(not isinstance(target_id, str) for target_id in valid_targets):
        _invalid("Pilihan target efek tidak valid.")
    if kind == "effect" and mode == "new" and valid_targets is not None and not expected.get("targetId"):
        allowed = allowed | {"targetId"}
    if set(patch) - allowed:
        _invalid("Patch lapisan memuat kolom yang tidak diizinkan untuk jenis ini.")
    if "targetId" in patch:
        target_id = patch["targetId"]
        if valid_targets is None or (target_id is not None and (not isinstance(target_id, str) or target_id not in valid_targets)):
            _invalid("Target efek tidak ada dalam pilihan yang tersedia.")

    layer_fields = _LAYERS_FIELDS | _kind_fields(kind) | {"targetId"}
    merged = {key: value for key, value in expected.items() if key in layer_fields}
    merged.update(patch)
    merged["id"] = expected_id
    merged["kind"] = kind
    merged["groupId"] = expected_group
    return merged
