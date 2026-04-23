const kiroAccountService = require('./kiroAccountService')
const logger = require('../../utils/logger')

const REFRESH_SWEEP_INTERVAL_MS = 60 * 1000
const REFRESH_LEAD_WINDOW_MS = 20 * 60 * 1000

let refreshTimer = null
let activeRefreshSweepPromise = null

function parseTime(value) {
  if (!value) {
    return null
  }

  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : null
}

function isWithinRefreshLeadWindow(account, now = Date.now()) {
  const expiresAt = parseTime(account?.tokenExpiresAt)

  if (expiresAt === null) {
    return false
  }

  return expiresAt <= now + REFRESH_LEAD_WINDOW_MS
}

async function runRefreshSweep({ now = Date.now() } = {}) {
  if (activeRefreshSweepPromise) {
    return { skipped: true, reason: 'sweep_in_progress' }
  }

  const sweepPromise = (async () => {
    const accounts = await kiroAccountService.reconcileAllAccountStates({ now })

    for (const account of accounts) {
      if (!account.isActive || !['active', 'created', 'temp_error'].includes(account.status)) {
        continue
      }

      if (!isWithinRefreshLeadWindow(account, now)) {
        continue
      }

      try {
        await kiroAccountService.refreshAccountIfNeeded(account.id, { now })
      } catch (error) {
        logger.error(`Kiro refresh sweep failed for account ${account.id}`, error)
      }
    }

    return { skipped: false }
  })()

  activeRefreshSweepPromise = sweepPromise

  return sweepPromise.then(
    (result) => {
      if (activeRefreshSweepPromise === sweepPromise) {
        activeRefreshSweepPromise = null
      }
      return result
    },
    (error) => {
      if (activeRefreshSweepPromise === sweepPromise) {
        activeRefreshSweepPromise = null
      }
      throw error
    }
  )
}

function start() {
  if (refreshTimer) {
    return
  }

  runRefreshSweep().catch((error) => {
    logger.error('Kiro refresh sweep failed during startup', error)
  })

  refreshTimer = setInterval(() => {
    runRefreshSweep().catch((error) => {
      logger.error('Kiro refresh sweep failed during interval run', error)
    })
  }, REFRESH_SWEEP_INTERVAL_MS)

  if (typeof refreshTimer.unref === 'function') {
    refreshTimer.unref()
  }
}

async function stop() {
  if (refreshTimer) {
    clearInterval(refreshTimer)
    refreshTimer = null
  }

  if (activeRefreshSweepPromise) {
    await activeRefreshSweepPromise.catch(() => {})
  }
}

module.exports = {
  REFRESH_LEAD_WINDOW_MS,
  REFRESH_SWEEP_INTERVAL_MS,
  isWithinRefreshLeadWindow,
  start,
  stop,
  runRefreshSweep
}
