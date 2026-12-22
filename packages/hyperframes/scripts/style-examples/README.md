# Style examples

The picker serves one poster and one silent H.264 clip for each of the 134 selectable profiles. The 132 Doorless profiles use the animated WebP from the matching upstream gallery card. The two featured profiles use five-second excerpts from the Lemo-Opuscar films *The Disassembly Line* and *Nian Comes to Town*. The source links, licenses and film credits are available in the selected style's detail pane.

## Import and verify

Run these commands from the repository root with FFmpeg, ffprobe, Python, Pillow, numpy and OpenCV installed.

```sh
python packages/hyperframes/scripts/style-examples/import_examples.py
python packages/hyperframes/scripts/style-examples/generation_references.py
python packages/hyperframes/scripts/style-examples/audit.py
node packages/hyperframes/scripts/style-examples/check-picker.mjs http://127.0.0.1:3000 --all --errors
```

The Python commands accept `--cache DIR`. They use the pinned Git trees and check the Git blob ID of each downloaded file and the SHA-256 of each release film. Import runs during catalog authoring. Application builds serve the checked-in files.

The importer preserves the source framing and per-frame timing, including held WebP frames. The three establishing excerpts and two feature-film timestamps are recorded in `upstream.py`. Each manifest record identifies the source file, digest, source frame count, excerpt start, output dimensions, duration, frame count and zero-based poster frame. Newly imported files get a content-derived URL. Keep previously published media and their licenses available for cached editors.

The treatment table pairs an Indonesian poster description with an art direction and an installed display font. The art direction describes the medium, composition and motion for new briefs. The Doorless colors and canonical titles come from each style's upstream JSON. The two Lemo palettes are taken from their film frames.

The audit decodes every output frame, checks its timing against the source, and compares the pixels and poster to that source. It also compares every tile in both rows of each generation reference with the corresponding decoded frame. Pass `--sheets DIR` to export contact sheets. The browser check exercises original-name search, detail, playback, Apply and reopen on desktop and touch viewports using an isolated blank draft.

## Generation and visual review

Applying a film queues its versioned profile on the next generation. The worker sends one JPEG from that film with the brief. The top row shows the selected poster and shots across the picker excerpt. The bottom row follows one movement with close temporal spacing. The manifest records both sets of timestamps and their source digest. The Doorless articulated cast comes from the MIT-licensed Bold Flat Motion demo. The reference directory includes the Doorless notice, both Lemo films' credits, the CC BY 4.0 license and the Fluent notice.

Before saving layers, Chromium draws five frames per shot with the editor painter and fonts. It checks text fit and export validity, then measures visible detail and movement against the selected filmstrip. For illustrated and dimensional subjects it excludes lettering from that measurement. The image-capable reviewer checks the art, movement and brief, and cites a frame pair where the renderer measured visible movement. Accepted shots retain their frame numbers, visual observations and reviewed captions. Luna may revise a rejected take once. A confirmed personal-key generation authorizes one generation and one visual review.

To exercise the worker painter locally, set `BROWSER_EXECUTABLE` to Chromium and build the same browser entry point as the worker image.

```sh
bun build packages/hyperframes/scripts/style-examples/render-take.ts --target browser --outfile /tmp/klipmatic-reference-player.js
export KLIPMATIC_REFERENCE_PLAYER=/tmp/klipmatic-reference-player.js
```

The supply-and-demand storyboard in `apps/downloader/tests/reference_market.py` exercises the Bold Flat cast, painted props, timed gestures and editable captions. The browser MP4 check accepts its compiled composition with `node apps/web/scripts/verify-first-draft.mjs --document PATH --output-dir DIR`.
