# Automatic style-aware prompt refinement

## Intent

Someone who types a short idea and selects a style should get the direction a motion designer would put into a production brief. For a promotion, that means a strong first frame, a visual thread that carries across beats, and a closing action the viewer has time to read. The selected style determines how the video creates energy.

## Approaches

- **Refine automatically on Generate.** The existing storyboard request uses the original prompt, reference, assets, and settings to design the timed sequence. This gives a one-line idea a complete treatment in the normal generation flow. The refined direction lives in the storyboard.
- **Offer an editable Refine prompt step.** A separate request writes a brief that the user can review and edit before generating. This gives the user direct control over the wording and adds a decision before generation.

The user chose automatic refinement on Generate. Scope covers new videos on the guided storyboard path, including Auto and the catalog styles.

## Refinement

- Keep the submitted prompt as the source of facts and exact wording. Fill in creative choices such as staging and pacing. Use the brand name, logos, colors, fonts, assets, and claims the user supplied. A vague channel-promotion brief can show the channel name and invite viewers to subscribe with the facts available.
- Compose the first frame with a clear subject and an immediate point of interest. For a promotion, follow it with a showcase and a readable close. Carry a subject, visual motif, or direction of motion through the cuts. Give each beat a distinct visible change and enough time for its copy. A longer brief with an explicit sequence or schedule supplies the beat order and timing.
- Derive framing, type treatment, materials, lighting, and movement from the chosen reference. Build emphasis through techniques that belong to that style. Use the selected duration and format, reserve room for platform UI where relevant, and place sound cues at visual events when sound is enabled.

For a 15-second Klipmatic channel promo in Kisi Tipografi Silang, open on **Klipmatic** already composed on the Swiss grid. Move the ink plates through a short channel showcase, then let them settle into a legible **Subscribe** ending. With Kisi Bento, use a modeled subject and camera choreography through the bento compartments to carry the same message.

## Integration and verification

Direct the existing editable storyboard pass to express the refinement through its ordered shots, before/action/payoff fields, weights, captions, transitions, and supported sound cues. Use the original brief and selected reference for validation. Shot repair should use the saved timeline and neighboring beats as context, keeping approved shots and explicit user constraints. A literal wordmark brief keeps its literal intent.

Verify the same short promo with two contrasting styles, using the worker's storyboard and render checks to inspect the opening, continuity, and close. Cover an explicit schedule and exact copy, a second output format or duration, and sound disabled. Check that the style-specific directions differ and both versions preserve the original message.
