# Clip layer timeline

Use the Buka editor timeline design in the shared clip editor. Opening an existing clip shows its Video, Audio, and Caption tracks beneath a time ruler and a playhead that follows playback. The Timeline header provides Layer styles and Add layer.

## Approaches

Share the layer editor's timeline controls and styling while keeping each clip draft's existing edit spec as the source of truth. This was the approved approach. A whole-document conversion would also need to represent linked footage, transcript captions, track locks, and transitions in the layer composition format.

## Behavior

- Split, trim, delete, undo, redo, and zoom work on the original timeline tracks. The ruler seeks the existing preview and uses the same scale as the clips. Fit shows the full timeline duration across all tracks and adjusts to the available width.
- Add layer inserts an editable layer or an image or sound asset at the playhead. Layer styles opens the same library as Buka editor and inserts the chosen preset at the playhead.
- Clip layers and presets use the existing editable scene-placement format. Their transparent canvas composites over footage. Images and sound effects added from the menu use the clip media path.
- New layers are part of the current draft and its undo history. Imported scenes keep their retained sources. The timeline fits the clip editor on desktop and mobile, with horizontal scrolling confined to the time grid.
- The media rail opens the project prompt and version history in a side panel. On phones the panel opens from the bottom. The timeline groups editing controls and layer actions in one strip on desktop. Its ruler follows the playhead within the scrollable area so the active frame is visible on phones.
