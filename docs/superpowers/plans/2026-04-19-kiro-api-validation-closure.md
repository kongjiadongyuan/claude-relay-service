# Kiro API Validation Closure Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Close the remaining Kiro validation gaps using APIs only: account-matrix targeting, real continuation evidence, and repeatable live/admin verification without any browser dependency.

**Architecture:** Keep public `/kiro/api` behavior unchanged for normal clients, and add a narrow admin-side validation surface for account-targeted Kiro test calls. Extend the Kiro relay/parser/request-detail path just enough to surface continuation metadata if upstream provides it, then drive the whole matrix through repeatable shell scripts and stored artifacts.

**Tech Stack:** Node.js, Express, Jest, Supertest, existing Kiro relay services, admin APIs, Bash, curl, jq

---

## File Structure Map

### Files to modify
- `src/routes/admin/kiroAccounts.js` - add API-only Kiro validation endpoints for per-account models/count-tokens/messages execution.
- `src/services/relay/kiroRelayService.js` - support explicit account override for admin-driven validation and persist request/response conversation audit metadata.
- `src/services/relay/kiroEventStreamParser.js` - retain continuation/conversation metadata from upstream frames when present.
- `src/services/requestDetailService.js` - keep any newly added Kiro continuation audit fields stable in persisted request details.
- `tests/kiroAccountsRoute.test.js` - route-level regressions for the new admin validation endpoints.
- `tests/kiroRelayService.test.js` - relay regressions for explicit account override and continuation audit propagation.
- `tests/kiroEventStreamParser.test.js` - parser regressions for continuation frame extraction.
- `tests/requestDetailService.test.js` - request-detail normalization regressions for continuation audit fields.
- `scripts/kiro-admin-evidence.sh` - extend evidence capture for validation-matrix runs.
- `docs/superpowers/reports/2026-04-19-kiro-live-smoke.md` - record the new API-only validation evidence and environment gaps.

### Files to create
- `scripts/kiro-validation-inventory.sh` - discover live Kiro accounts/auth methods/statuses through admin APIs only.
- `scripts/kiro-account-matrix.sh` - run models/count-tokens/messages validation against a specific Kiro account via admin APIs only.

## Task 1: Establish the API-only validation matrix and inventory

**Files:**
- Create: `scripts/kiro-validation-inventory.sh`
- Modify: `scripts/kiro-admin-evidence.sh`
- Modify: `docs/superpowers/reports/2026-04-19-kiro-live-smoke.md`

- [x] **Step 1: Add an inventory script that logs in via admin API and summarizes Kiro accounts by auth method**
- [x] **Step 2: Extend the evidence script to save the raw Kiro account list and a machine-readable auth-method summary**
- [x] **Step 3: Run the inventory script on port `3011` and capture which auth methods are actually available for live validation**
- [x] **Step 4: Append the discovered live validation matrix to the report so every later task has an explicit target list**

## Task 2: Add account-targeted Kiro admin validation endpoints

**Files:**
- Modify: `src/routes/admin/kiroAccounts.js`
- Modify: `src/services/relay/kiroRelayService.js`
- Modify: `tests/kiroAccountsRoute.test.js`
- Modify: `tests/kiroRelayService.test.js`

- [x] **Step 1: Write failing route tests for `GET /admin/kiro-accounts/:accountId/test/models`, `POST /admin/kiro-accounts/:accountId/test/count_tokens`, and `POST /admin/kiro-accounts/:accountId/test/messages`**
- [x] **Step 2: Refactor the relay service so the existing Kiro message path can run with an explicit account override instead of always calling the scheduler**
- [x] **Step 3: Implement the admin validation endpoints so they reuse the relay/count/model logic, accept stream and non-stream message requests, and return normal API-shaped results**
- [x] **Step 4: Re-run the focused route/relay suite until the new admin validation endpoints pass**

## Task 3: Surface real continuation metadata instead of guessing it

**Files:**
- Modify: `src/services/relay/kiroEventStreamParser.js`
- Modify: `src/services/relay/kiroRelayService.js`
- Modify: `src/services/requestDetailService.js`
- Modify: `tests/kiroEventStreamParser.test.js`
- Modify: `tests/kiroRelayService.test.js`
- Modify: `tests/requestDetailService.test.js`

- [x] **Step 1: Write failing parser and request-detail tests that preserve request conversation state and capture response continuation metadata when upstream frames expose it**
- [x] **Step 2: Teach the event-stream parser to retain conversation/continuation identifiers from otherwise-ignored frames without changing the public Anthropic response shape**
- [x] **Step 3: Add request/response conversation audit fields to the Kiro relay provider-audit payload and persist them through request-detail normalization**
- [x] **Step 4: Re-run the focused parser/relay/request-detail suite until continuation audit coverage passes**

## Task 4: Drive the live account matrix through admin APIs only

**Files:**
- Create: `scripts/kiro-account-matrix.sh`
- Modify: `scripts/kiro-admin-evidence.sh`
- Modify: `docs/superpowers/reports/2026-04-19-kiro-live-smoke.md`

- [x] **Step 1: Add a matrix runner that, for one explicit Kiro account, calls the new admin test endpoints for models, count-tokens, non-stream messages, and stream messages**
- [x] **Step 2: Teach the matrix runner to attempt a second-turn continuation replay only when the first-turn artifacts expose real continuation identifiers**
- [x] **Step 3: Run the matrix runner for every live Kiro account discovered by the inventory script and store one artifact directory per account**
- [x] **Step 4: Update the report with per-account outcomes and clearly separate product gaps from environment gaps (for example, a missing Builder ID account)**

## Task 5: Re-run regression and publish fresh evidence

**Files:**
- Modify: `docs/superpowers/reports/2026-04-19-kiro-live-smoke.md`

- [x] **Step 1: Run the focused Jest suite for the touched Kiro route/relay/parser/request-detail files**
- [x] **Step 2: Syntax-check all new/changed scripts and re-run the live inventory + matrix commands**
- [x] **Step 3: Confirm the final artifacts include non-zero usage where expected, request-detail audit continuation fields, and explicit unsupported/unavailable cases where not possible**
- [x] **Step 4: Record the final command set and evidence paths in the report without using the browser**
