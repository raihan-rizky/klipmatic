def insert_layer(layers, layer, before):
    following = set(before)
    index = next((index for index, item in enumerate(layers) if item["id"] in following), len(layers))
    layers.insert(index, layer)


def release_prepared(document, pending, touched):
    layers = document["layers"]
    known = {item["id"] for item in [*layers, *document["groups"]]}
    waiting_targets = {item["id"] for item in pending if item["kind"] != "effect" and item["status"] == "pending"}
    remaining = []
    for item in pending:
        layer = item.get("prepared")
        if layer is None or (layer["targetId"] not in known and layer["targetId"] in waiting_targets):
            remaining.append(item)
        elif layer["id"] not in touched and layer["id"] not in known and (not layer["groupId"] or layer["groupId"] in known):
            insert_layer(layers, layer, item.get("before", []))
            known.add(layer["id"])
    return remaining
