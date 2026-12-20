# Klipmatic public video generation and monthly limits

Design for review, 20 December 2026

## Launch goal

A visitor can open the editor, enter a prompt and generate a video immediately. Registering later keeps the same work and increases the monthly allowance. Klipmatic should handle this on the current VPS with the existing browser encoder, PostgreSQL queue, Supabase Auth and private media store.

The owner selected **one open pool of 200 videos per month, with an operator alert at 100**. Only the owner's designated Gmail account can open Operator Controls. All launch limits, guest and registered permissions, alert settings and operating budgets are editable there. At the initial settings, generation 100 alerts the owner and generation 101 proceeds if the creator has credit and the provider accepts it. Generation 200 fills the pool. Anyone trying to start video 201 keeps their draft and can submit it again when capacity reopens.

| Owner's requirement | Launch value |
| --- | ---: |
| Guest generations per month | 3 |
| Registered generations per month | 5 |
| Shared monthly maximum | 200 |
| Shared monthly alert | 100 |
| AI prompt editing allowance for each generated video | 1,000,000 tokens |

### Cost boundary

The owner's monthly baseline is Rp25,000 for the VPS, Rp100,000 for AI and Rp40,000 for proxy traffic, totaling Rp165,000. The working subscription assumption covers 100 videos of 15 seconds. The application can admit up to 200. The provider's capacity and price for videos 101 through 200, other durations, repairs and editing tokens still need confirmation. At full allocation, 200 new videos could carry 200 million editing tokens over their lifetimes. Older videos may still have unused tokens.

Use the existing subscription and operator credentials. Extra purchases, automatic overage upgrades, payment collection and new paid infrastructure are outside this release. Record actual provider calls, reported tokens, provider refusals and proxy usage separately from successful videos. A provider refusal can happen before the application cap. Show that reason accurately and preserve the draft.

## Approaches

1. **Open pool, selected.** All 200 places are available from the start. It fits the owner's preference for flexible access. Heavy early demand can fill the pool before month end.
2. **Staged release.** Hold a portion for later in the month. This protects later arrivals at the cost of turning away earlier visitors while capacity remains.
3. **Tier allocations.** Reserve separate shares for guests and registered creators. This guarantees space for each group but can leave one group waiting while the other has spare capacity.

## Proposed launch defaults and counting rules

- Start the monthly period on day one at midnight in Asia/Jakarta (WIB). The database clock at admission determines the period. Each period gets its own counters and alerts. A job finishing across a reset settles in its original period.
- Registration applies the registered allowance to the same identity's accumulated usage. At launch a guest who already made three has two left. The guest allowance follows the authenticated guest session. Clearing browser data can create a new identity. The shared cap still applies across all identities.
- Default new work to 15 seconds. Initially offer 10, 15 and 30 seconds and count each new generation once. Verify the provider's duration terms before projecting cost.
- Start with **one successful guest prompt edit per video** as the proposed interpretation of limited edits. Registered users initially have unlimited prompt edits within the token budget. The default 1,000,000-token ceiling follows the video across months and sign-up. Manual edits, previews, browser renders, saving an existing MP4 again and downloads spend zero AI credits.
- A new generation from the main prompt, including **Generate new version** or regenerating legacy source as an editable copy, creates a new video. A layer prompt on a generated video spends its editing allowance. A manual fork shares its original video budget. A blank timeline starts free. Its first AI layer action starts one video and the editor discloses that cost before submission. Manual copies of that timeline share the same origin.
- Reopening a revision, receiving a duplicate response, resuming a failed generation or repairing a scene keeps the original video identity. A failed generation releases its place. A retry after release must reserve capacity again. A retry after a successful commit returns the original result. Deleting a project never replenishes monthly usage.

## Creator experience

Use the current [editor direction](../../../apps/web/components/hyperframes/DESIGN.md). Reading this as Klipmatic's video editor for creators, with dark monitoring surfaces, cream controls and a lime action, ENERGY 2 / RHYTHM 2 / MOTION 1. The preview remains the focal point. Existing control typography, narrow gaps within the prompt panel and wider gaps around the preview keep allowance text attached to the action it affects. Use the existing film-frame treatment and hover/focus feedback. The status occupies a reserved line and wraps above the action on phones.

Illustrative states for the English editor follow. Use the enclosing surface's language, including Indonesian on the account page. All values and dates in the product come from the server.

```text
Project prompt                         3 of 3 videos left this month
[Describe your video                                                  ]
15 seconds                                          [Generate preview]

Layer prompt                           1 guest edit left on this video
[Describe the change                                                  ]
1,000,000 editing tokens left                           [Apply change]

Guest limit reached                    [Register for 2 more this month]
Monthly pool full                      New videos available 1 Jan WIB
```

The two limit messages represent different states. Give shared exhaustion priority. When all remaining places are reserved, explain that other videos are processing and allow a refresh. Show the monthly reset date when completed videos fill the pool. Only offer the extra generation count that registration can unlock at that moment. Before a guest first saves work, explain that access depends on this browser until they register.

Keep prompts, uploads and unsaved edits through transient failures. Show active reservations as pending. Refresh on submission, settlement, returning to the tab and account changes. Reuse existing project responses and progress events. Avoid a separate polling loop. Send creators their own usage and availability status. Return a specific reason for personal exhaustion, shared exhaustion, an edit limit, a pending request or provider unavailability. Use private, uncached responses for all account data.

While usage loads, allow typing and indicate that availability is being checked. On failure, provide a retry and keep the draft. Only the affected AI action waits. Exhausting generation or editing credits leaves permitted manual work and exports available. Use native controls, visible labels, keyboard focus, accessible status announcements, 44-pixel touch targets and reduced-motion behavior.

## Operator Controls

### Sole operator

Bind access to the single Gmail address the owner specified for this project and the permanent Supabase user ID belonging to that same person. Put the exact address in private server configuration as `KLIPMATIC_OPERATOR_EMAIL` and the independently confirmed account UUID in `KLIPMATIC_OPERATOR_USER_ID`. Keep both values out of client bundles, public configuration, committed examples and settings responses. Only the private deployment binding can establish the sole operator. The panel edits product policy.

Production currently auto-confirms email sign-ups. Before enabling the panel, establish ownership of the specified mailbox and its matching account with the owner through a trusted channel. Pin that account once. A typed address, a matching database search or an auto-confirmed timestamp alone cannot establish ownership. A replacement account with the same email requires a fresh owner binding. [Production Auth settings](../../../docker-compose.production.yml) · [Supabase email configuration](https://supabase.com/docs/guides/local-development/cli/config#authemailenable_confirmations)

Use one server authorization check for the account section, usage totals, settings reads and writes, change history, alert list and acknowledgment. Fetch the current user from Supabase Auth on each request. Require a valid permanent, confirmed account, an exact UUID match and an exact match on the current email after trimming and lowercasing. Reject aliases, lists, domain matches, guest sessions and user-editable role claims. Treat missing configuration, an expired session, an email change, or an unavailable Auth service as denial. Check again on save, including from an already open tab. [Supabase getUser](https://supabase.com/docs/reference/javascript/auth-getuser)

Render the controls only after authorization. Use private, uncached responses, same-origin mutation checks and server-only database access. Return a generic denial to direct unauthorized requests. Revoke direct settings, audit and alert access through PostgREST, RPC and Realtime for client roles. Give creators only their effective options, personal balances and action availability. Strip private state on account switches. The verified operator is exempt from product quotas, feature switches, storage allowances and admission bursts. Record operator activity separately from public capacity and keep provider costs visible.

### Account layout

Add **Kontrol operator** to the existing account view. Place live usage and unread alerts first so the owner can see the effect of a limit change. Use labeled fieldsets for shared settings and the two user tiers, with less frequent resource settings in a disclosure. Stack labels and inputs in reading order on phones. One save action applies the entire validated form. Show pending changes, field errors, a saved confirmation and the last update time.

```text
Kontrol operator                                 Desember 2026
100 video selesai · 2 sedang diproses · 98 tersedia
100 dari 200 video sudah dibuat bulan ini.            [Tandai dibaca]

Batas bulanan [200]   Peringatan pada [100]   Generasi [Aktif]
Tanggal reset [1]     Zona waktu [Asia/Jakarta]

                                       Tamu            Terdaftar
Video per bulan                        [3]             [5]
Edit dengan prompt per video           [1]             [Tanpa batas]
Token edit per video                   [1.000.000]     [1.000.000]
Durasi awal                            [15 detik]      [15 detik]

[Durasi dan batas masukan]   [Penyimpanan dan biaya]
[Batalkan perubahan]                           [Simpan pengaturan]
```

### Editable settings

| Group | Owner can change | Initial values and meaning |
| --- | --- | --- |
| Shared capacity | Pause or resume generation and AI editing independently, monthly cap, alert enabled, threshold, reset day and time zone | Both active, 200 videos, alert at 100, day 1 in Asia/Jakarta |
| Access by tier | Guest access, generation, AI editing, manual editing, preview, browser MP4 export, saved history and downloads | Guest and registered editor access enabled. Guest history follows the session. Existing private work remains recoverable when creation pauses. |
| Usage by tier | Videos per month, prompt edits per video, lifetime editing tokens per video | Guests 3 videos and 1 edit. Registered 5 videos and unlimited edits. Both start at 1,000,000 tokens per video. |
| Creation by tier | Allowed durations, default duration, project and layer prompt character limits, reference image count and size | All supported durations, default 15 seconds, 4,000 characters per prompt, up to 5 images of 10 MiB each |
| Resource limits | Project, per-user and shared media storage allowances, admission burst limits, maximum simultaneous generation jobs, number of candidate previews prepared ahead | Start from the existing 300 MiB project allowance, worker capacity and 2 previews. Set installation-specific shared storage and burst budgets using the measured VPS headroom before launch. |
| Monthly costs | VPS, AI subscription and proxy amounts in rupiah, included generations and reference duration | Rp25,000, Rp100,000, Rp40,000, 100 videos and 15 seconds. Sum amounts in the panel. Label these as operator estimates. The alert threshold changes independently of subscription coverage. |

Use positive whole numbers for finite quotas. Provide an explicit unlimited option for edit counts and explicit switches to pause features. Enforce `1 <= alert <= cap` when alerts are enabled. A selected default duration must belong to the tier's enabled subset of 10, 15 and 30 seconds. Honor the application's supported input, media and worker safety ceilings. Show those ceilings next to the fields. Provide the current effective value when a deployment safety switch or worker capacity constrains a setting. Cost estimates describe the operator's plan and never initiate a purchase.

Use the existing worker job limits as the authority for concurrent jobs and update those rows atomically with the policy. Read the preview count from the saved policy when scheduling thumbnails and previews, allowing zero through ten. Apply storage limits when reserving uploads and verify actual bytes at completion. A lower allowance protects existing files and blocks additional storage until space is available. Keep the configured monthly costs, actual consumption and provider refusals distinct in the account view.

### Applying changes

- Seed one versioned, private PostgreSQL policy with the launch defaults. Use it in the editor, APIs, queue admission and workers. Replace embedded product defaults in UI messages and eligibility checks with the effective values. Check the live policy in the same transaction that reserves capacity. The owner can make changes without a rebuild or restart.
- Validate a strict allowlist of fields and types on the server and enforce cross-field constraints in the database. Save atomically with an expected version, authenticated actor UUID, timestamp and old and new values. On a stale save, preserve unsaved input and show what changed before resubmission. Provide a read-only change history. Reject requests to set operator identity, credentials or usage counters.
- Preview the effect on active usage before applying a lower cap or permission change. Apply new limits to the next action, including existing videos. Preserve consumed and reserved counts, uploaded work, drafts and accepted jobs. Available credit is the greater of zero and the active limit less spent and held units. Raising a limit makes the difference available immediately. Reducing a limit below usage pauses the affected action. A policy change never retroactively deletes saved data.
- Respect disabled actions at the server entry point, including alternate routes, and when presenting controls. These permissions cover Klipmatic features. A browser owner can still operate on media already on their device. Pausing new guest access blocks new guest sessions in the app and checks existing anonymous identities at admission, while preserving registration and recovery. Enforce the owner check independently of all feature switches so the owner can always reverse a pause.
- Both tiers share the same owner and video usage records through registration. Count successful prompt edits for both tiers, including while unlimited, so later limits use accurate history. Use the current tier's caps on that history. Apply duration and input restrictions on new submissions. Reopening or manually exporting a previously valid project preserves its media settings.
- Reset schedule edits take effect at the next existing boundary. Show the effective date before saving. Store start and end instants for each period and begin the next period at the exact previous end. Use day 1 through 28 and a validated IANA time zone for future boundaries. Avoid resets on save or overlap between periods.

### Alerts

- When completed videos reach the enabled threshold, write a durable alert in the completion transaction. Use a unique key on period and threshold. Enabling or lowering the threshold at or below current usage records an alert immediately. Returning to a previously alerted value in the same period preserves acknowledgment. Equal alert and cap produce one notice indicating the pool is full.
- Display unread alerts only to the operator on the next authenticated page load and in the account view until acknowledged. Include the period, count at crossing, threshold and cap. Write a structured warning with the event ID to the existing service logs after commit. Omit prompts, owner email and credentials. The stored alert survives restarts and missed log delivery. Emit a setup warning when the owner binding is missing. Verify the owner can receive and acknowledge the notice before public launch.

## Guest access and ownership

The editor currently redirects visitors to login. Let a visitor open the blank editor and prepare a prompt. Establish a Supabase anonymous session at the first action requiring persistence, including generation, saving or uploading. Coalesce simultaneous initialization and reuse the existing SSR cookie and profile trigger. An existing project URL still requires its owner. Resolve guest status from the verified Supabase user. Keep the unsigned development guest cookie disabled in production. Enable anonymous sign-in in the self-hosted Auth configuration and test it with the pinned image. [Supabase anonymous sign-ins](https://supabase.com/docs/guides/auth/auth-anonymous)

Upgrade a guest in place by linking their email and setting their password through the authenticated session. Cover confirmation-enabled and auto-confirming instances, recover interrupted setup and refresh the verified session before increasing the displayed allowance. The same user ID keeps project ownership, browser draft keys, token balances and receipts. Preserve the validated editor return URL. For an existing account, explain the switch and offer the guest a download before switching. Keep separate owners' work and credits isolated. [Supabase account conversion](https://supabase.com/docs/guides/auth/auth-anonymous/convert)

Anonymous users share the authenticated database role. Restrict them to their own editor, source images, saved videos and generated timelines. Keep API-key management and proxy-backed URL ingestion restricted to permanent accounts. Check Next.js handlers and direct database access policies, including project mutations, media, jobs, quota tables and operator functions. Rate-limit guest creation, sign-ups and expensive submissions at the trusted ingress and application boundaries. Use short-lived network burst limits alongside identity limits to accommodate shared networks. Rate-limit repeated provider failures even when the video credit returns. Validate the real client address path through the edge and gateway. [Supabase access control](https://supabase.com/docs/guides/auth/auth-anonymous/access-control)

## Accounting and recovery

Use an additive migration after the current migration set, the existing migration runner, schema definitions and row-level policies. Keep accounting writes in server and worker transactions. The source of truth consists of monthly totals, per-owner monthly usage, a durable video identity with its editing balance, reservations associated with logical requests and runs, and private settings and alert records. Use unique keys and indexed point lookups. Project deletion must preserve charged totals and settle open reservations.

1. Reuse `reserveRequest` and `finishRequest` in the web project, revision and layer handlers. Return a matching receipt before testing remaining credit. Reject conflicting reuse. Verify ownership, version, inputs and active work before reserving.
2. Serialize admissions against settings and the applicable month and owner rows in a consistent order. Under lock, require both global and personal completed plus reserved counts to be below their limits. Reserve one place, save the operation identity and insert the job and receipt in one transaction. Never hold these locks across a provider request. When one slot remains, exactly one competing request can take it.
3. Associate every AI entry point with a server-derived operation kind and originating video. Include new scenes, first prompts, new versions, legacy copies, retries, resumes and forked timelines. Use the request action to distinguish a legacy editable copy from a retry because both can populate the retry reference. Lock the shared origin when a blank timeline receives its first AI prompt. A second prompt during that first generation gets a pending response. A worker validates its reservation and current attempt before a paid call. Bound concurrent work and retain existing deadlines and stale-worker checks.
4. Settle once when a usable generated result commits. A completed scene or successful first AI layer on a blank timeline consumes one generation. The same commit converts held counts to completed counts, activates the editing allowance and evaluates the alert. A partially streamed scene retains its resumable state. Terminal failure before successful completion releases the generation reservation. Recoverable retries reuse a live reservation. Handle Python failure handling and PostgreSQL timeout settlement through the same idempotent accounting rules. A lost worker lease cannot publish or settle a successor's work.
5. Reconcile stranded holds during existing worker maintenance using persisted job and run outcomes. A committed result wins over a later queue timeout. Require evidence of a terminal outcome before releasing a hold. Keep provider attempt counts visible separately, including repairs or a response lost after dispatch.

### Editing tokens

Use a stable originating video ID across manual forks and retries. The initial video generation has its own video credit. Charge subsequent AI layer additions and changes against the same video's cumulative input and output token total. Apply the tier's prompt character limit at submission, up to the current 4,000-character maximum. Track successful edit counts and token use separately. Registration preserves both.

Record an edit reservation at enqueue for either tier, enforcing a finite limit when configured. Settle it on success and release it on terminal failure. Persist the accepted policy version and token ceiling with the reservation. Before each model request, atomically reserve a conservative input bound for the fully assembled prompt and a bounded output allowance within the remaining tokens. Limit the provider output accordingly. Refuse a call that cannot fit and explain the remaining allowance. Include context and internal prompt text. Exclude duplicate deliveries and avoid counting components twice when total usage is present.

The current streaming path consumes content and can stop at the model's final scene record. Read bounded usage metadata through the transport's completion even after that record. Prefer verified provider usage. On missing usage or interruption after dispatch retain the conservative charge, label it estimated and reconcile once if authoritative usage arrives. Release unspent holds for failures before dispatch. Record each actual provider attempt once. Verify the gateway's counting and output-limit behavior with a controlled fixture before promising exact counts.

## Production footprint and verification

- Keep encoding on the creator's device. Reuse generated assets, the existing upload resume path, caption-first analysis, cached transcripts and on-demand previews. Measure proxy bytes, peak worker memory, queue wait, AI attempts by operation, storage growth and first playable preview on a representative workload. Tune existing worker limits from measurements on the 2 GB worker configuration.
- Check the documented 25 GB host's free-space margin, reserve upload space across guest projects, and enforce owner and global storage limits. Use existing cleanup for abandoned uploads. Verify bucket lifecycle rules for temporary previews and segments (7 days) and cached audio (30 days). Protect saved work, active uploads and shared references. Review guest retention separately before any deletion of saved work.
- Rehearse migration on a populated database. Seed existing generated video origins once and give historical videos a fresh editing balance where reliable usage is absent. Use successful scene runs and legacy ready generations for current-month backfill. Group retries by origin, skip manual forks and count the first successful AI action on a blank origin once. Exclude release fixtures. Use the generation pause switch to drain old writers before enforcing new reservations. Reconcile usage, raise any threshold already crossed once and verify the migration can rerun. Preserve old drafts, exports, receipts and ownership. Validate backup restoration and the existing browser-only staging smoke path.
- Run real PostgreSQL concurrency tests at 99, 100, 199 and 200. Exercise duplicate requests, worker crashes, queue recovery, threshold changes, acknowledgment, concurrent operator saves, WIB rollover and an in-flight job across midnight. Verify 100 raises one alert, 101 proceeds, 200 succeeds and 201 queues zero jobs.
- Exercise operator access through the page, direct APIs and database client roles. Only the configured permanent account can view totals, edit policy, see history and acknowledge alerts through the application. Test missing bindings, guests, ordinary members, the right email with a different UUID, the pinned UUID with a changed email, aliases, forged metadata, expired sessions, Auth failure and a browser that switches users while the form is open. Use synthetic test identities.
- Change every setting and confirm its effect through the normal workflow after refresh and a process restart. Verify stale saves, invalid combinations, simultaneous edits, tier changes, disabled entry points, earlier work, and the transition to a different reset schedule. Verify edits to cost estimates recalculate the total while preserving actual counters. Test a smaller token limit across a manual fork and an active edit.
- Exercise guest generation through the third video, registration with two remaining, the sixth attempt, abusive bursts, isolation across accounts, a blank first prompt, manual forks, failed/resumed edits, missing stream usage and token exhaustion under concurrent requests. Use a controlled provider to verify call counts without spending subscription credits.
- Run type checks, build, web, database and worker tests. Verify actual guest and registered flows on desktop and mobile, with keyboard, console, network and ownership checks. Record interaction results, accessibility and performance evidence through the antislop delivery gate before implementation handoff.

## Boundary checks for the builder

These examples use the default settings and a creator with personal credit. Each row is an independent case.

| Starting state | Action | Required outcome |
| --- | --- | --- |
| 99 completed, 2 reserved | Both finish together | 101 completed, one alert at 100 |
| 199 completed, 0 reserved | Two creators submit | One job starts, the other sees capacity pending |
| 199 completed, 1 reserved | The last job fails | 199 completed, one place opens |
| 200 completed | The owner raises the cap to 220 | 20 places open immediately, previous acknowledgment persists |
| 150 completed, 2 reserved | The owner lowers the cap to 150 | Both jobs may finish, further admissions pause |
| 3 guest videos used | The owner sets the registered allowance to 7 and the guest registers | 4 personal places remain subject to shared capacity |
| 600,000 edit tokens used | The owner lowers the limit to 500,000 and later raises it to 750,000 | AI editing pauses, then 150,000 tokens become available |
| Signed in as the operator | Switch accounts before saving | The server refuses the save and the browser clears private data |
| 100 completed in December | A December reservation finishes in January | December reaches 101, January's pool stays available |

The builder chooses internal table names, indexes, component boundaries and test fixtures. The owner reviews the proposed operating rules, alert placement and cost assumptions before implementation.
