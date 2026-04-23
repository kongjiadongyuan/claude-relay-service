# Kiro Login Persistence and Account Materialization in CRS

Date: 2026-04-17
Status: Drafted for review before implementation planning

## Context

CRS already has a broad native Kiro design in `docs/superpowers/specs/2026-04-16-kiro-design.md`, and much of the routing, relay, admin UI, usage, and request-detail work is already in progress. The gap that is now blocking realistic admin smoke testing is narrower and specific: the Kiro admin login-session and manual-import flows still return placeholder success payloads, but they do not persist login sessions or create Kiro accounts in Redis.

That gap causes the exact user-visible failure now seen in the local admin SPA: the Kiro login UI opens successfully, but account lists remain empty after an apparent import. The fix must preserve CRS conventions rather than bolting on a one-off shortcut.

This design defines the persistence model, state transitions, route contract, and implementation boundaries needed to make Kiro onboarding behave like a real CRS-managed platform while staying conservative about unsupported upstream behavior.

## Goals

- Persist Kiro login sessions in Redis so the admin UI can poll real session state.
- Materialize Kiro accounts in Redis after manual import and after completed browser/device auth flows.
- Keep CRS account semantics intact:
  - public `expiresAt` remains subscription/business expiry
  - access token lifetime remains `tokenExpiresAt`
  - `tempUnavailable` remains overlay-derived, never mirrored into the stored record
- Preserve the current admin SPA contract wherever possible so frontend rework stays minimal.
- Make the local admin smoke path real enough that:
  - creating a Kiro login session persists data
  - importing credentials creates an account record visible in `/admin/kiro-accounts`
  - a completed login callback can transition a session to `completed` and return `accountId`
- Leave clear seams for later real Builder ID and IDC token exchange work, without faking unsupported runtime guarantees.

## Non-Goals

- This design does not attempt to fully implement the real upstream Kiro Builder ID or IDC token exchange yet.
- This design does not make imported credentials immediately schedulable unless usable token state is proven.
- This design does not change `config/config.js`.
- This design does not alter CRS frontend visual language or expose unsupported Kiro actions in the UI.
- This design does not add an OpenAI-compatible API surface.

## Chosen Approach

The chosen approach is to keep responsibilities split across existing CRS service boundaries:

- `kiroAuthSessionService` owns login-session persistence, session status lookup, manual-import validation, and callback completion orchestration.
- `kiroAccountService` owns Kiro account shape normalization, persistence, public-field mapping, and audit events.
- `src/routes/admin/kiroAccounts.js` remains a thin orchestration layer that validates request shape and delegates to services.
- `src/models/redis.js` gets dedicated Kiro login-session helpers under a Kiro-specific namespace instead of overloading the generic `oauth:*` helpers.

This avoids two bad outcomes:

- route-level ad hoc Redis writes that would splinter the Kiro state model
- premature generalization into a new cross-platform auth framework that CRS does not currently use elsewhere

## Data Model

### Kiro Account Storage

Kiro accounts remain stored at:

- `kiro:account:<accountId>`
- index set `kiro:account:index`

Each stored record must be compatible with `kiroAccountService.toPublicAccount()` and current scheduler assumptions.

The minimum stored fields for an imported or auth-created account are:

- `id`
- `name`
- `platform = 'kiro'`
- `accountType = 'shared'` unless a future route provides another explicit type
- `authenticationMethod = 'manual' | 'builder_id' | 'idc'`
- `status`
- `isActive = 'true'`
- `schedulable = 'true' | 'false'`
- `createdAt`
- `errorMessage`
- `tokenExpiresAt` when known
- `accessToken` when known
- `refreshToken` when known
- `region` when known
- `startUrl` when known
- `clientId` when known
- `clientSecret` when known
- `lastRefreshAt` when known

The public mapping rules already implemented in `kiroAccountService` remain authoritative:

- `tokenExpiresAt` is the access-token expiry visible to runtime logic
- `subscriptionExpiresAt` is optional and remains the only source for public `expiresAt`
- public `expiresAt` must never be repurposed to mean access-token expiry

### Kiro Login Session Storage

Kiro login sessions are stored separately at:

- `kiro:login_session:<sessionId>`

No secondary index is required in this phase because all reads are direct by `sessionId`.

The stored session payload includes:

- `sessionId`
- `status = 'pending' | 'completed' | 'failed' | 'expired'`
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

Reserved future fields may also be stored without changing the public route contract:

- `state`
- `codeVerifier`
- `deviceCode`
- `clientId`
- `clientSecret`
- `authorizationCode`

### TTL Strategy

Login sessions use a default TTL of 15 minutes.

The Redis key expiry is paired with an explicit `expiresAt` field in the stored session payload. Route handlers must treat a session as `expired` when either:

- the key no longer exists, or
- the stored `expiresAt` is in the past

Completed sessions are not deleted immediately. They are allowed to expire naturally so the admin SPA can continue polling and receive the final `accountId`.

## State Model

### Kiro Account Lifecycle

Kiro account states follow CRS semantics already agreed for the wider Kiro feature:

- `created`
  - account record exists
  - onboarding is incomplete or credentials are not yet proven usable
  - `isActive = true`
  - `schedulable = false`
- `active`
  - valid runtime-ready state
  - token information is present and usable
  - `schedulable = true` unless another CRS overlay blocks scheduling
- `temp_error`, `blocked`, `unauthorized`, `error`
  - unchanged from the broader Kiro design and current backend contracts

Conservative onboarding rule:

- Manual import creates a real account immediately, but initial state is `created` with `schedulable = false`.
- A later proven-good refresh or completed auth exchange may transition it to `active`.

This preserves honesty: imported credentials are stored, but not implicitly trusted.

### Kiro Login Session Lifecycle

- `pending`
  - session exists and is waiting for browser/device completion
- `completed`
  - session completed successfully and created or updated an account
  - `accountId` is present
- `failed`
  - exchange or callback validation failed
  - `error` is present
- `expired`
  - TTL elapsed or `expiresAt` is past

## Service Boundaries

### `src/services/account/kiroAuthSessionService.js`

This service becomes the owner of Kiro onboarding session state.

Responsibilities:

- create and persist Kiro login sessions
- load Kiro login-session status
- validate manual-import payloads
- normalize session payloads for public route responses
- orchestrate callback completion
- call into `kiroAccountService` to create or update the underlying account record

It must not become the long-term home of account-field mapping logic.

### `src/services/account/kiroAccountService.js`

This service remains the owner of Kiro account records.

New or clarified responsibilities:

- create a persisted account from a validated manual-import payload
- create or update an account from a completed auth-session result
- normalize `authenticationMethod`
- ensure stored fields align with public field mapping and refresh logic
- record onboarding audit events using the existing Kiro audit channel

### `src/routes/admin/kiroAccounts.js`

This route layer stays thin.

Responsibilities:

- validate required request shape
- call the appropriate service methods
- translate service output into the existing admin JSON envelope
- expose a new callback endpoint for browser auth completion

It must not construct raw Kiro account Redis payloads itself.

### `src/models/redis.js`

This file gets dedicated Kiro login-session helpers:

- `setKiroLoginSession(sessionId, data, ttlSeconds = 900)`
- `getKiroLoginSession(sessionId)`
- `updateKiroLoginSession(sessionId, partial, ttlSeconds?)`
- `deleteKiroLoginSession(sessionId)`

Serialization behavior should follow the same pattern used by `setOAuthSession()` and `getOAuthSession()` for complex object fields.

## Admin API Contract

### `POST /admin/kiro-accounts/login-sessions`

Input:

- `method`
- `mode`
- `name`
- `startUrl`
- `region`

Output on success:

- `sessionId`
- `status = 'pending'`
- `method`
- `mode`
- `name`
- `startUrl`
- `region`
- `authUrl`
- `verificationUrl`
- `expiresAt`

The current frontend contract is preserved and only extended with `expiresAt`.

### `GET /admin/kiro-accounts/login-sessions/:sessionId`

Output depends on session state:

- `pending`
  - standard session fields needed by the UI
- `completed`
  - includes `accountId`
- `failed`
  - includes `error`
- `expired`
  - explicit `status = 'expired'`

The route should not convert expired state into a generic 404 because the UI needs a stable terminal response.

### `GET /admin/kiro-accounts/oauth/callback`

This route is introduced for future real browser-based auth completion.

Responsibilities in this phase:

- validate incoming callback parameters
- resolve the target login session
- execute an injected or service-level completion handler
- update session status to `completed` or `failed`
- create or update the backing Kiro account when completion succeeds

The admin SPA will continue using explicit polling through `GET /login-sessions/:sessionId`. The callback route does not need to perform a console redirect handshake.

### `POST /admin/kiro-accounts/import`

Input remains aligned with the current frontend payload:

- `method = 'manual'`
- `mode = 'manual_import'`
- `authenticationMethod = 'manual'`
- `name`
- `refreshToken`
- optional `accessToken`
- optional `region`
- optional `startUrl`
- optional `priority`

Success output must include at least:

- `accountId`
- `imported = true`
- `method`
- `status = 'created'`

The practical requirement is stronger than the response body: after this route returns success, `/admin/kiro-accounts` must return a non-empty list containing the new account.

### `GET /admin/kiro-accounts`

No new contract is introduced here. The route must simply start returning real account records created by the import or callback flows, using the existing `kiroAccountService.getAllAccounts()` pipeline.

## Error Handling

- Missing `method` or `mode` for login-session creation remains a `400`.
- Missing `method` for import remains a `400`.
- Missing `refreshToken` for manual import becomes a `400`, because the frontend now treats refresh token as required.
- Session lookup failures should map to explicit `expired` or `failed` status wherever possible instead of generic 500s.
- Callback validation failures should persist `status = 'failed'` with `error` so the UI can surface a terminal state.
- Imported accounts must not be marked `active` purely because the payload shape is complete.

## Audit Semantics

The implementation should emit Kiro audit events through the same storage already used by `kiroAccountService.recordAuditEvent()`.

Minimum useful events:

- `login_session_created`
- `login_session_completed`
- `login_session_failed`
- `credentials_imported`
- `account_created`

The audit stream is for operator visibility; it must not become a substitute for the canonical account or session records.

## Testing Strategy

### Unit Tests

`tests/kiroAuthSessionService.test.js`

Add failing tests first for:

- creating a login session persists the session and returns a real `expiresAt`
- loading a persisted pending session returns its stored shape
- manual import persists a Kiro account and returns `status = 'created'`
- callback completion updates session status to `completed` and returns `accountId`
- failed callback updates session status to `failed`
- expired session lookup returns `status = 'expired'`

`tests/kiroAccountsRoute.test.js`

Add failing tests first for:

- `/import` success is followed by a visible account in `/admin/kiro-accounts`
- `/login-sessions` create followed by `/login-sessions/:id` returns persisted state
- callback completion updates the session response to `completed`
- manual import rejects payloads that omit the required refresh token

### Integration and Smoke

After backend tests pass, the local smoke path must prove:

1. admin login succeeds at the local CRS instance
2. Kiro manual import succeeds
3. `/admin/kiro-accounts` returns the new account
4. the admin SPA account list shows the imported record after refresh

This smoke path does not require real upstream Kiro browser auth yet. It only requires true CRS persistence.

## Minimal Implementation Order

1. Add the failing tests for session persistence and import materialization.
2. Add Redis Kiro login-session helpers.
3. Implement `kiroAuthSessionService` persistence and manual-import orchestration.
4. Extend `kiroAccountService` with a focused account-materialization entrypoint.
5. Extend `src/routes/admin/kiroAccounts.js` with thin orchestration and callback wiring.
6. Re-run focused Kiro tests.
7. Re-run local admin smoke at `http://127.0.0.1:3011/admin-next/api-stats`.

## Open Follow-Up After This Design

Once this persistence work lands, the next slice can safely implement real Builder ID and IDC upstream exchange because the following contracts will already be stable:

- persisted session lifecycle
- callback completion path
- account materialization rules
- conservative state semantics visible to the UI

That later work should replace placeholder `authUrl` and exchange behavior without needing to redesign the admin contract again.
