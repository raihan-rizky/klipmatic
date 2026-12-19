# Generated sound effects in Klipmatic

## Goal

When someone generates a HyperFrames video, Luna plans sound effects alongside the visuals. It uses Klipmatic's library wherever a sound fits and describes a custom effect when the library comes up short. The editor shows each cue as an editable sound layer. Play and Render MP4 use the same timings and mix. This covers short sound effects for action, reveals, and cuts across Auto, starter, and fixed-preset generation.

Keep cues sparse enough that each sound has a visible reason to play. A quiet sequence can have zero cues. Visual layers must reach the preview even when a custom effect takes longer or is unavailable.

## Approaches

- **Luna chooses library effects.** It can choose and time Pop, Click, Bell, and Whoosh within the existing generation request. This is quick and predictable, with four distinct sounds in the current catalog.
- **Animation rules choose library effects.** Assign a default sound to each supported animation or transition. This is deterministic, but the same treatment can sound repetitive across different scenes.
- **An audio model makes custom effects.** A short description can produce a scene-specific sound such as a latch or footsteps. Each request adds generation time, provider usage, and an asset to store.
- **Selected approach.** Let Luna choose and time a suitable library effect first. Generate custom audio only for a cue for which Luna finds no suitable library match. This uses the existing sounds for common moments and gives distinctive actions an audible counterpart.

## Editor behavior

**Sound effects** is on by default for a new generation. The user can switch it off in the prompt settings for a silent version. Save the choice with the generation request so a retry uses the same setting. A selection in the style gallery still uses the same generation action.

```text
Generation settings  [Sound effects ✓]           [Generate preview]

Timeline             0:00                0:05                0:10
  Product reveal       [───────────]
    Whoosh                [─]                           Built-in
  Close-up                            [────────────]
    Latch closing                         [─]           Generating…

Properties           Whoosh   Move to   Start   End   Volume   Mute
```

A ready cue can be moved, trimmed, renamed, muted, or deleted, with undo and autosave. Its properties show the sound and volume. **Move to** changes the cue's start while preserving its duration and source offset, and the existing timing controls trim the ends. Under **Add layer → Sound effect**, the user can pick a built-in effect and insert it at the playhead. Use the existing editor's keyboard and touch controls for cue editing.

While a custom effect is generating, its row shows progress and the other ready layers remain playable. A failed cue shows its status with **Retry sound** and **Remove**. Retrying a cue preserves its position and current edits. **Render ready layers** uses the ready layers at the instant it is clicked, including ready sounds. Once pending work settles, **Render MP4** uses the ready mix, with any failed cue still marked in the timeline.

## Luna and custom audio generation

- Give Luna the shared, allowlisted catalog with names, durations, and descriptions. Ask for an optional sound plan in the existing Luna stream for a full revision. Each cue identifies a scene and an onset within it, or an onset in the composition for an ungrouped preset, plus a label and either an exact built-in ID or a short custom sound description and duration. The worker maps onset positions to the final frames after visual timing has been allocated. The onset is the first audible part of the sound. Luna can start a whoosh ahead of the reveal to leave room for its buildup.
- Validate entries independently. Unknown IDs, invalid times, and duplicate cues are discarded. Use at most 12 sound layers per composition and at most four automatically generated custom cues per revision. Keep the current visual layer capacity available. Ask Luna for one-shot cues and limit custom source requests to 0.5–3 seconds. A missing or empty plan can finish as a silent version.
- Resolve library cues using Klipmatic's bundled WAVs. Checkpoint the validated plan and ready cues with the revision. Schedule custom cues as independently retryable work on the downloader worker so their completion can arrive through the existing editor polling. Reuse the checkpoint on a retry or resume, and resolve each cue to at most one ready sound. Use the current run and cue claim before publishing. A cue that was removed or superseded stays removed when an older response arrives.
- Use ElevenLabs SFX v3 (`eleven_text_to_sound_v3`) as the initial custom provider, with a worker-only `HYPERFRAMES_ELEVENLABS_API_KEY` and MP3 output. Send only the short description of the sound, the duration, and format and model settings. Provider calls can add usage charges. Bound each attempt by a timeout and response size. Show custom sounds as unavailable when the provider is unconfigured and as failed when a request or media check fails. Queue a new paid request only for the first eligible attempt or an explicit retry. A timeout with an ambiguous provider result requires an explicit retry. Built-in effects work with the existing Luna setup alone. [ElevenLabs sound-effects endpoint](https://elevenlabs.io/docs/api-reference/text-to-sound-effects/convert) · [SFX v3 documentation](https://elevenlabs.io/docs/overview/capabilities/sound-effects)

## Composition and media

Add a sound layer to the composition contract with a stable ID, name, start and end frames, optional scene group, source offset, volume, mute state, and an immutable source reference. Once placed, a cue follows its own editable timeline position and shifts with its parent scene when the scene is moved. Use **Move to** to resync a cue after editing an animation or cut. A left trim shifts the source offset by the same amount. The shared timing computes the intersection of the layer, its group, source duration, and the composition range. Place a cue when its available timeline interval spans at least one frame. Use the existing composition edit and conflict handling for sound edits. Existing documents without sound layers load as silent timelines.

A library reference resolves to a bundled asset. A custom reference resolves to an owner- and revision-scoped asset in private R2. Validate the decoded media and its duration before publishing. Account for leading padding and silence at ingest so the audible onset lands on the cue frame. Preserve audible buildup and share the measured source offset between playback and export. Record the checksum, size, and duration, using an immutable key for the ready bytes. Authorize asset references during save and export, and deliver custom media through the existing owner-checked same-origin delivery pattern. Keep ready audio available for the life of the revision so undo and frozen export retries resolve their sources. Track temporary media and deleted projects through the existing HyperFrames artifact cleanup lifecycle.

## Preview and export

- Reuse the editor's timeline transport. A shared audio mix uses the same frame-to-sample mapping, source offsets, mute rules, and gain for playback and export. Mix overlapping effects with clipping protection. Start from the playhead on Play and stop on Pause or seek. Pause while scrubbing. Previewing a cut plays the matching slice. Draw the visual timeline from the same playback clock while audio is active. Pause and resume or restart the mix from the current playhead after timing or mute edits. A ready custom cue can join the next Play without resetting the timeline.
- Freeze the ready composition and its authorized sound references in the existing browser export claim. An audible mix uses the existing browser H.264 and AAC MP4 path. The main-thread canvas encoder can carry the audio mix while preserving the existing batch scheduling. A silent snapshot uses video-only export. If a referenced ready sound cannot be loaded or decoded, show a render error with a retry. A late arrival belongs to the next export.
- Validate the staged MP4 against the stored snapshot. Require an AAC track with the expected timeline duration when the snapshot contains a playable, unmuted cue. Require a video-only file when it contains none. Retain the existing H.264 frame, duration, ownership, and checksum checks. Record the measured audio flag on the saved video so it also plays with sound when opened from Saved Videos or in the clip editor.

## Verification

- Generate a revision with a built-in match, a cue that needs custom audio, and a deliberately quiet scene. Verify cue timing against the scene action, that the built-in match makes zero audio-provider calls, and that only the custom description goes to the provider. Exercise the Auto and fixed-preset paths, the disabled setting, invalid model output, a late response, missing credentials, provider timeout, and retry of one failed cue.
- Move, trim, mute, and undo a cue on desktop and a narrow viewport. Play from the start, seek to the middle of a sound, preview a cut, and reload. For fixture audio with leading silence, check that the audible onset matches the planned video frame within one frame in both preview and decoded MP4. Check overlaps, muted groups, the composition boundary, and silent output.
- Start **Render ready layers** while a custom cue is still generating. Check that the saved MP4 reflects the clicked snapshot and that the following export includes the new cue. Exercise cancellation, browser AAC capability failure, interrupted save, and duplicate completion. Verify two accounts cannot access each other's custom audio or exports.
- Use deterministic fixture audio for repeatable validation and a live custom effect in an isolated project when a provider credential is available. Check a supported Chromium device and a narrow mobile layout through the normal editor and Saved Videos flow.
