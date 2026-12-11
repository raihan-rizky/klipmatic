# Coolify deployment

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

Production requires login; the unsigned guest cookie is only enabled by
`ALLOW_GUEST_ACCESS=true` in the development environment.
Initial email/password signup confirms accounts immediately; SMTP is not configured.
Configure an SMTP provider and set `GOTRUE_MAILER_AUTOCONFIRM=false` when email
verification is required. Highlight analysis uses the user's API key from Settings,
or optional operator `LLM_API_KEY`, `LLM_BASE_URL`, and `LLM_MODEL` values.

CI runs tests, type checking, the web build, and deployment-command regression
tests on pushes and pull requests. The separate **Klipmatic Coolify** workflow
starts after CI succeeds for a push to `main` in this repository. It deploys the
upstream CI run's exact commit through Coolify on `pos-vps`, waits for deployment
completion, then checks the public database health endpoint. Pull requests,
failed CI runs, and CI runs from other branches never deploy.

Deployment retries use **Actions → Klipmatic Coolify → Re-run failed jobs**.
The server rejects a tested commit if `main` has advanced, so retry the latest
eligible run. SSH credentials are written to a private temporary directory and
removed on both success and failure. Repository secrets `VPS_DEPLOY_KEY` and
`VPS_KNOWN_HOSTS`, and variables `VPS_HOST`, `VPS_PORT`, and `APP_URL` are required.
The SSH key only runs `/usr/local/bin/klipmatic-deploy`, installed from `trigger.py`.
Its private API configuration is `/root/.config/klipmatic-deploy.json` on the VPS.
It does not grant GitHub Actions an interactive shell.

Set Coolify's custom Compose build command to `bash deploy/build-production.sh`.
Its Compose v5 helper delegates builds to Bake, which needs explicit host-network
permission on this VPS. The script resolves the build configuration into a
private temporary file outside the build context, grants the requested network
permission, and builds services sequentially to stay within the VPS RAM limit.
Keep its target list in sync when adding another service with a build context.
The VPS's IPv6 route to npm currently stalls. For the web build, the script
resolves npm's current IPv4 address and supplies a build-only hostname mapping.
TLS verification, the frozen lockfile, and package integrity checks remain enabled.

The host retains its existing Nginx service. Coolify's automatic reverse proxy is
disabled because services publish their assigned NAT ports directly. Docker keeps
its existing firewall configuration; `klipmatic-docker-egress.service` provides
outbound NAT for the Coolify and application networks. Docker's host gateway is
explicitly set to `172.21.0.1` because the default bridge is disabled.

Before changing migrations or removing the application, back up its PostgreSQL
database, MinIO volume, and the private encryption/signing keys. Redeploying keeps
volumes; deleting volumes destroys that data. The migration container records each
SQL migration and applies it once in a transaction.
