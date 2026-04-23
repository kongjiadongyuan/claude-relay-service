const express = require('express')
const kiroAccountService = require('../../services/account/kiroAccountService')
const logger = require('../../utils/logger')

const router = express.Router()

router.get('/', async (_req, res) => {
  try {
    const accounts = await kiroAccountService.getAllAccounts()
    return res.json({ success: true, data: accounts })
  } catch (error) {
    logger.error('❌ Failed to get Kiro accounts:', error)
    return res.status(500).json({ success: false, error: error.message })
  }
})

module.exports = router
