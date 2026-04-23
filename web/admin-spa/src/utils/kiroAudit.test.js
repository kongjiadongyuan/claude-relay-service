import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_UPSTREAM_UNAVAILABLE_TEXT,
  getKiroAuditEventFields,
  getKiroProviderAuditFields
} from './kiroAudit.js'

const findField = (fields, key) => fields.find((field) => field.key === key)

test('surfaces blocked-state and continuation gaps in request detail provider audit fields', () => {
  const fields = getKiroProviderAuditFields(
    {
      requestedModel: 'kiro-claude-sonnet-4-5',
      effectiveModel: 'claude-sonnet-4.5',
      blockedState: 'temp_unavailable',
      tempUnavailableReason: 'account_suspended',
      tempUnavailableStatusCode: 403,
      tempUnavailableRecoveryAt: '2026-04-22T12:43:27.735Z',
      humanDelayMs: 0,
      admissionWaitMs: 0,
      failureStatusCode: 403,
      failureMessage: 'blocked by cooldown',
      contextUsagePercentage: null,
      requestConversationState: null,
      responseConversationState: null
    },
    { isKiroRequest: true }
  )

  assert.equal(findField(fields, 'blockedState')?.value, 'temp_unavailable')
  assert.equal(findField(fields, 'tempUnavailableReason')?.value, 'account_suspended')
  assert.equal(findField(fields, 'failureStatusCode')?.value, '403')
  assert.equal(findField(fields, 'failureMessage')?.value, 'blocked by cooldown')
  assert.equal(findField(fields, 'humanDelayMs')?.value, '0')
  assert.equal(findField(fields, 'admissionWaitMs')?.value, '0')
  assert.equal(
    findField(fields, 'contextUsagePercentage')?.value,
    DEFAULT_UPSTREAM_UNAVAILABLE_TEXT
  )
  assert.equal(
    findField(fields, 'requestConversationState')?.value,
    DEFAULT_UPSTREAM_UNAVAILABLE_TEXT
  )
  assert.equal(
    findField(fields, 'responseConversationState')?.value,
    DEFAULT_UPSTREAM_UNAVAILABLE_TEXT
  )
})

test('surfaces rich Kiro audit timeline fields for suspended cooldown events', () => {
  const fields = getKiroAuditEventFields({
    requestId: 'req_123',
    changedFields: ['schedulable', 'status'],
    blockedState: 'temp_unavailable',
    accountSelectionBlocked: true,
    tempUnavailableReason: 'account_suspended',
    tempUnavailableRecoveryAt: '2026-04-22T12:43:27.735Z',
    suspendedCooldownSeconds: 300,
    humanDelayMs: 0,
    admissionWaitMs: 0,
    requestConversationState: null,
    responseConversationState: null
  })

  assert.equal(findField(fields, 'requestId')?.value, 'req_123')
  assert.equal(findField(fields, 'changedFields')?.value, 'schedulable, status')
  assert.equal(findField(fields, 'blockedState')?.value, 'temp_unavailable')
  assert.equal(findField(fields, 'accountSelectionBlocked')?.value, 'true')
  assert.equal(findField(fields, 'tempUnavailableReason')?.value, 'account_suspended')
  assert.equal(findField(fields, 'suspendedCooldownSeconds')?.value, '300')
  assert.equal(findField(fields, 'humanDelayMs')?.value, '0')
  assert.equal(findField(fields, 'admissionWaitMs')?.value, '0')
  assert.equal(
    findField(fields, 'requestConversationState')?.value,
    DEFAULT_UPSTREAM_UNAVAILABLE_TEXT
  )
  assert.equal(
    findField(fields, 'responseConversationState')?.value,
    DEFAULT_UPSTREAM_UNAVAILABLE_TEXT
  )
})
