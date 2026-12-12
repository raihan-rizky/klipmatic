# Project recovery verification — 12 December 2026

The candidate implementation passed 90 focused TypeScript tests across six suites and all five configured typecheck tasks. Tests use disposable PostgreSQL for ownership, legacy `dead/SOURCE_BLOCKED`, replacement deduplication, old-tab rejection, permanent/configuration categories, serialization and actual concurrent worker/HTTP row locks. Server-page and React tests cover the existing candidates view, countdown clock skew, disabled pending retry, terminal polling and successful refresh.

Chrome DevTools MCP 1.16.0 also exercised the actual `JobProgress` component and application CSS in an isolated Linux Chrome container. The container had no external network, no credentials, no database and a synthetic API. It used the verified browser-runtime image with current UI fixture assets mounted read-only. This is component-level visual evidence, not an authenticated production or full Next.js integration test.

The MCP check confirmed:

- Terminal status shows **Proses terhenti** and **Coba lagi**, with one GET, no further polling during the observation window and zero refreshes.
- One retry click sends one POST and displays **Menyiapkan video**.
- A server clock five minutes behind the browser still displays **Mencoba ulang (2/3) · 60 detik lagi**.
- Completion sends one GET and exactly one result refresh.

Evidence: [machine-readable results](browser-retry-ui/report.json), [terminal view](browser-retry-ui/terminal.png), [scheduled retry](browser-retry-ui/retry-wait.png), [completion](browser-retry-ui/completed.png).

The original full Next.js guest-mode test-server launch was rejected by automatic approval review with the reason “blocked by policy”; it was not retried through another launch mechanism. The static fixture provides a safer visual check, while separate tests exercise the real routes and database transactions. Desktop MCP attachment was unreliable, so the final visual proof ran in the isolated VPS test container. The Windows static server stopped automatically; cleanup of desktop fixture tabs could not be verified after a further MCP timeout. The Linux test container exited and was removed.

No production migration, job replay, push or deployment occurred.
