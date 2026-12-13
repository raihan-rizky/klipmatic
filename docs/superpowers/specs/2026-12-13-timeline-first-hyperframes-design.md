# Open the editor and generate with Hyperframes

December 13, 2026 · Workflow selected · Written design awaiting approval

## Intent

A signed-in Klipmatic user can open `/editor`, describe a video, and trim the first finished render on the timeline. Klipmatic supplies a default 9Router credential from `pos-vps` so someone using Hyperframes for the first time can go straight from an idea to an editable clip.

## Approaches

| Workflow | User experience | Tradeoff |
| --- | --- | --- |
| Timeline first, selected by the user | Open the editor with a prompt beside an empty timeline. The first render becomes an editable clip automatically. | Requires an editor state before there is playable media and an in-editor prompt after the clip is ready. |
| Prompt first | Open the existing prompt and style workspace, then enter the timeline automatically after rendering. | Reuses more of the existing screen, but delays access to the editor until generation finishes. |

## From an empty timeline to the first clip

Add **Buka editor** to the home page and primary navigation. A bookmark to `/editor` opens the same screen. Follow the existing account policy. A visitor who needs to sign in returns to the requested editor after authentication. Construct that return destination from recognized local editor routes and validated IDs. The home page also offers the existing video-link workflow.

```text
Hyperframes                       Pratinjau
[Ide video …                ]     [              ]
[Gaya]  [Format]  [Durasi]        [              ]
[Tambah gambar]  [Buat video]
─────────────────────────────────────────────────
Timeline     0:00   │
```

Use the existing editor layout, Indonesian labels, prompt controls and style gallery. On narrow screens, keep the prompt and generation action directly accessible above the empty track. The starting settings are Auto, portrait, 15 seconds and 30 fps. The user can change them or attach an image before generating. Opening the page is read-only. The empty preview and track belong to the editor layout. Persist a timeline clip and enable playback, trimming and export when there is real media for the editor to load.

1. **Buat video** uses the existing project, input-upload and revision APIs. Create the owned Hyperframes project on the first submission. Once its ID is known, give the draft a resumable address at `/editor?project=<id>`. Add `revision=<id>` as soon as the server acknowledges the submission. Keep creation and submission request keys scoped to that account and draft until each operation is acknowledged.
2. Show the saved revision's generation, validation and rendering stages beside the timeline. Reloading restores the targeted revision. With only a project ID, resume the active revision, then the server's selected revision, or show the saved draft if neither exists. Reconcile a lost response with the stored request key and project state. A render retry keeps the revision target. An explicit generation retry tracks the new revision returned by the server.
3. When the target's MP4 is ready, call the existing open-timeline operation and replace the draft address with `/clips/<clipId>`. That operation locks the project and reuses the clip for the same revision. A refresh, reconnect or second tab can finish opening the same edit. Carry in-progress prompt edits and selected files through the handoff. A draft-save conflict stays visible for resolution. The preview and timeline use the actual rendered dimensions and duration.
4. Keep the Hyperframes prompt available in the generated clip editor. The user can generate another version while trimming the current clip. Each later result appears in the revision list. **Tambahkan v…** flushes pending edits and appends that version on request. Polling updates job and media information independently of the user's undo history, selection and unsaved edits.

Reuse the existing prompt controller with navigation supplied by its caller. The dedicated workspace can open its project address, and the direct editor can retain its own address during generation. Mount one controller per open project across desktop and mobile layouts. Candidate-based clip URLs continue to use the existing clip editor. The direct entry handles Hyperframes projects and their rendered media.

## The default key on pos-vps

The production Python worker currently has neither an operator LLM key nor a legacy Nebius key configured. The 9Router service is running on the VPS at `127.0.0.1:20128`. Its OpenAI-compatible `/v1/models` endpoint returned 36 model IDs during discovery. An authenticated generation and MP4 render are implementation acceptance checks.

The proposed credential order for Hyperframes is the existing explicit operator configuration (`LLM_*`, then legacy `NEBIUS_*`), the project owner's saved key, then the shared 9Router default. This makes the new key a fallback for users who need it and preserves the operator's current provider choice. Use the same selection rules for generation and repair. Distinguish an absent owner key from a decryption failure or a rejected request. A dispatched request uses one provider. Retrying an uncertain generation requires the user's existing explicit retry action.

Provision an actual 9Router **client API key** from the installation into the Python worker's runtime secret configuration. Read the proposed `HYPERFRAMES_9ROUTER_API_KEY`, `HYPERFRAMES_9ROUTER_BASE_URL` and `HYPERFRAMES_9ROUTER_MODEL` together as one configuration. Report an incomplete configuration before dispatch. Source control and build manifests carry the names of the settings and any non-secret defaults. The browser receives revision status and media. The coordinator receives its database and storage settings. The renderer receives only the inputs needed to render. Distinguish a shared-service failure from a personal-key error so the user sees the appropriate recovery action.

The worker runs in a container with its own loopback interface. Use a verified private endpoint reachable from that container. For the loopback-only listener, the proposed production connection is a host Nginx listener bound to the Klipmatic Docker bridge gateway, restricted to the app subnet and the two inference paths for model listing and chat completions. Forward those paths to 9Router over host loopback. For local verification, use a private SSH forward to the same service. Choose and record a listed model that successfully returns a full Hyperframes composition with the worker's JSON request and output-token limit.

## Rendering and delivery

Production currently disables Hyperframes generation and omits its Node coordinator and isolated renderer. Include both existing services in the production build and runtime manifests, image workflow and release image list. Set the app origin and generation flag on web. Give the coordinator storage access and the renderer endpoint. Run the renderer on its private network with the existing Chromium sandbox. The Python worker handles generation. The coordinator checks the pinned renderer identity and publishes the completed MP4. A poster and MP4 provide previews when the optional animated-source preview is unconfigured.

Implementation includes the code, deployable configuration, credential wiring and local verification. Applying host or production changes, publishing images and pushing commits are separate release actions under the workspace instructions.

## Acceptance

- Open the editor directly on desktop and a narrow mobile viewport. Confirm the prompt and empty track are visible and opening the page creates zero projects or jobs. Sign in through the editor entry and return to it.
- Use an account with an empty saved-key list and isolated project data. Generate through the real 9Router endpoint and renderer. Play and probe the resulting MP4, trim the first clip, reload and export the edit.
- Refresh during generation and open the same pending revision in a second tab. Verify a single submission and a single editable clip. Generate a second version while editing, then explicitly append it and verify the earlier trims and output dimensions.
- Exercise the saved-key and explicit-operator paths, shared-key rejection, render retry and cross-owner access checks. Verify that the shared key reaches only the generation worker. Check service configuration and model connectivity from the worker network.
- Reopen an existing generated clip, a candidate-based clip and a dedicated Hyperframes project through their original links.

The first-clip handoff and explicit addition of later versions belong to the selected workflow. Creating the project on first submission, the proposed credential order and the private bridge connection are implementation choices for review. Component boundaries and the verified model ID are left to the builder.
