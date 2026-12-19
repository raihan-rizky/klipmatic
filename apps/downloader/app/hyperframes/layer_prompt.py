from __future__ import annotations

import json
from collections.abc import Mapping

from app.errors import JobError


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


def build_scoped_prompt(request: dict, document: dict, image_ids: list[str], fonts: list[str]) -> str:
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
    ]
    if kind == "text":
        rules.append("Use only the supplied fonts. The text size is a fraction of the shorter output dimension, between 0.008 and 0.45.")
    if kind == "motion":
        rules.append("For a 2D actor, patch part.actor.keys or part.actor.color to change its choreography or appearance. "
                     "Keep the actor model and the part style, role and links fixed. For stage art, part.stage can be room, table, or studio. "
                     "For a linked graphic change its layout, opacity, visibility or timing. Its source and target remain attached.")
    if mode == "change":
        rules.append("Edit only targetLayer. Preserve its effect target and group membership.")
    elif kind == "effect":
        if target_context.get("targetId"):
            rules.append("Preserve the supplied effect target.")
        elif data.get("effectTargets"):
            rules.append("For targetId, choose only one of the supplied effectTargets.")
    return "\n".join([
        *rules,
        "REQUEST_DATA:",
        json.dumps(data, ensure_ascii=False, separators=(",", ":")),
    ])


def build_group_prompt(request: dict, document: dict, image_ids: list[str], fonts: list[str]) -> str:
    layers = request["slots"]
    return "\n".join((
        'Edit only the supplied starter members. After the estimate, return one NDJSON record: {"type":"group","patches":[{"id":"member-id","patch":{"text":"..."}}]}.',
        "Return only members and fields that need changing. Keep ID, kind, group membership and effect targets.",
        "Use integer frame timing. Geometry uses fractions of output width and height. Keep all members in the group's time range.",
        "Use only the supplied images and fonts. Return data only.",
        json.dumps({"instruction": request.get("prompt", ""), "output": document["output"],
                    "group": _group_context(document, request["groupId"]),
                    "layers": [{"layer": _layer_context(layer), "editable": sorted(_COMMON_FIELDS | _kind_fields(layer["kind"]))}
                               for layer in layers],
                    "ownedImages": image_ids if any(layer["kind"] == "image" for layer in layers) else [],
                    "fonts": fonts if any(layer["kind"] == "text" for layer in layers) else []}, ensure_ascii=False),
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
