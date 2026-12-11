# Coolify deployment

The production stack is `docker-compose.production.yml`. It contains the web app,
worker, PostgreSQL, Supabase Auth/PostgREST/Realtime, private media storage, and
YouTube download helpers. Database, media, and transcription models use persistent
Docker volumes. Sample-video fallback is disabled.

The initial pos-vps endpoints are:

| Service | URL |
| --- | --- |
| Klipmatic | http://143.20.199.50:29903 |
| Coolify | http://143.20.199.50:29900 |
| Media upload endpoint | http://143.20.199.50:29904 |
| Supabase gateway | http://143.20.199.50:29905 |

The VPS provider forwards ports 29900–29999. Coolify realtime and terminal use
29901 and 29902. Keep SSH inside the VPS on port 22 (public port 29922).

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

CI runs tests, type checking, and the web build on pushes and pull requests. A
successful push to `main` deploys the exact tested commit through Coolify, waits
for deployment completion, then checks the public database health endpoint.
Pull requests never deploy. Repository secrets `VPS_DEPLOY_KEY` and
`VPS_KNOWN_HOSTS`, and variables `VPS_HOST`, `VPS_PORT`, and `APP_URL` are required.
The SSH key only runs `/usr/local/bin/klipmatic-deploy`, installed from `trigger.py`.
Its private API configuration is `/root/.config/klipmatic-deploy.json` on the VPS.
It does not grant GitHub Actions an interactive shell.

The host retains its existing Nginx service. Coolify's automatic reverse proxy is
disabled because services publish their assigned NAT ports directly. Docker keeps
its existing firewall configuration; `klipmatic-docker-egress.service` provides
outbound NAT for the Coolify and application networks. Docker's host gateway is
explicitly set to `172.21.0.1` because the default bridge is disabled.

Before changing migrations or removing the application, back up its PostgreSQL
database, MinIO volume, and the private encryption/signing keys. Redeploying keeps
volumes; deleting volumes destroys that data. The migration container records each
SQL migration and applies it once in a transaction.
