import assert from 'node:assert/strict'
import test from 'node:test'

import { getKiroQuotaDisplayData, getKiroQuotaRoutingNotice } from './kiroQuota.js'

test('prefers aggregate remaining quota for display when Kiro exposes multiple quota buckets', () => {
  const displayQuota = getKiroQuotaDisplayData({
    totalLimit: 100,
    currentUsage: 100,
    remainingQuota: 0,
    aggregateTotalLimit: 120,
    aggregateCurrentUsage: 112,
    aggregateRemainingQuota: 8,
    exhausted: false,
    resourceType: 'AGENTIC_REQUEST'
  })

  assert.equal(displayQuota.remainingQuota, 8)
  assert.equal(displayQuota.totalLimit, 120)
  assert.equal(displayQuota.currentUsage, 112)
  assert.equal(displayQuota.exhausted, false)
  assert.equal(displayQuota.usesAggregateQuota, true)
})

test('derives exhausted display state from aggregate quota instead of the primary bucket', () => {
  const displayQuota = getKiroQuotaDisplayData({
    totalLimit: 100,
    currentUsage: 90,
    remainingQuota: 10,
    aggregateTotalLimit: 120,
    aggregateCurrentUsage: 120,
    aggregateRemainingQuota: 0,
    exhausted: false
  })

  assert.equal(displayQuota.totalLimit, 120)
  assert.equal(displayQuota.currentUsage, 120)
  assert.equal(displayQuota.remainingQuota, 0)
  assert.equal(displayQuota.exhausted, true)
})

test('falls back to the primary quota bucket when aggregate counters are not usable', () => {
  const displayQuota = getKiroQuotaDisplayData({
    totalLimit: 100,
    currentUsage: 40,
    remainingQuota: 60,
    aggregateRemainingQuota: null,
    exhausted: false
  })

  assert.equal(displayQuota.totalLimit, 100)
  assert.equal(displayQuota.currentUsage, 40)
  assert.equal(displayQuota.remainingQuota, 60)
  assert.equal(displayQuota.exhausted, false)
  assert.equal(displayQuota.usesAggregateQuota, false)
})

test('explains that exhausted Kiro quota is still a snapshot-driven signal', () => {
  const notice = getKiroQuotaRoutingNotice({
    totalLimit: 100,
    currentUsage: 100,
    remainingQuota: 0,
    exhausted: true
  })

  assert.match(notice, /快照显示额度已用尽/)
  assert.match(notice, /仍会继续调度/)
})

test('explains that non-exhausted Kiro quota snapshots are observational only', () => {
  const notice = getKiroQuotaRoutingNotice({
    totalLimit: 100,
    currentUsage: 40,
    remainingQuota: 60,
    exhausted: false
  })

  assert.match(notice, /仅用于观测/)
  assert.match(notice, /运行时拒绝\/限流为准/)
})
