# Editing generated scenes in Klipmatic

December 20, 2026 · Approved

## Outcome and order

A creator can place and size a generated headline by eye and time its entrance or exit to a cut. They can then use those same controls to correct a generated scene inside a footage edit, with the surrounding footage and sound available for playback. Deliver and verify the standalone controls first, then the footage integration.

## Approaches

The creator chose direct manipulation in the generated preview followed by editing a scene inside a footage timeline. The proposed implementation keeps the scene as a single placement with editable layers. Both workspaces use the same scene geometry, frame renderer and layer gestures. The active workspace owns undo and saving.

Another approach would convert every generated element into a footage track. That puts each element on the parent timeline and requires footage tracks to represent group transforms, targeted effects, actor poses, fitted text and sound cues. Keeping the scene together lets a creator move the whole opener with one drag and expand it when a title needs work. The current rendered-video handoff preserves the finished pixels and audio. Editing a headline also requires its source text and layout.

## First milestone · Preview and timeline controls

- Press a visible layer to pause on the displayed frame, select it in the preview, timeline and inspector, and drag it from that position. Hit testing follows the renderer's paint order, group transforms, clipping and active effects at that frame. A collapsed group selects as a unit. Double-clicking a visible member expands the group and selects that member. The timeline disclosure provides the equivalent action for touch and keyboard. Sound and effect rows are selectable in the timeline.
- Four corner handles scale the selection proportionally around the opposite corner. A title scales its lettering, text box and fitted-text minimum together within the supported bounds. An image keeps its fit setting. A group scales its contents together. The inspector provides independent width and height for individual layer boxes and numeric access to position and size. Existing off-canvas positions stay usable.
- Drag a layer's timeline block to move its start and end together. Drag either edge to trim it. With snapping on, either end of a moving block or the edge being trimmed can land on a marked scene cut. The marker's integer frame is the target, including for a transition that spans that cut. Show the guide and target time during the drag. Snapping defaults on. Use the nearest reachable cut within eight CSS pixels at the current zoom, with the earlier frame breaking a tie. With snapping off, the editor supports individual-frame adjustments.
- Respect project and parent-group bounds. Moving a group shifts its members together. Moving a sound preserves its source offset, while trimming its start adjusts the source offset. Keep group timing edits subject to the existing pending-member rules. Snapshot snap targets when the gesture starts.
- Use transient geometry or timing and reuse prepared media for live feedback. Release commits one change through the existing history and autosave. Escape or lost capture discards the gesture. If another edit changes the dragged fields, their parent transform or the chosen cut during the gesture, cancel the stale change. A newly generated sibling stays in the scene when the creator commits or undoes their drag. Keep touch handles and numeric or keyboard equivalents available. Draw handles and guides in the editor overlay.

## Second milestone · Edit a scene inside footage

The footage media library offers **Add generated scene** in a regular footage project, including a clip selected from a long source video. Choose an owned layered revision with ready visual content or a saved layer export. Pin the ready scene at insertion, including visible ungrouped layers in the chosen interval. A named scene can be placed using its source frame interval. An ungrouped composition uses its full duration. Insertion follows the footage library's placement rules and starts at the playhead.

Double-click the placed clip or choose **Edit scene**. Its layer rows expand beneath the clip. The parent playhead, neighboring footage and audio tracks stay visible. Opening a scene under the playhead preserves its frame. Opening one elsewhere seeks to its first visible frame. The preview plays the parent cut with the scene in place. The manual layer inspector can change headline text, appearance, visibility and timing. Dragging or resizing in the preview uses the first milestone's controls through the placement's scale, fit and crop. **Done** collapses the layers and returns focus to that clip at the current playhead and timeline zoom.

```text
Footage     [Interview] [Opening scene ▾] [Interview continues]
                          Headline  [========]
                          Logo         [=====]
Music       [=================================================]
```

**Placement ownership.** Each placement pins the exact composition used to create it. Editing one occurrence changes that occurrence. Another use of the opener and its saved source keep their own versions. Duplicating or splitting a clip preserves the visible result and source range of each resulting placement. Subsequent layer edits belong to the selected placement. The footage timeline owns undo, redo, autosave and recovery, including after the layer rows close.

Carry the editable source through the footage edit specification. An immutable shared snapshot with per-placement changes or a per-placement copy can implement the ownership rule. Resolve and retain the scene's image and sound dependencies with the placement. Source selection and destination writes use the owner's project access and existing manual-edit permissions. Apply edits against the parent clip's saved version and respect its track lock. Existing generated media can expose **Edit scene** when the exact source snapshot can be resolved. Old flattened videos continue to work as ordinary footage.

Map the parent playhead through the placement start, source in-point and trim to the scene's frame. Use the same mapping for drawing, nested layer rows and sound cues. Offer internal scene cuts and visible footage cuts within the placement as snap targets. Preserve the parent's duration and cut positions when changing a layer. Preview and MP4 export must use the same edited scene version, visual stacking, transitions and audible interval. A proxy can be reused for the exact version it represents. If an edited placement's media is unavailable, retain the edit and identify the media to retry before export. Audio from each placement plays once, including when footage and scene audio overlap.

## Verification

1. In a real browser, select a headline over a background, move it, scale it from opposite corners and undo. Exercise a scaled group in collapsed and expanded states, a cropped or animated layer, a touch-sized preview, and a keyboard edit. Compare preview and exported frames at the same playhead position.
2. Move an ungrouped 20-frame layer so its end snaps to the cut at frame 60. Its range becomes frames 40 through 59. Trim its start to a second cut at frame 48, toggle snapping, and cancel a drag. Repeat with a new layer arriving mid-gesture and confirm the committed gesture takes one undo.
3. In a footage-origin project, place the same opener twice beside real footage and music. Trim the first placement, edit its headline and a sound cue inline, close it, undo, redo and reopen the project. Check both placements, the original opener, the adjoining cuts and the playhead position when entering and leaving the nested edit.
4. Export that footage cut. Compare frames immediately before and at the scene boundary, title position and size, and the audible onset of the trimmed cue. Exercise draft recovery, a conflicting save and an older MP4-only clip through their normal entry points.

The builder can choose component boundaries, the snapshot storage representation and proxy caching from the existing render and save paths. The approved interaction defaults are proportional corner scaling, cut snapping within eight CSS pixels and edits owned by each footage placement.
