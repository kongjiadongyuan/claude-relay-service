const express = require('express')
const kiroAccountService = require('../../services/account/kiroAccountService')
const kiroAuthSessionService = require('../../services/account/kiroAuthSessionService')
const redis = require('../../models/redis')
const logger = require('../../utils/logger')

const router = express.Router()

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== ''
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function pickForwardedHeader(value) {
  if (!isNonEmptyString(value)) {
    return ''
  }

  return value
    .split(',')
    .map((part) => part.trim())
    .find(Boolean)
}

function derivePublicBaseUrl(req) {
  const forwardedProto = pickForwardedHeader(req?.headers?.['x-forwarded-proto'])
  const forwardedHost = pickForwardedHeader(req?.headers?.['x-forwarded-host'])
  if (forwardedProto && forwardedHost) {
    return `${forwardedProto}://${forwardedHost}`
  }

  const host =
    pickForwardedHeader(req?.headers?.host) ||
    (typeof req?.get === 'function' ? req.get('host') : '') ||
    ''
  const protocol =
    forwardedProto ||
    (typeof req?.protocol === 'string' && req.protocol.trim() ? req.protocol.trim() : 'http')

  if (host) {
    return `${protocol}://${host}`
  }

  return ''
}

function buildCallbackHtml({ title, heading, message, detail = '', tone = 'info' }) {
  const escapedTitle = escapeHtml(title)
  const escapedHeading = escapeHtml(heading)
  const escapedMessage = escapeHtml(message)
  const escapedDetail = escapeHtml(detail)
  const accent =
    tone === 'success' ? '#0f766e' : tone === 'warning' ? '#b45309' : tone === 'danger' ? '#b91c1c' : '#1d4ed8'

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapedTitle}</title>
    <style>
      :root {
        color-scheme: light;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      }
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        background: linear-gradient(160deg, #f8fafc 0%, #e2e8f0 100%);
        color: #0f172a;
      }
      main {
        width: min(92vw, 36rem);
        padding: 2rem;
        border-radius: 1rem;
        background: rgba(255, 255, 255, 0.96);
        box-shadow: 0 20px 45px rgba(15, 23, 42, 0.12);
        border-top: 0.5rem solid ${accent};
      }
      h1 {
        margin: 0 0 0.75rem;
        font-size: 1.6rem;
      }
      p {
        margin: 0;
        line-height: 1.6;
      }
      .detail {
        margin-top: 1rem;
        padding: 0.85rem 1rem;
        border-radius: 0.75rem;
        background: #f8fafc;
        color: #334155;
        word-break: break-word;
      }
    </style>
  </head>
  <body>
    <main>
      <h1>${escapedHeading}</h1>
      <p>${escapedMessage}</p>
      ${escapedDetail ? `<p class="detail">${escapedDetail}</p>` : ''}
    </main>
  </body>
</html>`
}

function sendCallbackHtml(res, statusCode, page) {
  return res.status(statusCode).type('html').send(buildCallbackHtml(page))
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
      publicBaseUrl: derivePublicBaseUrl(req)
    })
    return res.json({ success: true, data: session })
  } catch (error) {
    logger.error('❌ Failed to start Kiro login session:', error)
    return res.status(500).json({ success: false, error: error.message })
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

router.get('/oauth/callback', async (req, res) => {
  try {
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId.trim() : ''
    if (!sessionId) {
      return sendCallbackHtml(res, 400, {
        title: 'Kiro login failed',
        heading: 'Kiro login failed',
        message: 'The callback request is missing a valid session identifier.',
        detail: 'sessionId is required',
        tone: 'danger'
      })
    }

    const result = await kiroAuthSessionService.completeLoginSession({
      sessionId,
      query: req.query
    })

    if (result?.status === 'completed') {
      return sendCallbackHtml(res, 200, {
        title: 'Kiro login completed',
        heading: 'Kiro login completed',
        message: 'Authorization finished successfully. You can close this window and return to the admin UI.',
        detail: result.accountId ? `Account ID: ${result.accountId}` : '',
        tone: 'success'
      })
    }

    if (result?.status === 'expired') {
      return sendCallbackHtml(res, 410, {
        title: 'Kiro login session expired',
        heading: 'Kiro login session expired',
        message: 'This login session is no longer available. Start a new login flow from the admin UI.',
        detail: result.error || '',
        tone: 'warning'
      })
    }

    return sendCallbackHtml(res, 400, {
      title: 'Kiro login failed',
      heading: 'Kiro login failed',
      message: 'Authorization could not be completed for this session.',
      detail: result?.error || 'Unknown login callback error',
      tone: 'danger'
    })
  } catch (error) {
    logger.error('❌ Failed to complete Kiro login callback:', error)
    const statusCode = error?.statusCode === 400 ? 400 : 500

    return sendCallbackHtml(res, statusCode, {
      title: 'Kiro login failed',
      heading: 'Kiro login failed',
      message:
        statusCode === 400
          ? 'The callback request was invalid and could not be completed.'
          : 'An unexpected error interrupted the Kiro login flow.',
      detail: error.message,
      tone: 'danger'
    })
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

    const balanceData = await redis.getAccountBalance('kiro', accountId)
    const rawQuota = balanceData?.quota || null
    const totalLimit = rawQuota?.totalLimit ?? rawQuota?.total ?? rawQuota?.limit ?? null
    const currentUsage = rawQuota?.currentUsage ?? rawQuota?.used ?? rawQuota?.usage ?? null
    const remainingQuota =
      rawQuota?.remainingQuota ??
      rawQuota?.remaining ??
      (Number.isFinite(totalLimit) && Number.isFinite(currentUsage) ? totalLimit - currentUsage : null)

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

module.exports = router
