# More room for Luna to generate and repair a storyboard

## Goal

Let Luna turn short briefs into detailed, editable videos. In the reported Archimedes run, the planner rejected “permukaan air” because those words were missing from the brief. All three repairs ended before the editor had a shot to show.

## Approaches

1. Allow supporting objects around a subject quoted from the brief. This would address the water surface example if Luna also names an exact subject, but short or abstract briefs would still depend on literal wording.
2. **Selected.** Accept subjects and actions Luna reasonably infers from the brief, and use the configured timeouts for generation and repair. This can take longer and lets Luna depict a concept using the objects and movements that explain it. Review checks that the result serves the brief and selected style.

## Brief and style

- A subject or action can use the model's own wording. A water surface, submerged object and rising waterline can depict Archimedes’ principle even if the brief names only the principle. A useful inferred detail does not have to appear across the whole video.
- Ask Luna to distinguish references to the user's actual words from creative interpretation. An invalid or missing source phrase for a usable subject or movement should be treated as an inference and assessed in context. Keep exact-copy checks for wording the user explicitly supplies, and check that the result respects the brief's facts, language and assets.
- Require valid editable layers, resolvable object references and visible motion where the brief and style call for it. Use the reference film and rendered frames to judge whether each catalog shot depicts the brief and matches the selected style.

## Generation, timing and repair

- Omit the app's output token limit for shared Luna storyboard calls, including initial generation, automatic repairs and manual retries. Record token usage for reporting when Luna supplies it. Usage within these runs cannot reduce the available response or cause it to be refused.
- Build on the operator timeout controls in the worktree. Use the configured model idle and response limits, and cap every model call by the time left on the worker job. The current draft defaults are 10 minutes between provider data, 20 minutes per model response and 30 minutes for the job. The editor's duration setting determines the finished video length.
- Keep finite byte and document limits to protect the editor and renderer. If the upstream model truncates its response, record truncation separately from a timeout and use any time left to repair the unfinished work.
- Publish each shot as soon as it passes review. Use up to three distinct repair prompts within the job deadline. Correct the recorded issue first, restage the shot second and simplify around one clear movement third. An invalid outline gets directions to rebuild the outline. Once an outline is saved, repairs target its unfinished shots.
- When time or repairs run out, show the reason and how many shots are ready. Save approved shots and user edits so a manual retry can continue the unfinished work.

## Acceptance checks

- Run the exact brief `video penjelasan hukum archimedes` with **Penampang dan Daya Apung**. Show that an inferred water surface and movement reach rendered review. Verify the accepted shots in the editor preview and exported MP4.
- Check an explicit copy or product brief to confirm that the planner preserves the supplied wording and facts. Keep a case where unrelated art or no visible motion fails review.
- Inspect initial and repair requests for an omitted output token cap, and verify the Luna route accepts them. Exercise both a response timeout and a job timeout after one approved shot. Verify that the shot remains available, the reason is visible and a later retry requests only unfinished shots.
