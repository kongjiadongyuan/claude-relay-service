import assert from 'node:assert/strict'
import test from 'node:test'

import { getAccountOverviewBucket, getAccountStatusText } from './accountStatus.js'

test('keeps Kiro accounts active when aggregate quota remains even if the primary bucket is empty', () => {
  const account = {
    platform: 'kiro',
    status: 'active',
    isActive: true,
    schedulable: true,
    statusDetail: {
      state: 'active',
      label: '活跃',
      tone: 'success',
      bucket: 'normal'
    },
    kiroQuota: {
      quota: {
        totalLimit: 100,
        currentUsage: 100,
        remainingQuota: 0,
        aggregateTotalLimit: 120,
        aggregateCurrentUsage: 112,
        aggregateRemainingQuota: 8,
        exhausted: false
      }
    }
  }

  assert.equal(getAccountStatusText(account), '活跃')
  assert.equal(getAccountOverviewBucket(account), 'normal')
})

test('shows suspended Kiro cooldown overlays as pause cooldown instead of generic active state', () => {
  const account = {
    platform: 'kiro',
    status: 'active',
    isActive: true,
    schedulable: false,
    statusDetail: {
      state: 'temp_unavailable',
      label: '临时暂停',
      tone: 'warning',
      bucket: 'other'
    },
    tempUnavailableDetail: {
      reason: 'account_suspended',
      statusCode: 403,
      cooldownSeconds: 86400
    }
  }

  assert.equal(getAccountStatusText(account), '暂停冷却')
  assert.equal(getAccountOverviewBucket(account), 'other')
})

test('labels exhausted Kiro quota as a snapshot signal instead of a hard stop', () => {
  const account = {
    platform: 'kiro',
    status: 'active',
    isActive: true,
    schedulable: true,
    statusDetail: {
      state: 'quota_exhausted',
      label: '配额耗尽',
      tone: 'warning',
      bucket: 'other'
    },
    kiroQuota: {
      quota: {
        totalLimit: 100,
        currentUsage: 100,
        remainingQuota: 0,
        exhausted: true
      }
    }
  }

  assert.equal(getAccountStatusText(account), '快照显示耗尽')
  assert.equal(getAccountOverviewBucket(account), 'other')
})
