# Klipmatic editor recovery verification

December 17, 2026

## Chrome fixture

The isolated fixture ran the web app against Postgres and S3-compatible storage. It used the layer worker with a deterministic stream for a science Short about why ice floats.

- The first layer appeared while the final layer was pending. The worker continued after a malformed record and an invalid layer. **Retry unfinished layers** requested only the missing layer.
- Adding a background and text starter produced editable rows and created zero generation jobs.
- Reload recovered an autosave interrupted before commit and reconciled another after the response was lost. An undo survived a delayed commit after reload. The editor showed the conflicting headline from a second tab for review before applying the chosen value.
- An explicit **Render MP4** click encoded once. The upload was interrupted, then **Retry save** after reload recovered the same encoded bytes. The saved file played in **Saved Videos**, matched its stored SHA-256, and decoded through FFmpeg. The result was 48 editable layers and 900 frames at 1080 × 1920, 30 fps. There was one saved export and zero server render jobs.

The browser displayed its first editable layer 1,483 ms after the fixture queued the run and 1,377 ms after the worker published that layer. This captures polling and display delay on the fixture. The synthetic provider returns predetermined layer records.

## Luna on the configured 9Router route

The effort comparison used 30 paired attempts per mode on synthetic briefs. Times are in seconds and describe structurally valid responses. They measure provider-stream latency. The table includes unsuccessful attempts in the denominator.

| Mode | Effort | Valid | Median first layer | Median completion | p95 completion |
| --- | --- | ---: | ---: | ---: | ---: |
| Scene | Max | 7/30 | 97.09 | 145.96 | 200.60 |
| Scene | Medium | 15/30 | 11.15 | 27.24 | 62.54 |
| Add layer | Max | 24/30 | 4.46 | 4.46 | 7.08 |
| Add layer | Low | 29/30 | 2.27 | 2.27 | 29.42 |
| Change layer | Max | 23/30 | 3.23 | 3.23 | 5.19 |
| Change layer | Low | 26/30 | 1.81 | 1.81 | 21.00 |

The candidate settings remain opt-in. Scoped p95 completion increased, and a paired scene that passed structural checks at Max failed at Medium. These measurements leave visual quality qualification open. [OpenAI latency optimization guide](https://developers.openai.com/api/docs/guides/latency-optimization)

The separate 30-pair comparison held effort at Medium for both scene paths.

| Path | Valid | Median first layer | p95 first layer | Median completion | p95 completion |
| --- | ---: | ---: | ---: | ---: | ---: |
| Freeform | 23/30 | 9.27 | 23.84 | 21.84 | 38.25 |
| Generate with starters | 20/30 | 7.78 | 22.17 | 10.59 | 24.34 |

Luna picked modules on 29 of the 30 starter-path attempts. That path had a shorter median completion and a lower pass rate. It remains an explicit editor action.

## Other checks

- 705 JavaScript and TypeScript tests passed. The final run of the editor recovery regressions passed all 36 cases.
- Repository typecheck passed. The production build compiled and reached standalone packaging. Windows returned `EPERM` when Next.js tried to create dependency symlinks.
- 42 focused HyperFrames worker tests and 39 deployment workflow tests passed. The full worker suite includes source-session coverage that requires Linux. The Linux release workflow and Safari and mobile checks remain pending.
