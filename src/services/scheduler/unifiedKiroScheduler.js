const redis = require('../../models/redis')
const kiroAccountService = require('../account/kiroAccountService')

async function listSchedulableAccounts({ tempUnavailableMap = {} } = {}) {
  const rawAccounts = await redis.getAllKiroAccounts()

  return rawAccounts
    .map((account) => kiroAccountService.toPublicAccount(account))
    .filter((account) => account.isActive)
    .filter((account) => account.schedulable)
    .filter((account) => !['error', 'blocked', 'unauthorized', 'temp_error'].includes(account.status))
    .filter((account) => !tempUnavailableMap[`kiro:${account.id}`])
}

module.exports = {
  listSchedulableAccounts
}
