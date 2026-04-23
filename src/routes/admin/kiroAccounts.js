const express = require('express')
const kiroAccountService = require('../../services/account/kiroAccountService')
const kiroAuthSessionService = require('../../services/account/kiroAuthSessionService')
const logger = require('../../utils/logger')

const router = express.Router()

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== ''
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

    const session = await kiroAuthSessionService.startLoginSession(payload)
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

router.post('/import', async (req, res) => {
  try {
    const payload = req.body || {}

    if (!isNonEmptyString(payload.method)) {
      return res.status(400).json({ success: false, error: 'method is required' })
    }

    const result = await kiroAuthSessionService.importCredentials(payload)
    return res.json({ success: true, data: result })
  } catch (error) {
    logger.error('❌ Failed to import Kiro credentials:', error)
    return res.status(500).json({ success: false, error: error.message })
  }
})

module.exports = router
