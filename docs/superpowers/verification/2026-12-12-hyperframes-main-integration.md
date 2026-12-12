# Hyperframes main integration verification

Date: 2026-12-12, Asia/Jakarta. Feature: `5d051e9`. Main baseline: `293775b`.

The user explicitly authorized merging and pushing `main`. This record covers integration of the completed Hyperframes feature with the newer authentication, production packaging and deployment changes on `main`. The [initial feature verification](2026-12-12-hyperframes-projects.md) retains the browser, renderer and exported-video evidence.

## Integration fixes

- Preserved standalone Next packaging, main's auth guards and production deployment configuration while including both Hyperframes workspace manifests and offline font assets.
- Updated the Hyperframes route boundary for nullable authentication: signed-out requests return 401. The regression failed with 500 before the fix and passed afterward.
- Made known RLS policies repeatable and refreshed them transactionally in the production migration runner. An existing database now receives the new Hyperframes policies even when `900_rls.sql` was recorded by an earlier release. Numbered migrations remain once-only.
- Regenerated the merged Bun lockfile and verified a frozen installation. The YouTube adapter retains its own undici dependency version.
- Included the Hyperframes Vitest projects while preserving the Node-test adapter exclusion. Set the logging-format test environment before module import, matching when the logger captures configuration.

## Measured checks

| Check | Result |
| --- | --- |
| Frozen dependency installation | Passed |
| Workspace typechecks | 5 tasks passed |
| Python suite | 317 passed |
| Final broad TypeScript run | 484 passed; one timed out; five skipped after a setup timeout |
| Affected TypeScript files after VPS build I/O stopped | All six tests passed |
| Authentication and policy regressions | 6 passed |
| Logging-format focused check | 10 passed; also passed in the final broad run |
| Deployment workflow tests | 6 passed |
| YouTube adapter Node tests | 2 passed |
| Working and staged diff whitespace checks | Passed |

All 490 TypeScript cases have passing evidence across the final broad run and the focused recheck. This is not a claim that a single full-suite run was entirely green. The resource-related failures were a ten-second database setup timeout in `createProject.test.ts` and a twenty-second timeout in `rlsRefresh.test.ts`; both files passed after the disk-heavy build stopped. An earlier Python run lost its SSH database tunnel and was superseded by the complete 317-pass run.

## Existing production database upgrade

A disposable PostgreSQL database was initialized with main's migrations 0000 through 0005, policies and production migration runner. An existing account/profile was created before installing the merged migration 0006 and policy runner. The actual production script was run twice.

The upgrade and repeat run both passed: migration 0006 was recorded once, all six Hyperframes tables had RLS enabled, the generated-media ownership policy was updated, and the existing account was preserved. The automated policy regression additionally confirms that repeated refresh preserves an existing project while rejecting cross-owner reads.

## Build and external-service limits

The merged Windows build compiled the web application, passed type validation and generated all eleven static pages. Renderer and worker bundles also built. Windows then denied standalone symlink creation with `EPERM`; the production standalone setting was retained.

A Linux container completed the frozen install of 752 packages. The subsequent Docker layer commit exhausted the small VPS disk budget, so that attempt was cancelled and its disposable intermediate container removed. Linux standalone packaging is not established by the dependency-install result.

The final Linux retry kept dependencies in a memory-backed mount to avoid another disk-heavy dependency layer. It installed all 752 packages in 11.70 seconds and compiled the web application successfully in 3.3 minutes. During the following type-validation step, the container hit its 2,400 MB memory limit (`OOMKilled: true`; the Next build worker received `SIGKILL`). This retry therefore does not verify standalone packaging or a final web Docker image. The separate local workspace typechecks passed. No further build was attempted on the constrained VPS.

Live model generation, a fresh URL-clipping smoke flow and a completed cold coordinator image build remain unverified for the reasons in the initial report. Actual rendered and exported videos were trusted fixtures. Existing CI runs after the push; its configured image publishing and Coolify deployment remain subject to that pipeline's results. No manual deployment is part of this merge.

## Evidence

Ignored evidence remains in `.superpowers/sdd/2026-12-12-hyperframes-projects/` in the feature worktree: `merge-typecheck.log`, `merge-pytest-recheck.log`, `merge-vitest-final.log`, `merge-database-recheck.log`, `merge-regressions.log`, `merge-deployment-tests.log`, `merge-adapter-tests.log`, `merge-production-upgrade.log`, `merge-build.log`, and `merge-linux-tmpfs-build.log`. The database upgrade scripts and archives remain available for reproduction. No private environment file, provider credential, generated media or build output is included in the commit.
