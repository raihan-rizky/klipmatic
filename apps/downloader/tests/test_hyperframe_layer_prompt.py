import io
import json
import uuid

import pytest
from PIL import Image

from app.errors import JobError
from app.hyperframes import inputs, reference_style
from app.hyperframes.layer_prompt import build_group_prompt, build_scoped_prompt, scoped_layer_fields


def layer(layer_id, kind="text", **overrides):
    value = {
        "id": layer_id,
        "name": layer_id,
        "kind": kind,
        "start": 30,
        "end": 180,
        "x": 0.15,
        "y": 0.35,
        "width": 0.7,
        "height": 0.26,
        "opacity": 1,
        "hidden": False,
        "groupId": None,
    }
    if kind == "text":
        value.update(text="A headline", font="Inter", weight=700, size=0.074, color="#ffffff", align="left")
    elif kind == "image":
        value.update(assetId=None, fit="cover")
    elif kind == "shape":
        value.update(shape="rectangle", color="#ffffff")
    elif kind == "background":
        value.update(color="#171812")
    elif kind == "effect":
        value.update(effect="rise", targetId="headline", intensity=0.7)
    value.update(overrides)
    return value


def test_new_prompt_uses_only_local_placement_and_valid_effect_targets():
    neighbors = [layer(f"layer-{index}", x=index / 10, y=index / 20) for index in range(7)]
    neighbors[0]["text"] = "Unrelated long caption " * 80
    document = {
        "version": 1,
        "output": {"width": 1080, "height": 1080, "fps": 30, "duration": 10},
        "layers": neighbors,
        "groups": [{"id": "preset", "name": "Title preset", "start": 0, "end": 300}],
    }
    request = {
        "mode": "new",
        "prompt": "Add a subtle effect to the title",
        "slots": [layer("new-effect", "effect", groupId="preset")],
    }

    prompt = build_scoped_prompt(request, document, ["owned-image"], ["Inter"])
    context = json.loads(prompt.split("REQUEST_DATA:\n", 1)[1])

    assert "Unrelated long caption" not in prompt
    assert "previousComposition" not in prompt
    assert len(context["neighbors"]) == 2
    assert set(context["neighbors"][0]) == {"id", "kind", "x", "y", "start", "end"}
    assert context["requestedLayer"]["id"] == "new-effect"
    assert context["group"]["id"] == "preset"
    assert "fonts" not in context
    assert context["effectTargets"] == [
        {"id": item["id"], "name": item["name"]} for item in neighbors
    ] + [{"id": "preset", "name": "Title preset"}]
    assert context["output"] == document["output"]
    assert "owned-image" not in prompt
    scene_context_prompt = json.dumps({
        "output": document["output"],
        "currentLayers": document["layers"],
        "previousComposition": document,
        "starter": {"style": "A complete starter composition"},
    })
    assert len(prompt.encode("utf-8")) < len(scene_context_prompt.encode("utf-8"))


def test_new_prompt_honors_an_explicit_insertion_reference_and_caps_neighbors():
    document = {
        "output": {"width": 1080, "height": 1920, "fps": 30, "duration": 15},
        "layers": [layer(f"layer-{index}") for index in range(7)],
        "groups": [],
    }
    request = {
        "mode": "new",
        "prompt": "Add a title",
        "slots": [layer("new-title")],
        "beforeId": "layer-3",
    }

    prompt = build_scoped_prompt(request, document, [], ["Inter"])
    context = json.loads(prompt.split("REQUEST_DATA:\n", 1)[1])

    assert [item["id"] for item in context["neighbors"]] == ["layer-1", "layer-2", "layer-3", "layer-4"]


def test_scoped_text_prompt_distinguishes_frame_timing_from_fractional_geometry():
    document = {"output": {"width": 1080, "height": 1920, "fps": 30, "duration": 10}}
    request = {
        "mode": "new",
        "prompt": "Add ATMOSPHERE LOG at x 0.16, y 0.76, width 0.70, height 0.13.",
        "slots": [layer("atmosphere")],
    }

    rules, _ = build_scoped_prompt(request, document, [], ["Inter"]).split("REQUEST_DATA:\n", 1)

    assert "Only start and end use integer frame numbers." in rules
    assert "x and width are fractions of the output width" in rules
    assert "y and height are fractions of the output height" in rules
    assert "x=0.16 stays x=0.16" in rules
    assert "text size is a fraction of the shorter output dimension" in rules


@pytest.mark.parametrize("kind, detail", [
    ("background", "full-bleed base"),
    ("shape", "frame, divider, marker or subject accent"),
    ("image", "contain for a complete logo or UI"),
    ("text", "headline, label or caption"),
    ("effect", "fine grain for print texture"),
    ("action", "starting pose, a visible interaction or state change"),
    ("motion", "existing actor's keyed poses"),
])
def test_each_scoped_edit_kind_refines_only_its_own_layer_by_default(kind, detail):
    target = layer("target", kind)
    request = {"mode": "change", "slots": [target], "expected": target, "prompt": 'Keep “Klipmatic”.'}
    document = {"output": {"width": 1080, "height": 1920, "fps": 30, "duration": 15}, "layers": [target]}
    draft = {"styleProfileId": "doorless-bento-keynote"}

    def prompt(**options):
        return build_scoped_prompt({**request, **options}, document, [], ["Inter"], draft=draft)

    default = prompt()
    enabled, data = default.split("\nREQUEST_DATA:\n", 1)
    disabled, same_data = prompt(refinePrompts=False).split("\nREQUEST_DATA:\n", 1)
    assert default == prompt(refinePrompts=True)
    assert detail in enabled and f"\n{kind.title()} layer." in enabled
    assert enabled.count(" layer. ") == 1
    assert detail not in disabled and "Apply the instruction directly" in disabled
    assert "Only these patch fields are editable" in disabled
    assert data == same_data
    assert json.loads(data)["instruction"] == request["prompt"]


def test_mixed_group_uses_only_present_kinds_and_its_own_style():
    group = {"id": "paper", "styleId": "editorial-cutout", "start": 0, "end": 300}
    layers = [layer("caption", groupId="paper"), layer("shape", "shape", groupId="paper"),
              layer("label", groupId="paper")]
    document = {"output": {"width": 1080, "height": 1920, "fps": 30, "duration": 10},
                "layers": layers, "groups": [group]}
    request = {"mode": "change", "groupId": "paper", "slots": layers, "prompt": "Make the intro quieter"}
    draft = {"styleProfileId": "doorless-bento-keynote"}

    def prompt(**options):
        return build_group_prompt({**request, **options}, document, ["unused-image"], ["Inter"], draft=draft)

    enabled, data = prompt().rsplit("\n", 1)
    disabled, same_data = prompt(refinePrompts=False).rsplit("\n", 1)
    context = json.loads(data)
    assert enabled.count("\nText layer.") == 1 and enabled.count("\nShape layer.") == 1
    assert "Image layer." not in enabled and "Effect layer." not in enabled
    assert "Text layer." not in disabled and "Shape layer." not in disabled
    assert "Keep ID, kind, group membership and effect targets" in disabled
    assert data == same_data and context["ownedImages"] == []
    assert context["selectedStyle"]["id"] == group["styleId"]
    assert [item["layer"]["id"] for item in context["layers"]] == [layer["id"] for layer in layers]

    group["styleId"] = "auto-scene"
    fallback = json.loads(prompt().rsplit("\n", 1)[1])["selectedStyle"]
    assert fallback["id"] == draft["styleProfileId"]


def test_new_ungrouped_layer_gets_the_selected_example_direction_for_every_catalog_style():
    document = {"output": {"width": 1080, "height": 1920, "fps": 30, "duration": 15}}
    request = {"mode": "new", "slots": [layer("caption")], "prompt": "Add the channel name"}
    examples = reference_style.catalog()
    assert examples
    for style_id, example in examples.items():
        result = build_scoped_prompt(request, document, [], ["Inter"], draft={"styleProfileId": style_id})
        style = json.loads(result.split("\nREQUEST_DATA:\n", 1)[1])["selectedStyle"]
        assert style["id"] == style_id and style["direction"], style_id
        assert style["description"] == example["description"], style_id
        assert style["medium"] == example["medium"] and style["techniques"] == example["techniques"], style_id


def test_change_prompt_contains_only_the_target_relevant_group_and_owned_asset():
    target = layer("headline", groupId="preset")
    target["text"] = "Updated headline"
    document = {
        "output": {"width": 1080, "height": 1080, "fps": 30, "duration": 10},
        "layers": [target, layer("unrelated", text="Unrelated long caption " * 80)],
        "groups": [{"id": "preset", "name": "Preset group", "start": 10, "end": 250, "x": 0.1, "y": 0.2}],
    }
    request = {"mode": "change", "prompt": "Make this shorter", "slots": [target], "expected": target, "targetId": "headline"}

    prompt = build_scoped_prompt(request, document, ["owned-image", "other-owned"], ["Inter"])
    context = json.loads(prompt.split("REQUEST_DATA:\n", 1)[1])

    assert "Unrelated long caption" not in prompt
    assert "previousComposition" not in prompt
    assert context["targetLayer"]["id"] == "headline"
    assert context["group"]["id"] == "preset"
    assert context["ownedImages"] == []
    assert context["fonts"] == ["Inter"]
    assert "currentLayers" not in context


def test_change_prompt_includes_a_fixed_effect_target_and_only_its_owned_image():
    target = layer("title-effect", "effect", targetId="headline")
    headline = layer("headline", name="Main title")
    document = {
        "output": {"width": 1080, "height": 1080, "fps": 30, "duration": 10},
        "layers": [headline, target, layer("unrelated", "image", assetId="other-owned")],
        "groups": [],
    }
    request = {"mode": "change", "prompt": "Reduce the motion", "slots": [target], "expected": target, "targetId": target["id"]}

    prompt = build_scoped_prompt(request, document, ["selected-owned", "other-owned"], ["Inter"])
    context = json.loads(prompt.split("REQUEST_DATA:\n", 1)[1])

    assert context["effectTarget"] == {"id": "headline", "name": "Main title", "kind": "text"}
    assert context["ownedImages"] == []
    assert "other-owned" not in prompt


def test_image_request_includes_only_the_selected_owned_asset():
    target = layer("photo", "image", assetId="selected-owned")
    document = {
        "output": {"width": 1080, "height": 1080, "fps": 30, "duration": 10},
        "layers": [target],
        "groups": [],
    }
    request = {"mode": "change", "prompt": "Use the selected image", "slots": [target], "expected": target, "targetId": target["id"]}

    prompt = build_scoped_prompt(request, document, ["selected-owned", "unrelated-owned"], ["Inter"])
    context = json.loads(prompt.split("REQUEST_DATA:\n", 1)[1])

    assert context["ownedImages"] == ["selected-owned"]
    assert "unrelated-owned" not in prompt


def test_effect_edit_includes_its_owned_image_target():
    image = layer("photo", "image", name="Portrait", assetId="image-owned")
    target = layer("photo-effect", "effect", targetId="photo")
    document = {
        "output": {"width": 1080, "height": 1080, "fps": 30, "duration": 10},
        "layers": [image, target],
        "groups": [],
    }
    request = {"mode": "change", "prompt": "Soften the image effect", "slots": [target], "expected": target, "targetId": target["id"]}

    prompt = build_scoped_prompt(request, document, ["image-owned", "unrelated-owned"], ["Inter"])
    context = json.loads(prompt.split("REQUEST_DATA:\n", 1)[1])

    assert context["effectTarget"] == {"id": "photo", "name": "Portrait", "kind": "image", "assetId": "image-owned"}
    assert context["ownedImages"] == ["image-owned"]
    assert "fonts" not in context


def test_new_effect_prompt_preserves_an_explicit_target():
    document = {
        "output": {"width": 1080, "height": 1080, "fps": 30, "duration": 10},
        "layers": [layer("headline")],
        "groups": [],
    }
    request = {
        "mode": "new",
        "prompt": "Add a rise effect",
        "slots": [layer("new-effect", "effect", targetId="headline")],
    }

    prompt = build_scoped_prompt(request, document, [], ["Inter"])
    context = json.loads(prompt.split("REQUEST_DATA:\n", 1)[1])
    editable_line = next(line for line in prompt.splitlines() if line.startswith("Only these patch fields"))
    editable = json.loads(editable_line.split(": ", 1)[1][:-1])

    assert context["requestedLayer"]["targetId"] == "headline"
    assert "Preserve the supplied effect target." in prompt
    assert "targetId" not in editable


def test_scoped_patch_preserves_omitted_values_and_fixed_identity_fields():
    expected = layer("headline", groupId="preset", text="Old headline", hidden=True)

    result = scoped_layer_fields({"id": "headline", "patch": {"text": "Updated headline"}}, expected)

    assert result["text"] == "Updated headline"
    assert (result["start"], result["end"], result["hidden"]) == (30, 180, True)
    assert result["groupId"] == "preset"
    assert result["id"] == "headline"
    assert result["kind"] == "text"


@pytest.mark.parametrize(
    "raw",
    [
        {"id": "different", "patch": {"text": "Changed"}},
        {"id": "headline", "kind": "shape", "patch": {"text": "Changed"}},
        {"id": "headline", "groupId": "other-group", "patch": {"text": "Changed"}},
        {"id": "headline", "patch": {"text": "Changed", "unexpected": True}},
        {"id": "headline", "patch": {"groupId": "other-group"}},
        {"id": "headline", "patch": {"kind": "shape"}},
        {"id": "shape", "patch": {"text": "Not a text layer"}},
    ],
)
def test_scoped_patch_rejects_wrong_identity_and_unknown_fields(raw):
    expected = layer("shape", "shape") if raw["id"] == "shape" else layer("headline", groupId="preset")
    with pytest.raises(JobError):
        scoped_layer_fields(raw, expected)


def test_effect_patch_keeps_its_fixed_target():
    expected = layer("effect", "effect", targetId="headline")

    with pytest.raises(JobError):
        scoped_layer_fields({"id": "effect", "patch": {"targetId": "other-layer"}}, expected)

    result = scoped_layer_fields({"id": "effect", "patch": {"intensity": 0.3}}, expected)
    assert result["targetId"] == "headline"
    assert result["intensity"] == 0.3


def test_new_effect_target_must_be_one_of_the_supplied_valid_targets():
    expected = {
        **layer("effect", "effect", targetId=None),
        "mode": "new",
        "validTargets": ["headline", "preset"],
    }

    assert scoped_layer_fields({"id": "effect", "patch": {"targetId": "headline"}}, expected)["targetId"] == "headline"
    with pytest.raises(JobError):
        scoped_layer_fields({"id": "effect", "patch": {"targetId": "unrelated"}}, expected)

    fixed = {**expected, "targetId": "headline"}
    with pytest.raises(JobError):
        scoped_layer_fields({"id": "effect", "patch": {"targetId": "preset"}}, fixed)


def _png_bytes():
    image = Image.new("RGB", (4, 4), color=(20, 40, 60))
    output = io.BytesIO()
    image.save(output, format="PNG")
    return output.getvalue()


class FakeCursor:
    def __init__(self, rows=(), row=None):
        self.rows = rows
        self.row = row

    def fetchall(self):
        return self.rows

    def fetchone(self):
        return self.row


class FakeConn:
    def __init__(self, rows):
        self.rows = rows
        self.queries = []

    def execute(self, query, params=()):
        self.queries.append((query, params))
        if "select id, asset_id, path, mime_type, snapshot_key, sha256" in query:
            if "asset_id::text = any(%s)" in query:
                selected = set(params[-1])
                return FakeCursor([row for row in self.rows if row[1] in selected])
            return FakeCursor(self.rows)
        if "from media_assets a" in query:
            return FakeCursor(row=None)
        raise AssertionError(f"Unexpected query: {query}")

    def commit(self):
        pass

    def rollback(self):
        pass


class FakeStorage:
    def __init__(self, objects):
        self.objects = objects
        self.reads = []

    def get_bytes(self, key):
        self.reads.append(key)
        return self.objects[key]


def test_prepare_inputs_filters_owned_revision_rows_before_storage_reads(monkeypatch):
    monkeypatch.setattr(inputs, "assert_lease", lambda *_args: None)
    data = _png_bytes()
    digest = __import__("hashlib").sha256(data).hexdigest()
    owned_id = str(uuid.uuid4())
    expired_id = str(uuid.uuid4())
    rows = [
        ("input-owned", owned_id, "images/owned-input.png", "image/png", "snapshots/owned", digest),
        ("input-expired", expired_id, "images/expired.png", "image/png", None, "0" * 64),
    ]
    conn = FakeConn(rows)
    storage = FakeStorage({"snapshots/owned": data})
    job = type("JobStub", (), {"project_id": "project", "user_id": "user"})()

    assets = inputs.prepare_inputs(conn, job, storage, "revision", asset_ids={owned_id})

    assert [asset["path"] for asset in assets] == ["images/owned-input.png"]
    assert storage.reads == ["snapshots/owned"]
    assert "asset_id::text = any(%s)" in conn.queries[0][0]
    assert conn.queries[0][1][-1] == [owned_id]


def test_prepare_inputs_empty_filter_skips_all_reads_and_none_preserves_old_query(monkeypatch):
    monkeypatch.setattr(inputs, "assert_lease", lambda *_args: None)
    conn = FakeConn([])
    storage = FakeStorage({})
    job = type("JobStub", (), {"project_id": "project", "user_id": "user"})()

    assert inputs.prepare_inputs(conn, job, storage, "revision", asset_ids=set()) == []
    assert "asset_id::text = any(%s)" in conn.queries[-1][0]
    assert conn.queries[-1][1][-1] == []

    assert inputs.prepare_inputs(conn, job, storage, "revision") == []
    assert "asset_id::text = any(%s)" not in conn.queries[-1][0]
