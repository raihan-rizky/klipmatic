# Public generation and operator controls implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Allow immediate guest creation with shared, enforceable allowances, private configuration and recoverable edits.

**Architecture:** PostgreSQL serializes admissions and accounts for committed layer runs. The web app uses the existing Supabase user and project receipts. The worker reserves tokens before streaming, and the client receives only the effective policy for its own actions.

**Tech Stack:** Next.js, TypeScript, postgres.js, PostgreSQL, GoTrue, Python, psycopg, Vitest and pytest.

**Spec:** [Approved design](../specs/2026-12-20-klipmatic-public-generation-design.md)

## Global Constraints

- Use the existing VPS and queue. Keep deployment, paid provider calls and production changes separate from local verification.
- Guest 3/month, member 5 total, one shared pool of 200. Alert once at 100. A per-video lifetime ceiling starts at 1,000,000 tokens. One guest prompt edit and unlimited registered edits within that ceiling.
- Keep the designated email and UUID in private server configuration. Default to denial for the controls.
- Keep the existing dark, cream and lime editor, ENERGY 2 / RHYTHM 2 / MOTION 1. Use native controls and 44px targets.

## Review Focus

- A user opens two tabs at 199 completions. One place is available.
- An owner changes accounts with a settings form open. The old tab loses access.
- A fork of a blank timeline receives an AI prompt. Its origin can be charged only once.
- A provider sends token metadata after the last content record. The worker settles once even after disconnect.
- A user signs up after three generations. Two personal places remain and the guest project stays open.

---

### Task 1. Policy, accounting and durable alerts

Files include `packages/db/migrations/0021_generation_policy.sql`, `packages/db/migrate.sh`, `packages/db/src/schema.ts`, `packages/db/sql/900_rls.sql` and `apps/web/test/generationPolicy.test.ts`.

- [ ] Write real database assertions `expect(accepted).toHaveLength(1)` at 199, `expect(alerts).toHaveLength(1)` at 100 and `expect(remaining).toBe(2)` after guest conversion. Cover recovery, backfill and shared origins.
- [ ] Run `vitest run apps/web/test/generationPolicy.test.ts` against an isolated cluster. Expect missing schema first.
- [ ] Implement private versioned settings, period boundaries, origin tracking and admission on layer-run insertion. Settle on terminal status and deletion. Seed historical usage. Keep receipts and worker timeouts on the same transaction path.
- [ ] Rerun tests for passing boundary, rollback and privacy assertions. Check the scoped diff.

### Task 2. Single-owner controls

Files include `apps/web/lib/generation/policy.ts`, `apps/web/lib/generation/operator.ts`, `apps/web/app/api/operator/route.ts`, `apps/web/components/OperatorControls.tsx`, `apps/web/app/login/page.tsx` and `apps/web/test/operator.test.ts`.

- [ ] Test `expect(isOperator(switchedUser)).toBe(false)`, mismatched UUID, aliases, unset configuration, invalid settings and stale revisions with `vitest run apps/web/test/operator.test.ts`. Expect missing module.
- [ ] Implement `isOperator(user: User | null): boolean` with both private bindings. Serve protected GET, update and acknowledge operations. Save a complete validated policy with version and audit record. Reuse PostgreSQL worker limits and show their effective values.
- [ ] Build the account form, display totals, unread warnings and history, test changes and rerun both suites.

### Task 3. Guest sessions and editor limits

Files include `apps/web/app/editor/page.tsx`, `apps/web/lib/auth/currentUser.ts`, `apps/web/components/PasswordAuthForm.tsx`, `apps/web/components/hyperframes/useHyperframeProject.ts`, `apps/web/lib/hyperframes/routes.ts`, `apps/web/lib/hyperframes/layers.ts`, `apps/web/app/api/hyperframes/projects/[[...path]]/route.ts` and the editor controls.

- [ ] Exercise guest sign-in and conversion with `expect(signUp).not.toHaveBeenCalled()` in `apps/web/test/PasswordAuthForm.test.tsx`. Run the test before linking a guest.
- [ ] Allow a blank editor and initialize a verified anonymous session only on persistence. Keep ownership and pending receipts. Check every feature on server entry, return actionable failures, and refresh balances with the editor lifecycle.
- [ ] Apply rate and storage controls, keep proxy and key access for permanent users, update production and local configuration. Run web tests, including a manual fork with a shared edit balance.

### Task 4. Worker usage and production checks

Files include `apps/downloader/app/hyperframes/layer_stream.py`, `apps/downloader/app/hyperframes/layer_generation.py`, `apps/downloader/app/handlers/analyze.py`, `apps/downloader/tests/test_hyperframe_layer_stream.py` and deployment configuration.

- [ ] Add a stream fixture with late usage and assert `usage["total_tokens"] == 42`. Run `python -m pytest tests/test_hyperframe_layer_stream.py` from the downloader. Expect missing usage.
- [ ] Reserve input and output under an origin lock. Limit model output and collect late usage with a conservative fallback. Persist attempts, failures and alert events. Apply preview count from the live policy.
- [ ] Rerun Python tests, Vitest, typecheck and production build. Exercise real browser controls on desktop and mobile using isolated data. Record the gate evidence and remaining external dependencies. Keep unrelated work out of commits.
