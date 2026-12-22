# Coolify deployment

## Dev web di Dahono

Branch `dev` membangun `ghcr.io/raihan-rizky/klipmatic/web:dev-SHA`. Deploy
menggunakan project Compose `klipmatic-dev`, dengan database, penyimpanan,
jaringan dan kredensial tersendiri. `IMAGE_TAG` memilih rilis backend yang
kompatibel dengan branch dev. `DEV_WEB_REVISION` memilih commit web di branch
`dev`. Keduanya harus berupa SHA lengkap.

Image dev memakai layer image web rilis yang sudah tersedia pada VPS, lalu
menambahkan file web yang berubah. Saat mengganti rilis dasar, samakan
Actions variable `KLIPMATIC_DEV_BASE_WEB_REVISION` dengan `IMAGE_TAG`
dan build ulang branch `dev`. Gunakan `docker system df -v` untuk melihat
ukuran unik image dev di VPS.

Buat konfigurasi dev sekali dan simpan di luar checkout.

```bash
install -d -m 0700 /etc/klipmatic-dev
python3 deploy/init-dev-web.py /etc/klipmatic-dev/compose.env
```

Salin nilai publik `SUPABASE_ANON_KEY` dari file tersebut ke Actions variable
`KLIPMATIC_DEV_SUPABASE_ANON_KEY` sebelum push ke `dev`. Tambahkan
`IMAGE_TAG` dan `DEV_WEB_REVISION` ke file konfigurasi pada VPS. Setelah build
lulus, pull dan jalankan stack dev dari root checkout `dev`.

```bash
docker compose -p klipmatic-dev --env-file /etc/klipmatic-dev/compose.env \
  -f docker-compose.production.yml -f deploy/docker-compose.dev-web.yml pull
docker compose -p klipmatic-dev --env-file /etc/klipmatic-dev/compose.env \
  -f docker-compose.production.yml -f deploy/docker-compose.dev-web.yml \
  up -d --no-build --pull never --wait
```

Nginx meneruskan hostname dev dari port 80 ke `127.0.0.1:13080`. Pasang
`deploy/klipmatic-dev-nginx.conf` pada host Dahono, jalankan `nginx -t`, lalu
reload Nginx. Periksa `/api/health` melalui URL HTTPS dev dan pastikan respons
menyertakan `X-Klipmatic-Environment: dev`.

Profil default menjalankan web, auth, Realtime, database, penyimpanan dan
koordinator HyperFrames. Profil Compose `jobs` menambah worker media saat
kapasitas VPS dan konfigurasi provider dev tersedia.

## Personal video keys

Apply migration 0022 and start the compatible generation worker before serving personal-key confirmations from the new web image. Both services use the same 4 MiB Docker tmpfs volume at `/run/klipmatic-video-keys` and the installation's existing `BYOK_MASTER_KEY`. The web service checks the filesystem type before accepting a one-time key. The worker consumes the sealed handoff at dispatch and its reaper removes expired handoffs. A creator can re-enter a key lost during a host restart.

For rollback, pause personal-key admissions in Operator Controls, drain or cancel personally funded jobs and then restore older worker code. The Luna quota and alert count only sponsored public videos.

## Hyperframes

The production stack includes the generation worker and a HyperFrames coordinator for private previews and artifact cleanup. Editors encode final MP4s on their own devices. `HYPERFRAMES_ENABLED=false` pauses new generations. `HYPERFRAMES_EXPORT_MODE=paused` pauses HyperFrames layer exports while keeping projects and Saved Videos accessible.

During rollout, configure the host Nginx listener using `deploy/hyperframes-9router-nginx.conf` and the gateway address of the application's Docker subnet. Put the 9Router client key and base URL in `/etc/klipmatic/hyperframes-9router.env` on the host with mode `0600`. Set the Coolify variable `HYPERFRAMES_9ROUTER_ENV_FILE` to that absolute path. Coolify filters external Compose env files, so Docker mounts this file read-only in the Python worker and `uv run` loads it at startup. An unset path selects `/dev/null` for this mount. Verify `cx/gpt-6-luna` through the private `/v1/models` endpoint from the worker. [9Router worker configuration](../docs/hyperframes.md#shared-9router-credential)

The production stack is `docker-compose.production.yml`. It contains the web app,
worker, PostgreSQL, Supabase Auth/PostgREST/Realtime, private media storage, and
YouTube download helpers. Database, media, and transcription models use persistent
Docker volumes. Sample-video fallback is disabled.

MinIO server and client images are built from pinned official source commits in
`deploy/minio/Dockerfile`. The old public `minio/minio:latest` and `minio/mc:latest`
images are unavailable. The build includes the upstream licenses and removes Go
compiler/module caches before saving each build layer. CI builds both targets
and runs the existing storage tests against the resulting server.

The Dahono HTTPS endpoints are:

| Service | URL | Target port |
| --- | --- | --- |
| Klipmatic, Supabase, and media uploads | https://klipmatic-199.abyte.my.id | 29906 |
| Coolify, live logs, and terminal | https://coolify-klipmatic-199.abyte.my.id | 29907 |

The original IP endpoints remain available:

| Service | URL |
| --- | --- |
| Klipmatic | http://143.20.199.50:29903 |
| Coolify | http://143.20.199.50:29900 |
| Media upload endpoint | http://143.20.199.50:29904 |
| Supabase gateway | http://143.20.199.50:29905 |

The VPS provider forwards ports 29900–29999. Coolify realtime and terminal use
29901 and 29902. Keep SSH inside the VPS on port 22 (public port 29922).
Use HTTPS for the browser editor and export APIs. Dahono terminates TLS and
forwards to the target ports above. The application's `edge` service routes
`/auth/v1`, `/rest/v1`, and `/realtime/v1` to Supabase and `/klipmatic/` to MinIO,
preserving the original Host and path for signed uploads. All other paths go to
the web application. Set all three public URL variables below to the Klipmatic
HTTPS origin.

Coolify's separate host Nginx listener is installed from `coolify-nginx.conf` as
`/etc/nginx/conf.d/klipmatic-coolify.conf`. It routes the dashboard, realtime
WebSocket, and terminal WebSocket through one HTTPS hostname. Validate with
`nginx -t` before reloading Nginx.
The `source` Compose project uses `docker-compose.custom.yml` for Coolify's
public websocket host and port: the Coolify HTTPS hostname on port 443. Reverb's
backend remains `127.0.0.1:6001`; the published VPS ports remain 29900–29902.

Set the interpolation variables in the application's Coolify environment settings.
`APP_URL`, `SUPABASE_PUBLIC_URL`, and `R2_PUBLIC_ENDPOINT` are the external URLs.
Generate unique values for `POSTGRES_PASSWORD`, `JWT_SECRET`, `MINIO_ACCESS_KEY`,
`MINIO_SECRET_KEY`, `REALTIME_DB_ENC_KEY` (16 characters),
`REALTIME_SECRET_KEY_BASE`, and `REALTIME_RELEASE_COOKIE`. `BYOK_MASTER_KEY` must
be 32 random bytes encoded as base64. Generate `SUPABASE_ANON_KEY` and
`SUPABASE_SERVICE_ROLE_KEY` as HS256 JWTs signed with `JWT_SECRET`, with the
`anon` and `service_role` roles respectively. Keep service credentials private.

`HTTP_PROXY` and `HTTPS_PROXY` carry the CLIProxy URL. `NO_PROXY` must include
all internal service names listed in the compose file. Proxy secrets belong in
Coolify environment settings and ignored local files, never in Git or build args.

The browser uses the public Supabase gateway. Server requests use
`SUPABASE_INTERNAL_URL=http://supabase-gateway`; both share the same session cookie.
Media uploads use the public signed URL, while server reads use the private MinIO
endpoint. This also works on hosts without NAT loopback.

Production uses Supabase anonymous sign-in for guest editing. The editor starts
a session on first save or generation. Registration keeps the same user ID.
The development cookie is available only with `ALLOW_GUEST_ACCESS=true` outside production.
Pin `KLIPMATIC_OPERATOR_EMAIL` and `KLIPMATIC_OPERATOR_USER_ID` as private runtime
variables for the web service after verifying the owner's existing account.
The verified operator opens controls at `/login#operator` and is exempt from creator
limits and pauses. The panel counts operator videos separately and includes
their provider calls in the usage totals.
Initial email/password signup confirms accounts immediately; SMTP is not configured.
Configure an SMTP provider and set `GOTRUE_MAILER_AUTOCONFIRM=false` when email
verification is required. Clipper highlight analysis prefers operator `LLM_*` values when configured. If those are empty, it tries the user's saved API key from Settings. If no usable user key exists, or the selected provider request fails, analysis falls back to the private 9Router GPT-6 Luna configuration described above (`HYPERFRAMES_9ROUTER_*`).

CI reports Unit, Integration, Database migration, Typecheck and build, and the
offline worker image smoke on pushes and pull requests. The database check
resolves the last successful production deployment recorded before CI started.
It compares a fresh PostgreSQL installation with a seeded upgrade and a second
run of the production migrator. The job prints the baseline and candidate SHAs.

CI also tests Realtime on affected pull requests with runner-local images and
an isolated database and browser session. The selection job explains a skip for
documentation-only PRs. Once the updated workflow has reported on GitHub, set
the final `test` check from GitHub Actions as required on `main` to enforce
this policy. Review the repository's bypass settings when applying the rule.

**Klipmatic Coolify** builds ten images from `docker-compose.build.yml` after
CI passes for a push to `main` or a trusted `release-check/**` branch. The
workflow publishes the images to GHCR under the tested commit, then verifies
a worker's live update in the signed-in editor and runs the existing worker probe
and MP4 export in isolated Compose staging. The version 2 staging receipt
records the tested image digests, saved export, MP4 checksum and frame metadata.
The artifact also includes the Realtime result with the release SHA and project.

A push to `candidate-check/**` runs the candidate's release workflow in staging.
Use it to qualify release workflow changes before merging to `main`. The normal
CI workflow also runs for the candidate commit, and both checks must pass before
cutover.

The production job checks both reports from the same staging attempt. It also
checks that GitHub records the production deployment against the tested revision
on `main`. The server checks the current head and verifies the
pulled images against the tested digests. The trigger waits for the application's
two queue claimers to exit before starting the deployment. In-flight legacy exports
can finish within their execution deadline during this drain. The trigger sets
`HYPERFRAMES_EXPORT_MODE=browser` for the cutover and checks that value in the
running web container. It then waits up to five minutes for the media worker to report
probe capacity. The tagged worker verifies a pre-encoded MP4 through the private
storage and probe path. A smoke failure fails the release job and logs the active
revision, stage and probe job ID. Coolify may already be serving the candidate.

Deployment retries use **Actions → Klipmatic Coolify → Re-run failed jobs**.
The server rejects a tested commit if `main` has advanced, so retry the latest
eligible run. SSH credentials are written to a private temporary directory and
removed on both success and failure. Repository secrets `VPS_DEPLOY_KEY`,
`VPS_KNOWN_HOSTS`, and `SUPABASE_ANON_KEY`, and variables `VPS_HOST`, `VPS_PORT`, and
`APP_URL` are required. Only the public Supabase anon key and public URL enter
the web image. Runtime secrets and CLIProxy credentials never enter builds.
The SSH key only runs `/usr/local/bin/klipmatic-deploy`, installed from `trigger.py`.
Its private API configuration is `/root/.config/klipmatic-deploy.json` on the VPS.
It does not grant GitHub Actions an interactive shell.

The deploy command receives the tested SHA, staging evidence, and a short-lived
GitHub Actions registry token over SSH stdin. It pulls the fixed application
images, checks their revision labels and digests, removes temporary registry
credentials, and sets Coolify's `IMAGE_TAG`. Production Compose uses image
references. The trigger sets the custom build command to `true` and starts the
existing Compose project with `up -d --no-build --pull never --remove-orphans`.
The Coolify override reuses the application bridge. Compose 2.24.4 or newer
supports the `!override` tag.
All dependency images are also pulled before deployment. This avoids retaining
compiler layers and build caches on the 25 GB VPS. Keep the trigger's service
and dependency lists in sync with production Compose when adding a service.

The VPS retains the live image set and the staging-qualified candidate while a
release is in progress. Before pulling a candidate, the trigger removes older
local release tags. It releases the previous set after the live smoke check
passes. Docker images referenced by running or stopped containers are retained.
The same scoped cleanup includes unused historical renderer tags. Staging runs
on a GitHub runner.

Worker startup and release smoke fixes can reuse the pinned media worker layers
already on the VPS. The build compares worker inputs with that base, copies the
changed files into the worker, and checks the published layer digests.
The sound-effect release also reuses the running PostgreSQL, migration, MinIO, storage initializer, and YouTube adapter layers when their build inputs match the installed revision. The updated downloader uses the existing pinned runtime layers when its changes are limited to the reviewed Python modules and catalog copies. Changes outside the allowed inputs use full builds. All images retain the new release label and pass the same staging checks before deployment.

### Prepare the worker check

Create a dedicated profile in the production database using an operator
connection. Copy the returned UUID into the application's runtime
`RELEASE_SMOKE_OWNER_ID` setting.

```sql
insert into profiles (user_id, display_name)
values (gen_random_uuid(), 'Release smoke')
returning user_id;
```

### Qualify the browser cutover

Run the staging check on a Linux Docker engine with Compose 2.24.4 or newer,
Python 3, the Bun version in `package.json`, installed workspace dependencies,
and access to the revision-tagged GHCR images. Use a fresh `klipmatic-stage-`
project name and a staging dotenv file. The check generates disposable credentials
and uses private networks, volumes and a MinIO bucket. Its browser connects through
a loopback proxy inside a disposable worker container. Set
`KLIPMATIC_WEB_BUNDLE_ORIGIN` to the public `APP_URL` used to build the
web image so the staging browser can route its Realtime connection to the
isolated gateway.

```bash
KLIPMATIC_WEB_BUNDLE_ORIGIN="$APP_URL" KLIPMATIC_REALTIME_REPORT="$PWD/realtime.json" \
  bash deploy/run-staging-check.sh "$REVISION" klipmatic-stage-release stage.env
```

Use `KLIPMATIC_STAGE_MODE=pr` with the checked-out commit SHA to build local
images and run the Realtime scenario. Both modes require an existing empty
dotenv file or a staging dotenv file. This output includes the staged revision,
the job and project IDs, and the phase where validation stopped.

The default `browser-only` profile uses the production image set. The optional
`KLIPMATIC_RELEASE_PROFILE=browser-compat` profile adds the historical renderer on
an isolated network for reference testing. It requires a renderer image published
for the same revision and digest-verifiable in GHCR. The normal release image
matrix builds the ten images used by `browser-only`.

During the authorized cutover window, install the version 2-compatible
`deploy/trigger.py` as `/usr/local/bin/klipmatic-deploy`, owned and executable by
root. Retain the existing application UUID, token and scoped SSH key. After the
browser-only staging receipt passes, set `"minimum_receipt_version": 2` in
`/root/.config/klipmatic-deploy.json` before triggering the release. The trigger
checks that minimum before pulling any image or draining any worker. Migration
`0011` requires the old claims to be settled. It keeps saved media, makes unfinished
layer exports available for manual retry, and closes the old render queue.

### Recover a release

When a smoke check times out with active jobs, its deployment receipt keeps
the fixture IDs. After worker recovery an authorized operator can rerun
`python -m scripts.release_smoke --mode browser-storage --revision SHA --deployment-id ID` in the
active worker using the logged deployment ID. A completed check keeps its
report after the private fixtures are cleaned up.

After a pre-switch failure, the trigger can restart the previous claimers while
the old web container is active and the database is still compatible. Once `0011`
commits, keep that migration and the receipt minimum in place. For an authorized
rollback, select a staging-verified browser build that supports `0010` and `0011`,
then pull and verify its pinned image digests. Set `git_commit_sha` and `IMAGE_TAG`
through Coolify and use the same Compose project and persistent volumes.

During the first cutover, use `HYPERFRAMES_EXPORT_MODE=paused` on the current
build if there is no earlier qualified browser build. Recreate the web service
with that configuration and confirm that projects and saved MP4s still open.
After recovery, restore `browser` and explicitly retry a frozen export. Rehearse
both modes in isolated staging and record the tested revision and outcome.

[Coolify application update](https://coolify.io/docs/api/endpoints/applications/update-application-by-uuid) · [Compose profiles](https://docs.docker.com/compose/how-tos/profiles/)

`build-production.sh` remains available for local image smoke builds and the CI
storage test. It reads `docker-compose.build.yml`; it is no longer run on the VPS.

The host retains its existing Nginx service. Coolify's automatic reverse proxy is
disabled because services publish their assigned NAT ports directly. Docker keeps
its existing firewall configuration; `klipmatic-docker-egress.service` provides
outbound NAT for the Coolify and application networks. Docker's host gateway is
explicitly set to `172.21.0.1` because the default bridge is disabled.

Before changing migrations or removing the application, back up its PostgreSQL
database, MinIO volume, and the private encryption/signing keys. Redeploying keeps
volumes; deleting volumes destroys that data. The migration container records each
SQL migration and applies it once in a transaction.
