# Generated sound effects in Klipmatic

## Goal

When someone generates a HyperFrames video, Luna selects and times sound effects from Klipmatic's bundled library in the existing generation request. The library includes at least 100 distinct effects available to Luna and in the editor. The editor shows each cue as an editable sound layer. Play and Render MP4 read the same WAV files and use the same timings and mix. This covers short sound effects for action, reveals, and cuts across Auto, starter, and fixed-preset generation.

Keep cues sparse enough that each sound has a visible reason to play. When a moment has no suitable library sound, leave it quiet. A composition can have zero cues.

## Approaches

- **Luna chooses library effects, selected.** Luna uses the scene context to pick and time cues from the bundled library within the existing generation request. This lets the choice reflect the visible action and uses WAV files served by Klipmatic.
- **Animation rules choose library effects.** Assign a default sound to each supported animation or transition. This is deterministic, but the same treatment can sound repetitive across different scenes.

## Editor behavior

**Sound effects** is on by default for a new generation. The user can switch it off in the prompt settings for a silent version. Save the choice with the generation request so a retry uses the same setting. A selection in the style gallery still uses the same generation action.

```text
Generation settings  [Sound effects ✓]           [Generate preview]

Timeline             0:00                0:05                0:10
  Product reveal       [───────────]
    Whoosh                [─]
  Close-up                            [────────────]
    Click                                 [─]

Properties           Whoosh   Move to   Start   End   Volume   Mute
```

A ready cue can be moved, trimmed, renamed, muted, or deleted, with undo and autosave. Its properties show the sound and volume. **Move to** changes the cue's start while preserving its duration and source offset, and the existing timing controls trim the ends. Under **Add layer → Sound effect**, the user can browse effects by category or search by name, then insert an effect at the playhead. Use the existing editor's keyboard and touch controls for cue editing.

Generated cues appear when their visual scene or preset target is ready. **Render ready layers** freezes the layers and sounds available at the instant it is clicked. Once generation settles, **Render MP4** uses the complete edited mix.

## Sound selection and timing

- Share one catalog between the worker, the editor, and the clip editor's existing media library. The initial collection contains 147 effects across transitions, interface sounds, tones, impacts, footsteps, and Foley. It combines the four original WAVs with 143 distinct Kenney effects released under CC0. Keep the existing catalog IDs and record the source and license for imported sounds. Add a new ID when the audio bytes change so a saved composition always plays the intended sound. [Bundled sound inventory](../../../apps/web/public/presets/sfx/kenney/catalog.json) · [Attributions](../../../apps/web/public/presets/ATTRIBUTIONS.md)
- Give Luna the catalog IDs, names, durations, and descriptions. With Sound effects enabled, request an optional cue list in the existing Luna stream for a full revision. A cue identifies a catalog ID and an onset within a scene, or within the composition for an ungrouped preset. The worker maps onsets to final frames after allocating visual timing. Luna can start a whoosh ahead of a reveal to leave room for its buildup.
- Accept known catalog IDs and valid timings, drop duplicate cues, and reserve capacity for up to 12 sound layers per composition alongside the existing visual layer limit. Use the WAV duration and clamp the cue to the available scene or composition interval. A missing, empty, or invalid cue list can finish as a silent version.
- Checkpoint accepted cues with the existing visual generation run. Publish built-in cues when their visual target is ready. Retrying or resuming a generation can fill missing work while preserving stable cue IDs, current edits, and deletions.

## Composition and media

Add a sound layer to the composition contract with a stable ID, name, start and end frames, optional scene group, source offset, volume, mute state, and a catalog ID. Once placed, a cue follows its own editable timeline position and shifts with its parent scene when the scene is moved. Use **Move to** to resync a cue after editing an animation or cut. A left trim shifts the source offset by the same amount. The shared timing computes the intersection of the layer, its group, source duration, and the composition range. Each cue occupies at least one timeline frame. An effect shorter than one frame plays its actual samples within that frame. Use the existing composition edit and conflict handling for sound edits. Existing documents with zero sound layers load as silent timelines.

Validate catalog IDs in the composition parser, on save, and when claiming an export. Resolve each ID to a same-origin bundled WAV. Playback, export, undo, and export retry use the same catalog lookup and source offset. Treat the WAV's audible buildup as part of the effect.

## Preview and export

- Reuse the editor's timeline transport. A shared audio mix uses the same frame-to-sample mapping, source offsets, mute rules, and gain for playback and export. Mix overlapping effects with clipping protection. Start from the playhead on Play and stop on Pause or seek. Pause while scrubbing. Previewing a cut plays the matching slice. Draw the visual timeline from the same playback clock while audio is active. Pause and resume or restart the mix from the current playhead after timing or mute edits.
- Freeze the ready visual layers and catalog references in the existing browser export claim. An audible mix uses the existing browser H.264 and AAC MP4 path. The main-thread canvas encoder can carry the audio mix while preserving the existing batch scheduling. A silent snapshot uses video-only export. If a referenced sound cannot be loaded or decoded, show a render error with a retry. Later visuals and cues belong to the next export.
- Validate the staged MP4 against the stored snapshot. Require an AAC track with the expected timeline duration when the snapshot contains a playable, unmuted cue. Require a video-only file when it contains none. Retain the existing H.264 frame, duration, ownership, and checksum checks. Record the measured audio flag on the saved video so it also plays with sound when opened from Saved Videos or in the clip editor.

## Verification

- Generate a revision with a library match and a scene that should stay quiet. Verify scene timing, one Luna request, and sound resolved only from the bundled WAVs. Exercise Auto, starter, and fixed presets, the disabled setting, an unknown catalog ID, and a resumed run that preserves an edited or deleted cue.
- Move, trim, mute, and undo a cue on desktop and a narrow viewport. Play from the start, seek to the middle of a sound, preview a cut, and reload. Use a short bundled sound with a clear onset to check that preview and decoded MP4 match the planned video frame within one frame. Check overlaps, muted groups, the composition boundary, and silent output.
- Start **Render ready layers** while visual layers are still streaming. Check that the saved MP4 reflects the clicked snapshot and that the following export includes later cues once ready. Exercise cancellation, browser AAC capability failure, interrupted save, and duplicate completion. Verify that another account cannot access the saved video.
- Check a supported Chromium device and a narrow mobile layout through the normal editor and Saved Videos flow. Verify that the library offers at least 100 distinct playable WAVs and compare the catalog durations with the actual file headers. Test audio playback and MP4 encoding with network requests restricted to the Klipmatic app and its existing storage endpoints.
