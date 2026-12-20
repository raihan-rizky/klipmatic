# Style examples

The picker serves one poster and one silent H.264 clip for each of the 134 selectable profiles. The 132 Doorless profiles use the animated WebP from the matching upstream gallery card. The two featured profiles use five-second excerpts from the Lemo-Opuscar films *The Disassembly Line* and *Nian Comes to Town*. The source links, licenses and film credits are available in the selected style's detail pane.

## Import and verify

Run these commands from the repository root with FFmpeg, ffprobe, Python, Pillow, numpy and OpenCV installed.

```sh
python packages/hyperframes/scripts/style-examples/import_examples.py
python packages/hyperframes/scripts/style-examples/audit.py
node packages/hyperframes/scripts/style-examples/check-picker.mjs http://127.0.0.1:3000 --all --errors
```

Both Python commands accept `--cache DIR`. They use the pinned Git trees and check the Git blob ID of each downloaded file and the SHA-256 of each release film. Import runs during catalog authoring. Application builds serve the checked-in files.

The importer preserves the source framing and per-frame timing, including held WebP frames. The three establishing excerpts and two feature-film timestamps are recorded in `upstream.py`. Each manifest record identifies the source file, digest, source frame count, excerpt start, output dimensions, duration, frame count and zero-based poster frame. Newly imported files get a content-derived URL. Keep previously published media and their licenses available for cached editors.

The treatment table pairs an Indonesian poster description with an art direction and an installed display font. The art direction describes the medium, composition and motion for new briefs. The Doorless colors and canonical titles come from each style's upstream JSON. The two Lemo palettes are taken from their film frames.

The audit decodes every output frame, checks its timing against the source, and compares the pixels and poster to that source. Pass `--sheets DIR` to export contact sheets. The browser check exercises original-name search, detail, playback, Apply and reopen on desktop and touch viewports using an isolated blank draft.
