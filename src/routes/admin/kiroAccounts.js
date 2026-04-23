const express = require('express')
const kiroAccountService = require('../../services/account/kiroAccountService')
const kiroAuthSessionService = require('../../services/account/kiroAuthSessionService')
const apiKeyService = require('../../services/apiKeyService')
const accountBalanceService = require('../../services/account/accountBalanceService')
const kiroRelayService = require('../../services/relay/kiroRelayService')
const redis = require('../../models/redis')
const logger = require('../../utils/logger')

const router = express.Router()

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== ''
}

function getHeaderValue(req, name) {
  const raw = req?.headers?.[name]
  if (Array.isArray(raw)) {
    return raw[0] || ''
  }
  return typeof raw === 'string' ? raw.split(',')[0].trim() : ''
}

function resolveRequestPublicBaseUrl(req) {
  const protocol = getHeaderValue(req, 'x-forwarded-proto') || req?.protocol || 'http'
  const host =
    getHeaderValue(req, 'x-forwarded-host') ||
    (typeof req?.get === 'function' ? req.get('host') : '') ||
    getHeaderValue(req, 'host')

  if (!host) {
    return ''
  }

  return `${protocol}://${host}`
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderKiroCallbackHtml({ status, error, accountId } = {}) {
  if (status === 'completed') {
    const accountLine = accountId ? `<p>Account: <code>${escapeHtml(accountId)}</code></p>` : ''
    return `<!DOCTYPE html><html><body><h1>Kiro login completed</h1>${accountLine}<p>You can close this window and return to the admin console.</p></body></html>`
  }

  if (status === 'expired') {
    return '<!DOCTYPE html><html><body><h1>Kiro login session expired</h1><p>Please restart the login flow from the admin console.</p></body></html>'
  }

  return `<!DOCTYPE html><html><body><h1>Kiro login failed</h1><p>${escapeHtml(error || 'Unknown error')}</p></body></html>`
}

router.get('/', async (_req, res) => {
  try {
    const accounts = await kiroAccountService.getAllAccounts()
    return res.json({ success: true, data: accounts })
  } catch (error) {
    logger.error('❌ Failed to get Kiro accounts:', error)
    return res.status(500).json({ success: false, error: error.message })
  }
})

router.post('/login-sessions', async (req, res) => {
  try {
    const payload = req.body || {}

    if (!isNonEmptyString(payload.method) || !isNonEmptyString(payload.mode)) {
      return res.status(400).json({ success: false, error: 'method and mode are required' })
    }

    const session = await kiroAuthSessionService.startLoginSession({
      ...payload,
      publicBaseUrl: resolveRequestPublicBaseUrl(req)
    })
    return res.json({ success: true, data: session })
  } catch (error) {
    logger.error('❌ Failed to start Kiro login session:', error)
    const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 500
    return res.status(statusCode).json({ success: false, error: error.message })
  }
})

router.get('/login-sessions/:sessionId', async (req, res) => {
  try {
    const status = await kiroAuthSessionService.getLoginSessionStatus(req.params.sessionId)
    return res.json({ success: true, data: status })
  } catch (error) {
    logger.error('❌ Failed to get Kiro login session status:', error)
    return res.status(500).json({ success: false, error: error.message })
  }
})

async function handleKiroOAuthCallback(req, res) {
  try {
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId.trim() : ''
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : ''
    if (!sessionId && !state) {
      return res
        .status(400)
        .type('html')
        .send(renderKiroCallbackHtml({ status: 'failed', error: 'sessionId or state is required' }))
    }

    const result = await kiroAuthSessionService.completeLoginSession({
      sessionId,
      query: req.query
    })

    const statusCode = result.status === 'completed' ? 200 : result.status === 'expired' ? 410 : 400

    return res.status(statusCode).type('html').send(renderKiroCallbackHtml(result))
  } catch (error) {
    logger.error('❌ Failed to complete Kiro login callback:', error)
    const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 500
    return res
      .status(statusCode)
      .type('html')
      .send(renderKiroCallbackHtml({ status: 'failed', error: error.message }))
  }
}

router.get('/oauth/callback', handleKiroOAuthCallback)

async function loadKiroAccount(accountId) {
  const account = await redis.getKiroAccount(accountId)
  if (!account || Object.keys(account).length === 0) {
    return null
  }

  return account
}

router.get('/:accountId/test/models', async (req, res) => {
  try {
    const { accountId } = req.params
    const account = await loadKiroAccount(accountId)

    if (!account) {
      return res.status(404).json({ success: false, error: 'Kiro account not found' })
    }

    return kiroRelayService.handleModels(req, res, { accountId })
  } catch (error) {
    logger.error('❌ Failed to run Kiro model validation:', error)
    return res.status(500).json({ success: false, error: error.message })
  }
})

router.post('/:accountId/test/count_tokens', async (req, res) => {
  try {
    const { accountId } = req.params
    const account = await loadKiroAccount(accountId)

    if (!account) {
      return res.status(404).json({ success: false, error: 'Kiro account not found' })
    }

    return kiroRelayService.handleCountTokens(req, res, { accountId })
  } catch (error) {
    logger.error('❌ Failed to run Kiro count_tokens validation:', error)
    return res.status(500).json({ success: false, error: error.message })
  }
})

router.post('/:accountId/test/messages', async (req, res) => {
  try {
    const { accountId } = req.params
    const account = await loadKiroAccount(accountId)

    if (!account) {
      return res.status(404).json({ success: false, error: 'Kiro account not found' })
    }

    return kiroRelayService.handleMessages(req, res, { accountId })
  } catch (error) {
    logger.error('❌ Failed to run Kiro message validation:', error)
    return res.status(500).json({ success: false, error: error.message })
  }
})

router.put('/:accountId/toggle', async (req, res) => {
  try {
    const { accountId } = req.params
    const account = await redis.getKiroAccount(accountId)

    if (!account || Object.keys(account).length === 0) {
      return res.status(404).json({ success: false, error: 'Kiro account not found' })
    }

    const nextIsActive = String(account.isActive) === 'true' ? 'false' : 'true'
    const nextSchedulable = nextIsActive

    await redis.setKiroAccount(accountId, {
      ...account,
      id: accountId,
      isActive: nextIsActive,
      schedulable: nextSchedulable
    })

    return res.json({
      success: true,
      isActive: nextIsActive === 'true',
      schedulable: nextSchedulable === 'true'
    })
  } catch (error) {
    logger.error('❌ Failed to toggle Kiro account status:', error)
    return res.status(500).json({ success: false, error: error.message })
  }
})

router.delete('/:accountId', async (req, res) => {
  try {
    const { accountId } = req.params
    const account = await redis.getKiroAccount(accountId)

    if (!account || Object.keys(account).length === 0) {
      return res.status(404).json({ success: false, error: 'Kiro account not found' })
    }

    const unboundCount = await apiKeyService.unbindAccountFromAllKeys(accountId, 'kiro')
    await redis.deleteKiroAccount(accountId)

    return res.json({
      success: true,
      message: 'Kiro account deleted successfully',
      unboundKeys: unboundCount
    })
  } catch (error) {
    logger.error('❌ Failed to delete Kiro account:', error)
    return res.status(500).json({ success: false, error: error.message })
  }
})

router.post('/import', async (req, res) => {
  try {
    const payload = req.body || {}

    if (!isNonEmptyString(payload.method)) {
      return res.status(400).json({ success: false, error: 'method is required' })
    }

    const isManualImport = payload.method === 'manual' || payload.mode === 'manual_import'
    if (isManualImport && !isNonEmptyString(payload.refreshToken)) {
      return res.status(400).json({ success: false, error: 'refreshToken is required' })
    }

    const result = await kiroAuthSessionService.importCredentials(payload)
    return res.json({ success: true, data: result })
  } catch (error) {
    logger.error('❌ Failed to import Kiro credentials:', error)
    if (error?.statusCode === 400) {
      return res.status(400).json({ success: false, error: error.message })
    }

    return res.status(500).json({ success: false, error: error.message })
  }
})

router.get('/:accountId/quota', async (req, res) => {
  try {
    const { accountId } = req.params
    const account = await redis.getKiroAccount(accountId)

    if (!account || Object.keys(account).length === 0) {
      return res.status(404).json({ success: false, error: 'Kiro account not found' })
    }

    let balanceData = await redis.getAccountBalance('kiro', accountId)
    if (!balanceData?.quota) {
      const refreshed = await accountBalanceService
        .refreshAccountBalance(accountId, 'kiro')
        .catch(() => null)
      balanceData = await redis.getAccountBalance('kiro', accountId)

      if (!balanceData && refreshed?.success) {
        balanceData = {
          balance: refreshed.data?.balance?.amount ?? null,
          currency: refreshed.data?.balance?.currency || 'USD',
          lastRefreshAt: refreshed.data?.lastRefreshAt || null,
          queryMethod: refreshed.data?.source || null,
          status: refreshed.data?.status || null,
          errorMessage: refreshed.data?.error || '',
          rawData: null,
          quota: refreshed.data?.quota || null,
          ttlSeconds: null
        }
      }
    }

    const rawQuota = balanceData?.quota || null
    const totalLimit = rawQuota?.totalLimit ?? rawQuota?.total ?? rawQuota?.limit ?? null
    const currentUsage = rawQuota?.currentUsage ?? rawQuota?.used ?? rawQuota?.usage ?? null
    const remainingQuota =
      rawQuota?.remainingQuota ??
      rawQuota?.remaining ??
      (Number.isFinite(totalLimit) && Number.isFinite(currentUsage)
        ? totalLimit - currentUsage
        : null)

    return res.json({
      success: true,
      data: {
        accountId,
        platform: 'kiro',
        status: balanceData?.status || null,
        queryMethod: balanceData?.queryMethod || null,
        lastRefreshAt: balanceData?.lastRefreshAt || null,
        ttlSeconds: balanceData?.ttlSeconds ?? null,
        balance:
          balanceData && balanceData.balance !== null && balanceData.balance !== undefined
            ? {
                amount: balanceData.balance,
                currency: balanceData.currency || 'USD'
              }
            : null,
        quota: rawQuota
          ? {
              ...rawQuota,
              totalLimit,
              currentUsage,
              remainingQuota,
              exhausted: rawQuota.exhausted ?? rawQuota.isExhausted ?? false,
              nextReset: rawQuota.nextReset ?? rawQuota.resetAt ?? rawQuota.reset_time ?? null,
              resourceType: rawQuota.resourceType ?? rawQuota.resource ?? rawQuota.type ?? null
            }
          : null
      }
    })
  } catch (error) {
    logger.error('❌ Failed to get Kiro quota snapshot:', error)
    return res.status(500).json({ success: false, error: error.message })
  }
})

router.get('/:accountId/audit-events', async (req, res) => {
  try {
    const { accountId } = req.params
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200)
    const account = await redis.getKiroAccount(accountId)

    if (!account || Object.keys(account).length === 0) {
      return res.status(404).json({ success: false, error: 'Kiro account not found' })
    }

    const events = await redis.getKiroAuditEvents(accountId, limit)
    return res.json({ success: true, data: events })
  } catch (error) {
    logger.error('❌ Failed to get Kiro audit events:', error)
    return res.status(500).json({ success: false, error: error.message })
  }
})

router.handleOAuthCallback = handleKiroOAuthCallback

module.exports = router
