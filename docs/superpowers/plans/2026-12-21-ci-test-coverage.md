# Klipmatic CI test coverage implementation plan

> **For agentic workers** · Execute and verify each task in order. The checkboxes track the work.

**Goal** · Give Klipmatic independent unit, integration, migration, Realtime, and release smoke results.

**Architecture** · Keep the existing CI and Coolify workflow entry points. Use the production migration image for fresh and seeded upgrade checks, and share the authenticated browser Realtime scenario between selective PR CI and image qualification.

**Tech stack** · GitHub Actions, Vitest, Node test runner, pytest, PostgreSQL 17, Supabase Realtime, Docker Compose, Puppeteer.

**Spec** · [Approved CI test coverage design](../specs/2026-12-21-ci-test-coverage-design.md)

## Global constraints

- Every PR and push runs the existing unconditional checks. Only affected PRs run the Realtime job. Every release qualification runs the Realtime and MP4 checks.
- Keep the CI workflow name, path, and final test job stable. Preserve the production receipt version and existing browser smoke assertions.
- PR runner builds use local images and disposable credentials. Release staging tests the published revision and records its digests.
- The required GitHub check can be enabled after a hosted run reports it. Publishing and deploying require the user's explicit instruction.

## Review focus

- Renames out of application paths, unknown changes, and unavailable merge bases must select Realtime.
- An unexpected skip or cancellation must fail the final check.
- A recent failed deployment, superseded runtime, or mismatched deployment SHA must never be used as the schema baseline.
- Missing Drizzle columns must fail even when the two databases match each other.
- A joined channel and a finished worker must still fail the probe if the editor never consumes their event.

### 1. Name and split the checks

Files · .github/workflows/ci.yml, .github/ci/checks.py, .github/ci/vitest-suite.mjs, .github/ci/test-report.py, .github/tests/test_ci_checks.py, apps/downloader/tests/conftest.py.

- [x] Test select_realtime(paths) for documentation-only edits, deletions and renames, code and workflow changes, and an empty or unavailable diff. Test the final job's allowed results for PR and push runs.
- [x] Run Python unittest discovery to confirm the new tests observe the missing behavior.
- [x] Use the full PR merge-base diff with rename detection disabled so both old and new paths classify. Build the merge commit. Run a stable test gate even when an upstream check fails. Wire Unit, PostgreSQL Integration, MinIO Integration, build, and worker image checks with named jobs.
- [x] Put service-backed Vitest files and any pytest module using a real database or HTTP media fixture in Integration. Keep Node suites in Unit, and SQL and deployment-command regressions in their appropriate suites. Keep normal local commands running all tests. Compare discovered test IDs in the old and split invocations.
- [x] Collect JUnit results and report executed and skipped counts. Fail a required CI suite with no tests or with a missing-service skip. Run the existing deployment-command tests and validate the workflow syntax.

### 2. Verify fresh and upgraded databases

Files · .github/ci/production-baseline.py, .github/ci/check-migrations.sh, packages/db/test/migration-contract.ts, packages/db/test/verify-migrations.ts, .github/tests/test_ci_checks.py, .github/workflows/ci.yml.

- [x] Test baseline selection with a failed newer production deployment, a later success after the CI cutoff, and an inconsistent GitHub job SHA. Test catalog comparison with matching fresh and upgraded snapshots that both omit an app-required column.
- [x] Resolve the deployment and candidate SHAs from GitHub Actions and the production deployment statuses. Verify the source Coolify run and deploy job, paginate the history, and report the baseline ID and SHA. Fail with a diagnostic if there is no verified baseline.
- [x] Build candidate and baseline migration images using their respective committed files. Provision two disposable PostgreSQL 17 databases with Supabase test roles, auth shim, and the Realtime publication. Install the candidate into one and the baseline into the other. Seed explicit owner, source, project, and queued job records. Use the candidate migration entry point twice against the seeded database.
- [x] Compare deterministic catalog records, the migration ledger, and the seeded records after both upgrade runs. Validate Drizzle table and column definitions and declared keys, plus job owner access, grants, replica identity, and publication membership. Give any differences an object name and expected and observed values.
- [x] Run the production migrator against local disposable PostgreSQL and test that removing an expected column raises an object-specific error.

### 3. Prove that the editor updates from Realtime

Files · apps/web/scripts/stage-loopback-proxy.mjs, apps/web/scripts/staged-realtime.mjs, apps/web/scripts/staged-realtime-socket.mjs, apps/web/scripts/staged-browser-export.mjs, apps/downloader/scripts/stage_layer_recovery.py, deploy/run-staging-check.sh, .github/workflows/ci.yml.

- [x] Add fixture checks for the scoped WebSocket upgrade and terminal event buffering. Verify that unrelated jobs, nonterminal payloads, and the polling fallback cannot advance the fixture.
- [x] Sign in through staging Auth and open an owned project in its existing layer editor. Pause that tab's two-second fallback and wait for the actual channel subscription. Use the existing worker fixture to exercise the production layer handler and queue completion with deterministic provider output.
- [x] Route only the expected Supabase Realtime WebSocket through staging edge and gateway. Rewrite the origin and public bootstrap key at the browser boundary. Use the signed-in owner's staging session for the channel. Hold fixture changes, verify PostgreSQL is done and the editor still shows a pending layer, then release the matching terminal frame and require the ready layer.
- [x] Wire the scenario into both local-image PR mode and published-image qualification. Check the worker against PostgreSQL and verify terminal-event delivery and a missing editor refresh with Chromium and a local fixture server.

### 4. Gate promotion and verify the rollout

Files · .github/workflows/coolify.yml, .github/tests/test_coolify_deployment.py, deploy/README.md.

- [x] Extend staging receipt tests to fail when Realtime evidence is missing, failed, or belongs to a different revision. Exercise the existing export and storage failure cases as well.
- [x] Verify both staging results before promotion and attach the Realtime evidence for the release SHA and run attempt. Before loading production credentials, verify the GitHub production deployment SHA matches the qualified revision. Preserve the server-side v2 receipt and existing host checks.
- [x] Document the local verification commands and the required GitHub check rollout. Run deployment regressions, workflow validation, and available service tests.

## Hosted verification

- [ ] Run an affected PR and a documentation-only PR in GitHub Actions.
- [ ] Verify the full Docker Compose Realtime and MP4 scenario in staging.
- [ ] Require the reported GitHub Actions test check on main.

The local Windows run verified the Compose configuration, production-migrator behavior on disposable PostgreSQL, the deterministic worker fixture, and Chromium WebSocket handling. The hosted checks exercise Supabase Realtime and the MP4 export with the complete stack. Next.js type checking passed locally. The standalone build reached packaging and stopped at a Windows symlink permission error.
