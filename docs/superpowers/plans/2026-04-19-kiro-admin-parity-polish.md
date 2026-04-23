# Kiro Admin Parity Polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish the remaining Kiro admin/API/UI parity work so CRS account lists, quota views, audit views, and request-detail panels reflect the reference semantics and the live runtime evidence.

**Architecture:** Keep backend truth in `kiroAccountService`, `usageStats`, and request-detail payloads, and keep the SPA thin: `accountStatus.js` translates backend state into display buckets, while `RequestDetailModal.vue` and the account views simply render explicit fields and explicit “not available from upstream” gaps. Any UI change must be backed by either live evidence from the smoke plan or a dedicated backend regression test.

**Tech Stack:** Node.js, Express admin routes, Redis-backed account usage data, Vue 3, Pinia, Vite, Jest, ESLint

---

## File Structure Map

### Files to modify
- `src/services/account/kiroAccountService.js` - backend account state/status truth if live evidence finds mismatches.
- `src/routes/admin/usageStats.js` - Kiro usage-record/account-usage responses if live evidence shows missing aggregation.
- `src/services/requestDetailService.js` - persist/shape Kiro provider-audit fields consistently.
- `web/admin-spa/src/utils/accountStatus.js` - render statusDetail-derived labels and fallback states.
- `web/admin-spa/src/views/AccountsView.vue` - account status wording, badges, and schedulable reason text.
- `web/admin-spa/src/components/common/AccountSelector.vue` - status badges and group display parity.
- `web/admin-spa/src/components/admin/RequestDetailModal.vue` - Kiro provider-audit, metering, and “not available” display.
- `web/admin-spa/src/stores/accounts.js` - quota/audit fetch coordination if live evidence requires it.
- `tests/kiroAccountService.test.js` - backend state regressions.
- `tests/kiroUsageStatsIntegration.test.js` - Kiro usage aggregation regressions.
- `tests/requestDetailService.test.js` - provider-audit shaping regressions.

## Task 1: Turn the remaining admin parity expectations into failing backend tests

**Files:**
- Modify: `tests/kiroAccountService.test.js`
- Modify: `tests/kiroUsageStatsIntegration.test.js`
- Modify: `tests/requestDetailService.test.js`

- [x] **Step 1: Confirm the existing account-service regressions already keep Kiro status labels distinct**

```js
test.each([
  ['disabled', { isActive: 'false', schedulable: 'false', status: 'active' }, '已停用'],
  ['unauthorized', { isActive: 'true', schedulable: 'false', status: 'unauthorized' }, '待重新登录'],
  ['quota_exhausted', { isActive: 'true', schedulable: 'true', status: 'active', kiroQuota: { quota: { exhausted: true } } }, '配额耗尽'],
  ['temp_unavailable', { isActive: 'true', schedulable: 'false', status: 'active', tempUnavailable: true }, '临时暂停']
])('keeps kiro statusDetail %s distinct', (_state, raw, expectedLabel) => {
  const account = kiroAccountService.toPublicAccount({ id: 'kiro-1', name: 'Kiro', ...raw })
  expect(account.statusDetail.label).toBe(expectedLabel)
})
```

- [x] **Step 2: Confirm the existing usage-stats integration regressions already cover the Kiro aggregation paths**

```js
test('includes kiro usage records in account usage stats aggregation', async () => {
  redis.keys.mockResolvedValue([
    'usage:key_1:account:kiro:kiro-1:model:daily:claude-sonnet-4.5:2026-04-19'
  ])
  redis.hgetall.mockResolvedValue({ input_tokens: '11', output_tokens: '7', requests: '1' })

  const response = await request(app).get('/admin/accounts/kiro-1/usage-stats').set('Authorization', 'Bearer admin-token')

  expect(response.status).toBe(200)
  expect(JSON.stringify(response.body)).toContain('kiro-1')
  expect(JSON.stringify(response.body)).toContain('claude-sonnet-4.5')
})
```

- [x] **Step 3: Confirm backend request-detail shaping already preserves explicit Kiro provider-audit nulls**

```js
test('keeps null kiro hit-rate style metrics explicit instead of dropping the keys', async () => {
  const detail = requestDetailService.normalizeRequestDetail({
    providerAudit: {
      requestedModel: 'kiro-claude-sonnet-4-5',
      effectiveModel: 'claude-sonnet-4.5',
      metering: null,
      contextUsagePercentage: null
    }
  })

  expect(detail.providerAudit).toEqual(
    expect.objectContaining({
      requestedModel: 'kiro-claude-sonnet-4-5',
      effectiveModel: 'claude-sonnet-4.5',
      metering: null,
      contextUsagePercentage: null
    })
  )
})
```

- [x] **Step 4: Run the backend admin parity tests and confirm no further backend/admin payload fix is required**

Run: `npm test -- --runInBand tests/kiroAccountService.test.js tests/kiroUsageStatsIntegration.test.js tests/requestDetailService.test.js`

Expected: PASS when backend/admin parity is already covered by the current regressions.

## Task 2: Implement the smallest backend/admin payload fixes the tests demand

**Files:**
- Modify: `src/services/account/kiroAccountService.js`
- Modify: `src/routes/admin/usageStats.js`
- Modify: `src/services/requestDetailService.js`

- [x] **Step 1: Keep `statusDetail` attached after every Kiro account hydration path**

```js
return attachStatusDetail({
  ...account,
  kiroQuota: snapshot,
  usage,
  tempUnavailable
})
```

- [x] **Step 2: Ensure Kiro composite usage keys are parsed alongside the existing cross-platform patterns**

```js
const accountScopedMatch =
  key.match(/usage:([^:]+):account:([^:]+):([^:]+):model:daily:(.+):(\d{4}-\d{2}-\d{2})$/) ||
  key.match(/usage:([^:]+):account:([^:]+):([^:]+):model:hourly:(.+):(\d{4}-\d{2}-\d{2}:\d{2})$/)
```

- [x] **Step 3: Preserve explicit `null` Kiro provider-audit fields instead of pruning them from normalized request details**

```js
if (Object.prototype.hasOwnProperty.call(providerAudit, 'metering')) {
  normalized.providerAudit.metering = providerAudit.metering ?? null
}
if (Object.prototype.hasOwnProperty.call(providerAudit, 'contextUsagePercentage')) {
  normalized.providerAudit.contextUsagePercentage = providerAudit.contextUsagePercentage ?? null
}
```

- [x] **Step 4: Re-run the backend admin parity suite**

Run: `npm test -- --runInBand tests/kiroAccountService.test.js tests/kiroUsageStatsIntegration.test.js tests/requestDetailService.test.js`

Expected: PASS

## Task 3: Render the remaining Kiro parity details in the admin SPA

**Files:**
- Modify: `web/admin-spa/src/utils/accountStatus.js`
- Modify: `web/admin-spa/src/views/AccountsView.vue`
- Modify: `web/admin-spa/src/components/common/AccountSelector.vue`
- Modify: `web/admin-spa/src/components/admin/RequestDetailModal.vue`
- Modify: `web/admin-spa/src/stores/accounts.js`

- [x] **Step 1: Keep the existing Kiro account-status helper/statusDetail path because live evidence matched the current semantics**

```js
if (detail?.state === 'quota_exhausted') return '配额耗尽'
if (detail?.state === 'unauthorized') return '待重新登录'
if (detail?.state === 'temp_unavailable') return '临时暂停'
if (detail?.state === 'disabled') return '已停用'
```

- [x] **Step 2: Make the request-detail modal show explicit “Not exposed by upstream” text for Kiro-only unavailable metrics**

```vue
<span v-if="item.key === 'metering' && item.rawValue === null">Not exposed by upstream</span>
<span v-else-if="item.key === 'contextUsagePercentage' && item.rawValue === null">Not exposed by upstream</span>
<span v-else>{{ item.displayValue }}</span>
```

- [x] **Step 3: Keep quota/audit fetches gated on Kiro account IDs and reuse the existing HTTP helpers**

```js
if (account.platform === 'kiro' && account.id) {
  await Promise.all([
    httpApis.getKiroAccountQuotaApi(account.id),
    httpApis.getKiroAccountAuditEventsApi(account.id, { pageSize: 20 })
  ])
}
```

- [x] **Step 4: Verify the SPA still builds cleanly**

Run: `cd web/admin-spa && npx eslint src/utils/accountStatus.js src/views/AccountsView.vue src/components/common/AccountSelector.vue src/components/admin/RequestDetailModal.vue src/stores/accounts.js && npm run build`

Expected: eslint passes and the Vite build completes with no new errors.

## Task 4: Cross-check the admin UI against live evidence and commit the polish

**Files:**
- Modify: `docs/superpowers/reports/2026-04-19-kiro-live-smoke.md`

- [x] **Step 1: Compare the final SPA/backend output with the live smoke artifacts before claiming parity**

Run: `jq '.data // .records // .' artifacts/kiro-live/*/request_details.json artifacts/kiro-live/*/quota.json | sed -n '1,160p'`

Expected: the rendered fields match the backend truth and any unavailable metric is explicitly labeled unavailable.

- [x] **Step 2: Run the combined backend + frontend verification once more**

Run: `npm test -- --runInBand tests/kiroAccountService.test.js tests/kiroUsageStatsIntegration.test.js tests/requestDetailService.test.js && cd web/admin-spa && npm run build`

Expected: PASS

- [x] **Step 3: Carry the admin parity polish forward without committing yet**

```bash
# Verified locally and kept uncommitted so the existing dirty worktree remains intact for follow-up Kiro work.
```
