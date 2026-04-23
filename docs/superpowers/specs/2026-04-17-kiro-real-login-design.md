# Real Kiro Native Login in CRS

Date: 2026-04-17
Status: Drafted from approved design, ready for implementation planning

## Context

CRS already has an approved broad Kiro runtime design in `docs/superpowers/specs/2026-04-16-kiro-design.md`, and it already has a narrower persistence design in `docs/superpowers/specs/2026-04-17-kiro-login-persistence-design.md`.

The remaining blocker is no longer account materialization itself. The blocker is that Kiro login session creation still returns placeholder URLs, and the callback path does not execute a real upstream Builder ID or AWS IDC exchange. That leaves the admin SPA with a fake login experience even though Kiro account storage, refresh, scheduler, quota, and audit scaffolding already exist.

This design closes that gap by replacing the placeholder Kiro login flow with a native CRS implementation that preserves current CRS admin contracts while porting the proven Kiro auth semantics from CLIProxyAPIPlus as faithfully as possible.

## Goals

- Replace placeholder Kiro login-session URLs with real upstream Kiro Builder ID and AWS IDC authorization flows.
- Support both Kiro primary authentication families:
  - Builder ID
  - AWS IDC
- Support both runtime login modes per family:
  - `auth_code`
  - `device_code`
- Preserve current CRS admin entrypoints and frontend interaction model:
  - `POST /admin/kiro-accounts/login-sessions`
  - `GET /admin/kiro-accounts/login-sessions/:sessionId`
  - `GET /admin/kiro-accounts/oauth/callback`
  - `POST /admin/kiro-accounts/import`
- Preserve current CRS public Kiro account semantics:
  - public `expiresAt` remains business or subscription expiry
  - access-token expiry remains `tokenExpiresAt`
  - onboarding remains conservative: created accounts default to `status = 'created'` and `schedulable = false`
- Add a durable background "guardian" path so pending login sessions continue to progress and expire correctly even if the admin UI is idle.
- Preserve or improve current refresh compatibility with CLIProxyAPIPlus semantics, including device-registration credential fallback when present.

## Non-Goals

- This design does not change Kiro request relay, SSE streaming, token accounting, or usage aggregation contracts already covered by the broader Kiro design.
- This design does not add an OpenAI-compatible surface.
- This design does not require Kiro IDE on the remote machine.
- This design does not change `config/config.js`.
- This design does not implement Kiro account deletion in this phase.
- This design does not invent a separate Kiro admin console outside the existing CRS account UI.

## Chosen Approach

The chosen approach is a hybrid native CRS implementation:

- CRS keeps its own admin routes, account model, Redis layout, scheduler, refresh service, and admin SPA contract.
- Kiro upstream login semantics are ported from CLIProxyAPIPlus as closely as possible.
- `auth_code` is the primary web-first path.
- `device_code` remains a first-class fallback for both Builder ID and IDC.
- A dedicated background worker advances pending device-code sessions and expires stale sessions.

This avoids three bad outcomes:

- keeping the current fake `example.invalid` URLs
- bolting CRS onto CLIProxyAPIPlus as an external sidecar
- over-generalizing into a new cross-platform auth framework that CRS does not otherwise use

## External Contracts That Must Remain Stable

### Admin API Envelope

All Kiro admin APIs keep the current CRS JSON envelope:

- success: `{ success: true, data: ... }`
- error: `{ success: false, error: ... }`

The frontend store already depends on this shape.

### Account List Contract

`GET /admin/kiro-accounts` continues returning Kiro public account objects compatible with `kiroAccountService.toPublicAccount()`.

The following fields must remain stable because current admin UI, dashboard composition, reconciliation, and refresh logic already depend on them:

- `id`
- `name`
- `description`
- `accountType`
- `platform`
- `status`
- `isActive`
- `schedulable`
- `errorMessage`
- `createdAt`
- `lastRefreshAt`
- `lastUsedAt`
- `ownerName`
- `ownerDisplayName`
- `ownerEmail`
- `region`
- `startUrl`
- `rateLimitStatus`
- `overloadStatus`
- `tempUnavailable`
- `authenticationMethod`
- `tokenExpiresAt`
- `subscriptionExpiresAt`
- `expiresAt`

### Login Session Contract

`POST /admin/kiro-accounts/login-sessions` and `GET /admin/kiro-accounts/login-sessions/:sessionId` keep the current public session-centered contract.

Required request fields stay:

- `method`
- `mode`

The current UI-provided optional fields continue to be accepted:

- `name`
- `description`
- `accountType`
- `groupId`
- `groupIds`
- `region`
- `startUrl`
- `expiresAt`
- `proxy`

Public session responses continue to expose these stable fields:

- `sessionId`
- `status`
- `method`
- `mode`
- `name`
- `startUrl`
- `region`
- `authUrl`
- `verificationUrl`
- `expiresAt`
- `accountId`
- `error`

Optional additive fields are allowed when they improve UX and do not break existing UI:

- `completedAt`
- `tokenExpiresAt`
- `statusDescription`

### Callback Route

`GET /admin/kiro-accounts/oauth/callback` remains the shared upstream browser callback endpoint.

The route changes behavior in one important way:

- it returns a small HTML success or failure page for the browser tab instead of a JSON payload intended for programmatic use

This is safe because the CRS admin SPA does not call this endpoint directly. The SPA already relies on polling `GET /login-sessions/:sessionId`.

## Authentication Matrix

CRS must support the following real Kiro login combinations:

| Family | Mode | Purpose |
|---|---|---|
| Builder ID | `auth_code` | Primary web-first Builder ID login |
| Builder ID | `device_code` | Builder ID fallback when callback flow is not viable |
| IDC | `auth_code` | Primary web-first AWS IDC login |
| IDC | `device_code` | IDC fallback flow |
| Manual Import | `manual_import` | Break-glass credential import, not a login session |

`method` normalizes to CRS-facing values:

- `builder_id`
- `idc`
- `manual`

The existing frontend label model remains valid:

- Builder ID
- AWS IDC
- Manual Import

## Redis Data Model

### Session Record

Each login session is stored at:

- `kiro:login_session:<sessionId>`

A separate active-session index is added:

- `kiro:login_session:index`

A per-session lock key is added to prevent double completion:

- `kiro:login_session:lock:<sessionId>`

The session payload contains both public fields and private flow state.

#### Public fields

- `sessionId`
- `status`
- `method`
- `mode`
- `name`
- `description`
- `accountType`
- `groupId`
- `groupIds`
- `startUrl`
- `region`
- `authUrl`
- `verificationUrl`
- `expiresAt`
- `accountId`
- `error`
- `createdAt`
- `completedAt`
- `tokenExpiresAt`
- `statusDescription`

#### Private flow fields

- `state`
- `codeVerifier`
- `codeChallenge`
- `redirectUri`
- `deviceCode`
- `userCode`
- `verificationUri`
- `verificationUriComplete`
- `pollIntervalSeconds`
- `nextPollAt`
- `clientId`
- `clientSecret`
- `clientSecretExpiresAt`
- `clientIdIssuedAt`
- `issuerUrl`
- `proxy`
- `lastPollError`
- `lastPollAt`

These private fields are never returned by standard public session APIs except for values already needed by the UI, such as `authUrl` and `verificationUrl`.

### TTL Strategy

Login sessions keep Redis expiry and explicit `expiresAt`.

Rules:

- pending sessions expire when either the key TTL ends or `expiresAt` is in the past
- completed sessions are not deleted immediately; they are allowed to expire naturally so the SPA can fetch the terminal state and `accountId`
- failed sessions are also allowed to expire naturally for the same reason
- expired sessions are surfaced as `{ sessionId, status: 'expired' }` if the record is gone or if `expiresAt` is in the past

Default session TTL remains 15 minutes unless the upstream device authorization lifetime is shorter, in which case the stored `expiresAt` reflects the earlier upstream deadline.

## Guardian Worker

A dedicated background worker, `kiroLoginSessionWorker`, is added.

Responsibilities:

- scan active Kiro login sessions from `kiro:login_session:index`
- advance eligible pending `device_code` sessions
- mark timed-out pending sessions as `expired`
- remove stale IDs from the active-session index after session expiry
- avoid duplicate completion using a short per-session Redis lock

Lifecycle:

- `start()` runs once during `src/app.js` startup
- `stop()` is awaited during graceful shutdown
- the worker interval is short and cheap; it scans frequently but only performs upstream polling when `nextPollAt <= now`

Why a worker is necessary:

- the admin UI currently polls status manually, not continuously
- a login flow must still complete or expire correctly when the admin browser tab is inactive
- service restarts must not strand pending device-code sessions in permanent `pending`

`GET /admin/kiro-accounts/login-sessions/:sessionId` remains a read endpoint and does not become the primary place where upstream token polling happens.

## Flow Design

### Builder ID `auth_code`

1. `POST /login-sessions` creates a CRS session ID.
2. CRS generates PKCE verifier, PKCE challenge, and random `state`.
3. CRS registers an OIDC client against `https://oidc.us-east-1.amazonaws.com/client/register` with:
   - `grantTypes = ['authorization_code', 'refresh_token']`
   - `redirectUris = ['<callback>?sessionId=<sessionId>']`
   - `issuerUrl = 'https://view.awsapps.com/start'`
4. CRS builds the real Builder ID authorization URL using the registered `clientId`, stored `state`, and PKCE challenge.
5. CRS persists the session with status `pending` and returns the real `authUrl`.
6. Browser is redirected to upstream Builder ID.
7. Upstream redirects back to `/admin/kiro-accounts/oauth/callback?sessionId=<sessionId>&code=...&state=...`.
8. Callback route loads the session, validates `state`, exchanges the code for tokens, fetches user email, materializes the Kiro account, and marks the session `completed`.

### Builder ID `device_code`

1. `POST /login-sessions` creates a CRS session ID.
2. CRS registers an OIDC client against `https://oidc.us-east-1.amazonaws.com/client/register` with:
   - `grantTypes = ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token']`
   - Builder ID start URL `https://view.awsapps.com/start`
3. CRS starts device authorization.
4. CRS stores:
   - `deviceCode`
   - `userCode`
   - `verificationUri`
   - `verificationUriComplete`
   - `interval`
   - `expiresIn`
   - `clientId`
   - `clientSecret`
5. CRS returns `authUrl = verificationUriComplete` and `verificationUrl = verificationUri`.
6. `kiroLoginSessionWorker` polls the OIDC token endpoint when `nextPollAt <= now`.
7. On success, CRS fetches email, materializes the account, and marks the session `completed`.
8. On timeout, CRS marks the session `expired`.

### IDC `auth_code`

IDC `auth_code` mirrors Builder ID `auth_code` with these differences:

- `issuerUrl` is the IDC `startUrl`
- endpoint is `https://oidc.<region>.amazonaws.com`
- the callback exchange uses the region-specific token endpoint
- after token exchange, CRS fetches `profileArn` using the same lookup strategy used by CLIProxyAPIPlus

The session stores both `startUrl` and `region`, and they remain visible on the public account after materialization.

### IDC `device_code`

IDC `device_code` mirrors Builder ID `device_code` with these differences:

- device authorization uses the caller-supplied `startUrl`
- client registration and token polling use `https://oidc.<region>.amazonaws.com`
- success path fetches both `email` and `profileArn`

### Manual Import

Manual import remains a separate break-glass API.

The backend continues to accept the current simple payload:

- `method = 'manual'`
- `mode = 'manual_import'`
- `refreshToken`
- optional `accessToken`
- optional `region`
- optional `startUrl`

The backend is extended to also accept richer optional fields without requiring immediate frontend changes:

- `authenticationMethod`
- `clientId`
- `clientSecret`
- `clientIdHash`

This allows advanced imports to preserve Builder ID or IDC refreshability even when the standard UI does not yet expose all fields.

## Callback Semantics

The callback route performs strict validation:

- missing `sessionId` -> `400`
- missing session -> terminal `expired` page
- callback `error` or `error_description` -> session `failed`
- state mismatch -> session `failed`
- repeated callback after terminal completion -> idempotent success page using stored terminal state

On success the callback route:

- exchanges the code for tokens
- fetches email
- fetches `profileArn` for IDC
- writes or updates the Kiro account
- marks the session `completed`
- clears transient session secrets that are no longer needed
- returns a minimal HTML success page

## Device Polling Semantics

Device-code polling must copy the CLIProxyAPIPlus behavior closely:

- default polling interval is 5 seconds
- if upstream returns a positive `interval`, that interval overrides the default
- `authorization_pending` means leave session `pending`
- `slow_down` means extend the next poll interval by 5 seconds
- polling stops at the upstream device authorization deadline
- any unrecoverable token endpoint error marks the session `failed`

The worker stores `nextPollAt` to avoid duplicate or premature polling.

## Refresh Compatibility and Credential Fallback

### Refresh prerequisites

The current CRS refresh model remains correct:

- `manual` refresh uses the Kiro social refresh endpoint and only requires a refresh token
- `builder_id` refresh requires:
  - `refreshToken`
  - `clientId`
  - `clientSecret`
- `idc` refresh requires:
  - `refreshToken`
  - `clientId`
  - `clientSecret`
  - `region`

### Device registration fallback

To preserve CLIProxyAPIPlus compatibility, CRS adds optional fallback loading of client credentials when all of the following are true:

- account authentication method is `builder_id` or `idc`
- refresh needs `clientId` and `clientSecret`
- one or both are missing from the stored account
- `clientIdHash` exists on the stored account

In that case CRS tries to read:

- `~/.aws/sso/cache/<clientIdHash>.json`

Rules:

- sanitize `clientIdHash` to reject path traversal
- if file load succeeds and contains `clientId` and `clientSecret`, CRS uses them for refresh and backfills them into the stored account
- if file load fails, CRS does not crash the process; refresh proceeds to a typed failure path

This preserves the useful CLIProxyAPIPlus behavior without making Kiro IDE itself a runtime dependency.

### Refresh lead window

CRS keeps the current 20-minute proactive refresh lead window.

That behavior already matches the Kiro reference implementation and should not change in this phase.

## Account Materialization Rules

Account materialization continues to flow through `kiroAccountService`.

The account record created from a successful login session must preserve these fields when known:

- `id`
- `name`
- `description`
- `accountType`
- `platform = 'kiro'`
- `authenticationMethod`
- `status`
- `isActive`
- `schedulable`
- `createdAt`
- `ownerEmail`
- `ownerName`
- `ownerDisplayName`
- `accessToken`
- `refreshToken`
- `tokenExpiresAt`
- `clientId`
- `clientSecret`
- `clientIdHash`
- `region`
- `startUrl`
- `profileArn`
- `lastRefreshAt`

Conservative onboarding rules stay unchanged:

- successful login creates a real account immediately
- new account defaults to `status = 'created'`
- new account defaults to `isActive = true`
- new account defaults to `schedulable = false`
- later proven-good refresh or runtime success may transition the account into `active`

This keeps current CRS truthfulness intact: authentication succeeded, but runtime readiness is still verified by normal CRS refresh and scheduler logic.

## Security Rules

- session callback must validate the stored `state` for every `auth_code` completion
- session-local secrets remain in Redis only as long as needed
- once a session reaches `completed`, unnecessary transient fields such as `codeVerifier`, `deviceCode`, and raw polling artifacts are cleared from the session record
- account secrets stay only in Kiro account storage, not in public session payloads
- callback HTML pages do not echo raw tokens, codes, or refresh metadata

## Error Model

### Session terminal states

- `completed`
  - successful token acquisition and account materialization
- `failed`
  - callback validation failure
  - code exchange failure
  - unrecoverable device token polling failure
  - upstream callback `error`
- `expired`
  - session past deadline
  - missing Redis record for requested session

### Account status interaction

Session failures do not invent new account statuses.

If a failure happens before account creation, the failure stays session-local.

If a failure happens while rebinding or updating an existing account, CRS records an audit event and preserves the account status rules already implemented in `kiroAccountService`.

## Audit and Observability

This phase uses existing Kiro audit channels rather than inventing a separate public audit surface.

Account audit events are recorded when an account ID exists, including at least:

- `login_session_completed`
- `login_session_failed`
- `login_session_expired`
- `login_credentials_backfilled`

Session-local lifecycle activity before account creation, including session start, is logged through the normal server logger with the session ID, method, mode, and terminal reason.

The existing admin APIs remain available:

- `GET /admin/kiro-accounts/:id/audit-events`
- `GET /admin/kiro-accounts/:id/quota`

## Testing Strategy

### Unit tests

Add focused tests for:

- Builder ID `auth_code` session creation builds a real OIDC authorization URL and stores PKCE plus state
- IDC `auth_code` session creation uses the correct region-specific issuer and endpoint
- callback state mismatch marks session `failed`
- callback upstream error marks session `failed`
- device-code polling handles `authorization_pending`
- device-code polling handles `slow_down` by increasing interval
- device-code success materializes an account and clears transient session secrets
- expired pending sessions become `expired`
- missing `clientId` or `clientSecret` with `clientIdHash` triggers device-registration fallback load
- invalid `clientIdHash` is rejected safely

### Integration tests

Add route-level tests for:

- `POST /admin/kiro-accounts/login-sessions` for all four real mode combinations
- `GET /admin/kiro-accounts/login-sessions/:sessionId` returning `pending`, `completed`, `failed`, and `expired`
- `GET /admin/kiro-accounts/oauth/callback` returning HTML success and HTML failure pages while correctly updating session state
- worker startup and shutdown integration in `src/app.js`
- restart-safe recovery of pending device-code sessions from Redis index

### Regression coverage

Re-run the existing Kiro test groups after implementation:

- login-session tests
- account service tests
- refresh service tests
- route registration tests
- scheduler tests
- request-detail and usage integration tests touched by Kiro account identity

## Implementation Boundaries

This subproject touches these focused areas:

- `src/services/account/kiroAuthSessionService.js`
- `src/services/account/kiroAccountService.js`
- `src/services/account/kiroRefreshService.js`
- new `src/services/account/kiroLoginSessionWorker.js`
- `src/routes/admin/kiroAccounts.js`
- `src/models/redis.js`
- `src/app.js`
- Kiro admin SPA files only where needed to preserve or improve the existing Kiro login UX without changing the outer contract

No unrelated CRS platform routes or config systems should be refactored in this phase.

## Why This Design Is Correct For CRS

This design matches the user constraints and the codebase realities at the same time:

- it keeps CRS native rather than delegating to another service
- it copies the Kiro auth semantics that CLIProxyAPIPlus already proved out
- it preserves the current CRS admin SPA contract instead of forcing a new frontend model
- it adds the requested guardian path so device sessions keep progressing and expiring correctly
- it keeps refresh, state mapping, and audit behavior aligned with the rest of CRS instead of introducing a Kiro-only exception model
