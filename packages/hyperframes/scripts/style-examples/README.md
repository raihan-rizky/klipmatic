# Styles picker examples

Each entry in the category modules pairs a Luna profile with an illustrated scene, an Indonesian description and a poster frame. The two Rubah Kecil examples share the character in `fox.mjs`. Edit the scene whose ID matches the profile’s `sourceId`, or its `id` for a featured style.

Run these commands from the repository root with the locked dependencies installed and Chrome available. The renderer accepts both forms of the ID. Set `CHROME_PATH` or `BUN_BIN` when those executables live outside their default locations.

```sh
bun packages/hyperframes/scripts/style-examples/check-sources.ts
node packages/hyperframes/scripts/style-examples/render.mjs before-after-ux-slider bento-keynote
python packages/hyperframes/scripts/style-examples/audit.py --sheets ./output/style-review
```

The editor renderer draws the first 150 frames of each 1080 × 1920 composition. The encoder writes a silent five-second MP4 at 432 × 768. The WebP comes from the specified frame. Both files share a content revision in `apps/web/public/style-examples/`. Commit the new files and `packages/hyperframes/assets/style-examples.json` together.

Omit the IDs to render the whole catalog. Pass `--missing` to render entries absent from the manifest. The offline audit uses OpenCV, NumPy and Pillow to decode each clip and make contact sheets.

With the editor running locally, exercise selection, playback, recovery, Apply and reopen using a fresh browser session.

```sh
node packages/hyperframes/scripts/style-examples/check-picker.mjs http://127.0.0.1:3000 --all --errors
```

The original illustrations and motion are authored in the scene modules. The included Fluent Emoji illustrations are licensed by Microsoft under the MIT license. Their upstream paths are in `artwork/sources.json` and their license is shipped in `apps/web/public/style-examples/FLUENT-LICENSE.txt`. Run `python packages/hyperframes/scripts/style-examples/prepare-art.py` when adding a new Fluent illustration. [Pinned Fluent Emoji source](https://github.com/microsoft/fluentui-emoji/tree/1ffb34c752ecf5d402f04cfb4b392c77f57c54bc)
