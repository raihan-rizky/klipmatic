# Personal API keys and model selection for video generation

Design for approval · 20 December 2026

## Creator experience

Luna is the default for generation and retry. After a failed Luna attempt, creators can retry directly with Luna or choose their own API key. Creators who have used their included videos can also finish the project with a personal key. They choose the provider and model and explicitly authorize its use. Both retry paths preserve the prompt, reference images and completed layers.

The screenshot shows a failed generation on an account with unlimited access. Quota exhaustion and generation failure therefore need independent entry points. The current editor reports a generic failure and offers a retry. The current API Key page saves keys for registered accounts, suggests model IDs from fixed presets and supports manual entry. The video worker currently selects the installation's Luna credential.

## Approaches

| Decision | Selected approach | Alternative considered | Tradeoff |
| --- | --- | --- | --- |
| Who can supply a key | Guests can authorize one generation without signing up. Members can choose a saved key or use one once. | Require registration and reuse only saved keys. | One-time access removes the signup step and requires a short-lived secret handoff to the worker. |
| Which providers ship | OpenAI-compatible, native Gemini and Anthropic-compatible providers. | Ship OpenAI-compatible first and add native adapters later. | The selected approach serves all three existing key types and requires three discovery and streaming integrations. |

The owner also requested fetching the models available to a key and selecting one. The defaults below are proposed for approval.

## Where creators see it

- **Free allowance exhausted.** Beside Generate, show which allowance ran out, its next reset and **Use my API key**. Cover both the personal allowance and the shared Luna pool. If all sponsored slots are temporarily reserved, offer to wait or use a personal key. Show a signup offer only if registration would actually unlock more included videos, using the current settings and the guest's carried-over usage. Ordinary worker congestion shows queue status.
- **Luna generation failed.** Keep **Retry with Luna** as the primary button. A guest, member or operator can use it directly without opening key settings, supplying a key or registering. Show **Retry with my key** as a secondary choice for a provider interruption or an unclassified generation failure. Cancelling the key picker returns focus to the retry controls. Show the worker's short reason when available. If a safety refusal, storage problem, upload failure or render error is known, explain how to address it.
- **Personal-key generation failed.** Let the creator return to **Retry with Luna** on the same unfinished video, even if their key expired or they previously selected a personal model. Only an explicit choice starts another attempt. If the Luna allowance is currently exhausted, show when it reopens and preserve the draft for that retry.
- **Before generating.** Keep Luna selected initially. A compact source control near Generate also allows personal-key use while included videos remain. On the first generation form, a quota rejection keeps the prompt, settings and references available for personal-key submission. In the editor, the retry targets the existing project and failed revision. Show the selected provider and model at confirmation and in run history. A single-run choice ends with that action.
- **API Key settings.** While adding a key, select a provider, enter the credential and choose **Fetch models**. While editing an existing key, fetch again and change its default model using the saved credential. In the editor, choose an existing key and override its default for this run. Updating a saved default affects future runs. The guest uses the same picker inside the editor.

Example of the editor controls after a creator chooses a saved key:

```text
Use my API key
Provider     OpenRouter · My account
Model        [ Search or enter a model ID ]   [ Fetch models ]
OpenRouter receives your prompt and references and bills your API account.
[ Cancel ]   [ Generate with my key ]
```

Keep the preview visible when the picker closes. On phones, the chooser fits a single column. Support keyboard search, selection, cancel, focus return and announced loading or error states. Keep labels in the language of their surrounding screen.

## Fetching and choosing models

1. Fetch on explicit request from the chosen provider, using that credential. For a saved key the browser sends its opaque ID. For an unsaved key the server uses the supplied secret for discovery and discards it at the end of the request. Keep typed secrets in transient form state while the creator selects a model. Clear that state on cancel, confirmation, sign-out or account change. Listing makes only metadata requests and consumes zero included videos.
2. Return the provider's exact model IDs with display names and any advertised capabilities. Search by name or ID. Klipmatic needs a model that streams text describing an editable scene. Filter models explicitly limited to embeddings, audio or raw media output. When metadata cannot establish compatibility, label it unverified and allow explicit selection. Preserve case and gateway namespaces. For APIs that put a model in a URL, validate its provider-defined resource format and encode its path segments before use. For other adapters, pass the ID as a data field.
3. Support provider pagination with **Load more** when more results exist. Bound page size, response size, elapsed time and concurrent fetches. Keep model lists private to the current signed-in or guest session and credential. Scope the short-lived form cache to the provider, endpoint and key version. Manual refresh contacts the provider. Changing credentials or endpoint, deleting a key or switching accounts clears the associated results and prevents a late response from restoring them. Preserve existing saved model IDs, including a selected model missing from a refreshed list, until the creator chooses another.
4. If an endpoint lacks discovery or the key lacks listing permission, offer **Enter model ID**. Show specific actions for an expired key, a rate limit, a timeout, an empty list or a model that is no longer accessible. An authentication failure asks for a valid credential. Keep the creator's draft and chosen text while they correct the issue.
5. Bind discovery and generation to the same provider endpoint. Use the fixed Google endpoint for native Gemini, Anthropic's standard endpoint by default and the configured public HTTPS API root for compatible gateways. Apply destination checks at connection time and reject authenticated redirects to a different origin. For an older key with an ineligible endpoint, explain how to correct the URL before listing models or starting personal-key video generation. Keep secrets out of URLs, browser persistence, job payloads, logs and analytics. Saved-key discovery, model updates, queued credential resolution and usage reads all require owner checks.

| Provider | Discovery and generation |
| --- | --- |
| OpenAI-compatible | List models relative to the configured API root. Carry the exact selected ID into the chat stream. Gate optional request fields on provider support. [OpenAI model client](https://github.com/openai/openai-node/blob/master/src/resources/models.ts) |
| Native Gemini | Page through models using the returned continuation token. Consult supported generation methods and normalize the model resource name once. Decode Gemini's native stream, finish reason and usage. [Gemini API discovery schema](https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta) |
| Anthropic-compatible | Use the provider's Models API and cursor when available. Carry the selected ID into the Messages API. Decode native text, completion and usage events. [Anthropic model client](https://github.com/anthropics/anthropic-sdk-typescript/blob/main/src/resources/models.ts) |

All three adapters feed the same existing storyboard and layer validator. Send prompts and references in the format the selected adapter supports. Explain an incompatible input before dispatch if known. A provider's content restriction ends that attempt with a clear status. Preserve the provider's reported usage and label estimates separately.

## Authorization, retries and cost

- A **personal-key generation** uses the selected provider account. It draws zero from the guest's three, the member's five and the shared 200 Luna videos. The alert at 100 measures completed public Luna generations. Track sponsored Luna, owner activity and personal-key usage so the operator can distinguish them. Keep the existing owner exemption.
- A Luna retry uses the installation's Luna credential and passes the existing Luna admission checks for the creator, including the verified operator exemption. A failed Luna attempt releases its reserved video credit. A successful retry counts once for that video under the existing policy. Choosing a different source creates a new attempt on the same unfinished video. Both retry buttons share the same check for an already active attempt, including when clicked from different tabs.
- Both paths share VPS queue and storage capacity. Existing tier permissions, upload limits, admission bursts and generation pauses continue to govern ordinary accounts. Retain the per-video editing rules by default, including one successful guest prompt edit and the 1M lifetime editing-token allowance. Manual editing and export keep their existing behavior. AI edits to an already completed, personally funded video use a newly authorized personal-key action. Creating a separate included Luna video goes through regular admission.
- At confirmation, bind the owner, source, provider, destination, model and key reference to the run and its existing idempotency receipt. Duplicate submissions return that receipt, even after a one-time key expires. Reject different inputs under the same receipt. Pin the selection through the queue and in history. Before dispatch, recheck ownership and the saved key's credential and endpoint version. Deletion, rotation or a destination change asks the creator to reauthorize. Changing only the saved default model applies to future selections.
- **One personal-key confirmation authorizes one billable model request by default.** Record the dispatch claim durably and atomically before contacting the provider. A duplicate click or recovered worker can look up the attempt without sending another request. If the worker loses the result after that claim, show that billing is uncertain. Require fresh confirmation for another paid request, including the guided storyboard's repair call. Queue recovery before the claim and model-list refreshes can proceed independently. Retain usage for each attempted call.
- A **one-time key** belongs to its guest or member session and a single confirmed action. A creator can supply a new one-time key on the next action. Use the application's existing secret-protection library. Stage the sealed credential on a single size-limited host tmpfs, privately mounted into the production `web` and generation `worker` containers with restricted file permissions. The run stores only an opaque reference. Claim the staged file once for dispatch, then remove it. Clean up on cancellation, failure, completion or expiry and sweep abandoned handoffs. An unused handoff expires after 30 minutes by default. Loss of the handoff asks for the key again. Members explicitly choose **Save key to my account** for durable reuse.

## Operator controls and rollout

Use the existing verified operator identity and versioned settings. Add personal-key generation switches for guests and members, enabled provider families and the one-time-key lifetime. Display completed personal-key videos, provider attempts, refusals and reported or estimated tokens separately from the Luna budget. The design fits the existing VPS and adds no paid service to the stated Rp165,000 monthly baseline (Rp25,000 VPS, Rp100,000 AI subscription and Rp40,000 proxy). Each creator's provider sets the price of a personal-key generation.

Reuse the current database queue, generation workers, browser encoder and cleanup schedule. Bound model-list traffic independently of the worker queue. Deploy compatible workers before enabling personal-key admission. Existing generation receipts are Luna-funded. Preserve their retries and interpret historical rows on that basis. Disabling the new path stops new admissions. Drain or cancel queued personal-key work before restoring older worker code, so a previously confirmed personal request can never fall back to the installation key.

## Acceptance checks

| Scenario | Expected outcome |
| --- | --- |
| Guest has used three videos and the shared pool is full | Guest can fetch models, select one, confirm and complete the same draft. Public and personal included balances are unchanged. The one-time credential is gone. |
| Guest with one included video left gets a Luna failure | The failed attempt releases the reservation. The guest can click the primary **Retry with Luna** directly or open and cancel the key picker first. The worker uses Luna, retains ready layers and counts one included video on success. Repeat with a member and the unlimited operator. |
| A personal-key attempt fails and the creator chooses Luna | An eligible Luna retry uses the same draft and the installation credential, including after the personal key is removed. With the Luna allowance exhausted, show its reset and allow retry when capacity returns. Simultaneous clicks on both retry choices enqueue at most one active attempt. |
| Each provider lists multiple pages or has no list endpoint | The picker uses authenticated results, preserves exact IDs and offers manual entry for a supported custom endpoint. Discovery creates zero AI generation calls. |
| Member saves model A and selects B for one job | The worker sends B. A later job opens with A. Changing the saved default after queuing leaves the queued job on B. |
| Duplicate submit, refresh, account switch, key rotation or worker restart | Racing workers and repeat clicks dispatch a confirmation at most once, including a crash after the provider accepts it. A changed credential or endpoint requires reauthorization. Other creators cannot access the key, draft or private model list. |
| Provider refuses the model, times out or sends a partial stream | The editor gives the relevant reason, preserves completed work, and asks before any additional paid call. Test native streams, late usage and missing usage for all three families. |
| Operator adjusts limits or pauses a path | Ordinary accounts see the effective settings through the normal editor. The verified owner retains product-level unlimited access. VPS scheduling still bounds simultaneous work. |

Exercise these cases with controlled provider fixtures and real database admission. Cover desktop and mobile keyboard flows, the guest-to-member transition, private endpoint rejection, cross-origin redirects, credential expiry, worker cleanup and an upgrade from existing data. Confirm any live-provider result with a credential authorized for the test. The builder can choose component boundaries, API paths, cache implementation and test fixtures within this design.
