# Security notes

- Addon URLs contain bearer credentials. They are generated with 256 bits of entropy, stored only as SHA-256 hashes, shown once at creation, and can be revoked. Do not paste full tokens into logs or support tickets.
- Administrator passwords are never stored in PostgreSQL or source control. `ADMIN_PASSWORD_HASH` contains a versioned scrypt hash; administrator sessions use random opaque cookies stored as hashes, expire after eight hours, and are revoked on logout.
- Admin mutation requests require a matching `Origin`, an authenticated cookie, and bounded JSON. Addon responses are public-CORS by design, but require a valid private token.
- Rate-limit counters, token records, sessions, security events, and usage totals are stored in PostgreSQL; in-memory serverless counters are not represented as durable enforcement.
- Direct stream URLs are validated as HTTPS and rejected when they contain credentials, local/private IPs, local hostnames, or fragments. The server does not fetch user-supplied URLs, avoiding an SSRF proxy. Signed URLs may still be sensitive and must not be logged.
- Search terms are not persisted. Security logs contain event/resource identifiers and a one-way client hash, not passwords, cookies, raw tokens, signed media URLs, or query strings.
- A clean checkout has no external provider integration and no licensed audio corpus. Operators must confirm rights before publishing each catalog entry.
- Until Neon and `ADMIN_PASSWORD_HASH` are configured, protected operations remain unavailable. Do not weaken that behavior to make a deployment appear ready.
