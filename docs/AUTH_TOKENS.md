# Refresh token rotation, revocation and sessions

How FireLater issues, rotates and revokes authentication tokens, and what to
do when something looks wrong. Code: `backend/src/services/auth.ts`,
`session-repository.ts`, `token-revocation.ts`, `middleware/auth.ts`,
`routes/auth.ts`; schema in migration `059_refresh_token_rotation`.

## Model

| Token | Form | Lifetime | Where it lives |
| --- | --- | --- | --- |
| Access token | JWT signed with `JWT_SECRET`, claims `userId, tenantSlug, roles, sid, rtv` | `JWT_ACCESS_EXPIRY` (1h) | the client (memory / `Authorization` header) |
| Refresh token | 64 random bytes, hex | `JWT_REFRESH_EXPIRY` (7d), sliding | `httpOnly`, `SameSite=Strict` cookie `refreshToken`; the database stores only its SHA-256 |
| Session | row in `<tenant>.auth_sessions` | until revoked or the last refresh token expires | database |

Refresh tokens are opaque random strings, not JWTs, and there is no separate
`JWT_REFRESH_SECRET`: a stolen database row cannot be replayed because only
hashes are stored.

* `sid` is the session (one per login) the access token belongs to. Password,
  registration and SSO (OIDC and SAML) sign-ins all create one.
* `rtv` is `users.refresh_token_version` at issue time. Bumping the version
  (password change or reset, "revoke all sessions", admin revoke) invalidates
  every older session and access token of that user in one step.

## Threats and what answers them

| Threat | Answer |
| --- | --- |
| Database or backup leak | only SHA-256 hashes of 64 random bytes are stored |
| Refresh token copied from a browser or log | single use; a replay revokes the session and is audited |
| Script injection reading the refresh token | the cookie is `httpOnly` |
| Cross-site request using the cookie | `SameSite=Strict` |
| Stolen access token | short lifetime; revoking its session or the user's sessions refuses it at once |
| Cookie replayed from another machine | optional device binding (a tripwire, not attestation) |
| Password guessing | the account locks for 30 minutes after 5 failures; `login_failed` is audited |

Known limits:

* The web app keeps the **access** token in `localStorage`, so script injected
  into the page can read it for as long as it is valid.
* Deactivating a user in user management stops the next refresh, but access
  tokens already issued work until they expire. To cut them off now, also call
  `POST /v1/auth/users/:userId/revoke-sessions`. (Directory-provisioned users
  are refused immediately.)
* Disabling an SSO provider likewise stops refresh; issued access tokens run out
  on their own. Deleting the provider revokes its sessions immediately.
* Two browser tabs that refresh at the same instant with the same cookie look
  like a replay, and the session is revoked.

## Rotation and reuse detection

Each `POST /v1/auth/refresh` exchanges the presented refresh token for a new
access token **and a new refresh token** (`generation + 1`, new 7 day expiry).
The old token is marked `rotated_at` in the same transaction; exactly one
concurrent request can win that update.

A refresh token that was already exchanged is presented again only if it was
copied (stolen cookie, leaked log) or the client raced itself. FireLater
assumes theft: the **whole session** is revoked (database, Redis, access
tokens), `token_reuse_detected` is audited at severity `high`, and the user has
to sign in again. Clients must therefore serialise refresh calls (one in
flight per session) and always store the newest cookie.

## Revocation list (Redis)

Postgres is authoritative for refresh tokens. Redis makes revocation immediate
for access tokens that are already issued and gives refresh a fast negative
path. Every entry is a key with a TTL equal to the longest the revoked thing
could still be presented, so the list cleans itself up:

| Key | Meaning | TTL |
| --- | --- | --- |
| `auth:revoked:rt:<tenant>:<sha256>` | refresh token revoked | `JWT_REFRESH_EXPIRY` |
| `auth:revoked:sid:<tenant>:<sessionId>` | session ended; its access tokens are refused | `JWT_ACCESS_EXPIRY` |
| `auth:min-rtv:<tenant>:<userId>` | lowest valid `rtv` for access tokens | `JWT_ACCESS_EXPIRY` |

(Individual keys rather than one Redis set, because set members cannot carry
their own TTL.) `authenticate`, `requirePermission`, `requireRole` and
`optionalAuth` check the session and version keys on every request; the
WebSocket endpoint checks them on connect and closes revoked connections.

If Redis is unreachable the checks **fail open** and log a warning: refresh
still validates against Postgres, but already-issued access tokens stay usable
until they expire (at most `JWT_ACCESS_EXPIRY`). Keep the access lifetime short
if that window matters to you.

## Sessions

`auth_sessions` records, per login: user, IP address, User-Agent, optional
device id and fingerprint, creation / last use / expiry, rotation count and
revocation time and reason (`logout`, `reuse_detected`, `device_mismatch`,
`password_changed`, `password_reset`, `revoked`, `revoked_all`,
`admin_revoked`, `version_mismatch`, `sso_logout`, `sso_provider_removed`,
`directory_sync`). Expired sessions and long dead tokens are
purged on login.

| Endpoint | Who | Purpose |
| --- | --- | --- |
| `GET /v1/auth/sessions` | signed-in user | own active sessions, `current` marks this one |
| `DELETE /v1/auth/sessions/:sessionId` | signed-in user | sign one device out |
| `POST /v1/auth/sessions/revoke-all` | signed-in user | sign every device out, this one included |
| `GET /v1/auth/users/:userId/sessions` | `admin:read` | a user's active sessions |
| `POST /v1/auth/users/:userId/revoke-sessions` | `admin:write` | compromised account, offboarding |
| `GET /v1/auth/audit` | `admin:read` | authentication events for security review |

## Device binding (optional, off by default)

Set `AUTH_DEVICE_BINDING=true` to bind each session to the device that logged
in. The fingerprint is `SHA-256(User-Agent + "\n" + device id)`; the device id
is any stable client-chosen value (for example a random UUID kept in local
storage) sent as the `x-device-id` header or `deviceId` body field on login,
registration and refresh. An SSO sign-in is a browser redirect that carries no
device id, so an SSO session is bound at its first refresh instead. A refresh from a different fingerprint is refused, the session is
revoked and `device_mismatch` is audited. Sessions created while binding was
off are not bound. This is a tripwire against a copied cookie, not strong
device attestation: a thief who also copies the User-Agent and device id passes
it, and a browser update that changes the User-Agent forces a new sign in.

## Audit events

Written to the tenant audit log (entity type `auth`, hash-chained like every
other record, see `AUDIT_LOGGING.md`) with IP, User-Agent, request id and
session id. The refresh route is excluded from the generic request hooks, so the
service writes these itself.

| Action | When | Outcome / severity |
| --- | --- | --- |
| `token_issued` | login, registration, SSO sign-in (`metadata.method` is `password` or `sso`) | success / info |
| `token_refreshed` | successful rotation | success / info |
| `token_refresh_failed` | unknown, expired, revoked or version-mismatched token, or inactive account (reason in `metadata.reason`) | failure or denied / low |
| `token_reuse_detected` | rotated token replayed, or rotation race lost | denied / high |
| `device_mismatch` | device binding refused a refresh | denied / high |
| `token_revoked` | logout, session revoke, revoke all, admin revoke, password change or reset, SSO sign-out, SSO provider removal, directory deactivation or rename (reason in `metadata.reason`) | success / info |

Query them with `GET /v1/auth/audit?action=token_reuse_detected&userId=...`
(or the generic `/v1/audit?entityType=auth`). `token_reuse_detected` and
`device_mismatch` are good candidates for an audit alert rule.

## Best practices

* Keep `JWT_ACCESS_EXPIRY` short (15m to 1h); revocation of access tokens
  depends on Redis and on this expiry as the backstop.
* Serve over TLS only; leave `DISABLE_SECURE_COOKIES` unset in production.
* Never log or store refresh tokens client side outside the cookie.
* Clients: one refresh in flight per session, replace the cookie from every
  response, treat any 401 from `/refresh` as "sign in again".
* Alert on `token_reuse_detected` and repeated `device_mismatch` for one user.
* On suspected compromise use `POST /v1/auth/users/:userId/revoke-sessions`,
  then reset the password.
* Run Redis with persistence or accept that a Redis flush re-opens the
  access-token window described above (refresh tokens stay revoked in Postgres).

## Upgrading

Migration `059_refresh_token_rotation` adds `users.refresh_token_version`,
`auth_sessions` and the new `refresh_tokens` columns to every tenant schema and
to `tenant_template`. Refresh tokens issued before the upgrade have no session:
the first refresh adopts them into a new session. Access tokens issued before
the upgrade carry no `sid` / `rtv` and are only subject to normal expiry.
