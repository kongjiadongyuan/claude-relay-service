const BaseBalanceProvider = require('./baseBalanceProvider')
const kiroAccountService = require('../account/kiroAccountService')
const {
  buildRuntimeHeaders,
  buildUsageLimitsRequest,
  buildListAvailableProfilesRequest,
  extractProfileArn,
  mapUsageLimitsResponse
} = require('../account/kiroRuntimeClient')

function trimString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeAuthenticationMethod(value) {
  const normalized = trimString(value).toLowerCase()
  if (normalized === 'builder-id' || normalized === 'builder_id') {
    return 'builder_id'
  }
  if (normalized === 'idc') {
    return 'idc'
  }
  return normalized || 'manual'
}

class KiroBalanceProvider extends BaseBalanceProvider {
  constructor() {
    super('kiro')
  }

  async queryBalance(account) {
    const preparedAccount = await this.prepareAccount(account)
    const accessToken = trimString(preparedAccount?.accessToken)
    if (!accessToken) {
      throw new Error('Kiro 账户缺少 accessToken')
    }

    let profileArn = trimString(preparedAccount?.profileArn)
    if (!profileArn) {
      profileArn = await this.fetchProfileArn(preparedAccount)
    }

    const request = buildUsageLimitsRequest({
      profileArn,
      apiRegion: preparedAccount?.apiRegion,
      region: preparedAccount?.region
    })
    const response = await this.makeRequest(
      request.url,
      {
        method: 'GET',
        params: request.params,
        headers: buildRuntimeHeaders({
          accessToken,
          clientId: preparedAccount?.clientId,
          refreshToken: preparedAccount?.refreshToken,
          accountId: preparedAccount?.id
        }),
        timeout: 30000
      },
      preparedAccount
    )

    if (!response.success) {
      const detail = response.error || 'unknown error'
      const statusDetail = response.status ? ` (status ${response.status})` : ''
      throw new Error(`Kiro usage limits request failed${statusDetail}: ${detail}`)
    }

    return mapUsageLimitsResponse(response.data || {})
  }

  async prepareAccount(account) {
    let preparedAccount = account && typeof account === 'object' ? account : {}
    if (preparedAccount.id && typeof kiroAccountService.refreshAccountIfNeeded === 'function') {
      await kiroAccountService.refreshAccountIfNeeded(preparedAccount.id).catch(() => null)
    }
    if (preparedAccount.id && typeof kiroAccountService.getAccount === 'function') {
      const refreshedAccount = await kiroAccountService
        .getAccount(preparedAccount.id)
        .catch(() => null)
      if (refreshedAccount && refreshedAccount.id) {
        preparedAccount = refreshedAccount
      }
    }
    return preparedAccount
  }

  async fetchProfileArn(account) {
    if (normalizeAuthenticationMethod(account?.authenticationMethod) === 'builder_id') {
      return ''
    }

    const accessToken = trimString(account?.accessToken)
    if (!accessToken) {
      return ''
    }

    const request = buildListAvailableProfilesRequest({
      apiRegion: account?.apiRegion,
      region: account?.region
    })
    const response = await this.makeRequest(
      request.url,
      {
        method: 'POST',
        data: request.data,
        headers: {
          ...buildRuntimeHeaders({
            accessToken,
            clientId: account?.clientId,
            refreshToken: account?.refreshToken,
            accountId: account?.id
          }),
          'Content-Type': 'application/json'
        },
        timeout: 30000
      },
      account
    )

    if (!response.success) {
      return ''
    }

    return extractProfileArn(response.data)
  }
}

module.exports = KiroBalanceProvider
