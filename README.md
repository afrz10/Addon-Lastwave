# AFRUZ AUDIO

AFRUZ AUDIO is a Vercel-hosted operator console and private, per-user HTTP addon for LastWave. This repository was a single README at the time of the engineering pass; there was no existing application, API, database, authentication layer, provider adapter, or addon manifest to migrate or preserve.

## Current scope and honest limitations

- The LastWave endpoints follow the published addon contract: a per-user `manifest.json`, `search?q=...`, and `stream/{id}` under `/a/<hex-token>/`.
- Catalog entries are direct HTTPS media links entered by an administrator, with an explicit rights confirmation. No third-party audio source is bundled, scraped, proxied, or claimed as authorized.
- PostgreSQL integration and migrations target Neon. They are prepared, but the application is intentionally not considered ready until a real Neon `DATABASE_URL`, the first migration, and an administrator password hash are configured.
- The public addon is token-only. Tokens are 256-bit random hex secrets, stored as SHA-256 hashes, revocable, and never returned again after creation.
- No SQLite dependency or persistence assumption existed in the original repository.

## Stack

- Static, responsive operator console in `public/` (no frontend framework/runtime).
- Vercel Node.js functions in `api/`.
- Neon PostgreSQL via `@neondatabase/serverless` and parameterized SQL. Runtime queries use Neon's stateless HTTP driver; operations that need atomicity use Neon HTTP transactions. The migration command uses a single-request Neon serverless `Pool` and closes it after each run.
- SQL migrations in `db/migrations/`; schema entities cover sessions, addon tokens, catalog sources, catalog tracks and renditions, daily usage, security events, and rate-limit buckets.

## Local checks

```sh
npm ci
npm run build
```

The build runs strict TypeScript checking and unit tests. It does not need external credentials and does not pretend to test a live database.

## Environment setup

1. Create a Neon PostgreSQL database and add its pooled connection string as `DATABASE_URL` in Vercel Production, Preview, and Development as appropriate.
2. Generate a scrypt hash for a strong administrator password with `npm run hash:admin`; store only the resulting hash as the sensitive Vercel variable `ADMIN_PASSWORD_HASH`.
3. Run the versioned migrations once against the intended Neon database with `npm run db:migrate`. Do not run migrations against production until the database URL is intentionally configured and reviewed.
4. Redeploy. `/api/health` reports each readiness check without disclosing environment values. Until the database and password hash are present, protected operations return a safe unavailable response.
5. Sign in, add only catalog items you have the right to serve, then create a per-user addon token. The raw token is shown once; paste the generated root URL into LastWave.

See `.env.example` for variable names. Never commit `.env` files or paste database credentials into source control.

## LastWave addon URL and responses

The generated root is `https://<deployment>/a/<64-hex-token>/`. LastWave appends `manifest.json`, `search`, and `stream/{id}`. The addon serves HTTPS only, permits wildcard CORS on addon responses as the LastWave docs require, advertises both `search` and `stream`, reports stored metadata rather than inferring quality, returns `404` for unknown or revoked tokens/tracks, and emits no placeholder audio.

The contract reference used for this implementation is [Build an Addon — LastWave Docs](https://lastwave.clashprojects.in/addons). The implementation deliberately does not claim a live playback test until an authorized catalog and real Neon database are supplied.

## API and admin surface

- `GET /api/health` — readiness of database schema and admin configuration.
- `POST /api/admin?action=login`, `GET /api/admin?action=session`, `POST /api/admin?action=logout` — password verification and revocable, expiring, HTTP-only sessions.
- `GET/POST/DELETE /api/admin?action=catalog` — list, add, and disable catalog entries.
- `GET/POST/DELETE /api/admin?action=tokens` — list, issue once, and revoke addon tokens.
- `GET /api/admin?action=overview|providers|usage|events` — dashboard data, source registry, usage counts, and security activity; `POST/PATCH providers` registers a permitted source and enables/disables it.
- `/a/:token/manifest.json`, `/a/:token/search`, `/a/:token/stream/:id` — LastWave endpoints, with token validation, persistent rate limits, and daily usage tracking.

Admin mutations require a same-origin request and an authenticated session. Passwords use Node's scrypt; database queries are parameterized; request bodies and input fields are bounded and validated. There are no default passwords, demo catalog rows, SQLite fallbacks, or fake database-success modes.

## Deployment

Vercel serves `public/` and builds `api/*.ts` as Node functions. The GitHub repository is the source of truth. No custom domain is assumed. A deployment with missing Neon or administrator configuration can serve the UI but remains deliberately degraded and is not a production-ready audio service.
