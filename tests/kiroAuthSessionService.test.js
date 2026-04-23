const kiroLoginSessionStore = new Map()
const kiroAccountStore = new Map()

// Redis-backed spies: in-memory persistence + call tracking.
// Tests should seed the stores rather than stubbing individual methods so behavior
// stays order-independent and mock state cannot leak between tests.
async function baseSetKiroLoginSession(sessionId, sessionData, ttlSeconds = 900) {
  kiroLoginSessionStore.set(sessionId, {
    sessionId,
    ...sessionData,
    ttlSeconds
  })
  return true
}

async function baseGetKiroLoginSession(sessionId) {
  return kiroLoginSessionStore.get(sessionId) || null
}

async function baseUpdateKiroLoginSession(sessionId, updates) {
  const existing = kiroLoginSessionStore.get(sessionId)
  if (!existing) {
    return false
  }

  kiroLoginSessionStore.set(sessionId, {
    ...existing,
    ...updates
  })
  return true
}

async function baseDeleteKiroLoginSession(sessionId) {
  kiroLoginSessionStore.delete(sessionId)
  return true
}

async function baseSetKiroAccount(accountId, accountData) {
  kiroAccountStore.set(accountId, {
    id: accountId,
    ...accountData
  })
  return true
}

async function baseGetKiroAccount(accountId) {
  return kiroAccountStore.get(accountId) || null
}

async function baseGetAllKiroAccounts() {
  return Array.from(kiroAccountStore.values())
}

const mockRedis = {
  setKiroLoginSession: jest.fn(baseSetKiroLoginSession),
  getKiroLoginSession: jest.fn(baseGetKiroLoginSession),
  updateKiroLoginSession: jest.fn(baseUpdateKiroLoginSession),
  deleteKiroLoginSession: jest.fn(baseDeleteKiroLoginSession),
  setKiroAccount: jest.fn(baseSetKiroAccount),
  getKiroAccount: jest.fn(baseGetKiroAccount),
  getAllKiroAccounts: jest.fn(baseGetAllKiroAccounts),
  getClientSafe: jest.fn(() => null)
}

jest.mock('../src/models/redis', () => mockRedis)

jest.mock('../src/utils/logger', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
  success: jest.fn()
}))

jest.mock('../src/services/account/kiroOidcClient', () => ({
  BUILDER_ID_START_URL: 'https://view.awsapps.com/start',
  registerAuthCodeClient: jest.fn(),
  buildAuthorizationUrl: jest.fn(),
  exchangeAuthCode: jest.fn()
}))

describe('kiroAuthSessionService', () => {
  let kiroAuthSessionService
  let kiroOidcClient
  let kiroAccountService

  beforeEach(() => {
    jest.resetModules()
    jest.restoreAllMocks()

    kiroLoginSessionStore.clear()
    kiroAccountStore.clear()

    // Restore base Map-backed behavior for each test to prevent mock leakage.
    mockRedis.setKiroLoginSession.mockReset()
    mockRedis.setKiroLoginSession.mockImplementation(baseSetKiroLoginSession)
    mockRedis.getKiroLoginSession.mockReset()
    mockRedis.getKiroLoginSession.mockImplementation(baseGetKiroLoginSession)
    mockRedis.updateKiroLoginSession.mockReset()
    mockRedis.updateKiroLoginSession.mockImplementation(baseUpdateKiroLoginSession)
    mockRedis.deleteKiroLoginSession.mockReset()
    mockRedis.deleteKiroLoginSession.mockImplementation(baseDeleteKiroLoginSession)
    mockRedis.setKiroAccount.mockReset()
    mockRedis.setKiroAccount.mockImplementation(baseSetKiroAccount)
    mockRedis.getKiroAccount.mockReset()
    mockRedis.getKiroAccount.mockImplementation(baseGetKiroAccount)
    mockRedis.getAllKiroAccounts.mockReset()
    mockRedis.getAllKiroAccounts.mockImplementation(baseGetAllKiroAccounts)
    mockRedis.getClientSafe.mockReset()
    mockRedis.getClientSafe.mockImplementation(() => null)

    kiroOidcClient = require('../src/services/account/kiroOidcClient')
    kiroOidcClient.registerAuthCodeClient.mockReset()
    kiroOidcClient.registerAuthCodeClient.mockResolvedValue({
      clientId: 'oidc-client-id',
      clientSecret: 'oidc-client-secret',
      clientSecretExpiresAt: '2099-01-01T00:00:00.000Z',
      clientIdIssuedAt: '2026-04-18T00:00:00.000Z'
    })
    kiroOidcClient.buildAuthorizationUrl.mockReset()
    kiroOidcClient.buildAuthorizationUrl.mockReturnValue('https://oidc.example.test/authorize')
    kiroOidcClient.exchangeAuthCode.mockReset()

    kiroAccountService = require('../src/services/account/kiroAccountService')
    kiroAuthSessionService = require('../src/services/account/kiroAuthSessionService')
  })

  test('creates a real Builder ID auth-code session with oidc registration and pkce metadata', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1712345678901)

    const session = await kiroAuthSessionService.startLoginSession({
      method: 'builder_id',
      mode: 'auth_code',
      name: 'Kiro Builder',
      region: 'us-east-1',
      publicBaseUrl: 'https://admin.example.test'
    })

    expect(kiroOidcClient.registerAuthCodeClient).toHaveBeenCalledWith({
      region: 'us-east-1',
      redirectUri: 'https://admin.example.test/admin/kiro-accounts/oauth/callback?sessionId=kiro_sess_1712345678901',
      issuerUrl: 'https://view.awsapps.com/start'
    })

    expect(kiroOidcClient.buildAuthorizationUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        region: 'us-east-1',
        clientId: 'oidc-client-id',
        redirectUri: 'https://admin.example.test/admin/kiro-accounts/oauth/callback?sessionId=kiro_sess_1712345678901',
        state: expect.any(String),
        codeChallenge: expect.any(String)
      })
    )

    expect(mockRedis.setKiroLoginSession).toHaveBeenCalledWith(
      'kiro_sess_1712345678901',
      expect.objectContaining({
        sessionId: 'kiro_sess_1712345678901',
        status: 'pending',
        method: 'builder_id',
        mode: 'auth_code',
        name: 'Kiro Builder',
        region: 'us-east-1',
        startUrl: 'https://view.awsapps.com/start',
        authUrl: 'https://oidc.example.test/authorize',
        expiresAt: expect.any(String),
        redirectUri: 'https://admin.example.test/admin/kiro-accounts/oauth/callback?sessionId=kiro_sess_1712345678901',
        issuerUrl: 'https://view.awsapps.com/start',
        state: expect.any(String),
        codeVerifier: expect.any(String),
        codeChallenge: expect.any(String),
        clientId: 'oidc-client-id',
        clientSecret: 'oidc-client-secret',
        clientSecretExpiresAt: '2099-01-01T00:00:00.000Z',
        clientIdIssuedAt: '2026-04-18T00:00:00.000Z'
      }),
      900
    )

    expect(session).toEqual(
      expect.objectContaining({
        sessionId: 'kiro_sess_1712345678901',
        status: 'pending',
        method: 'builder_id',
        mode: 'auth_code',
        startUrl: 'https://view.awsapps.com/start',
        authUrl: 'https://oidc.example.test/authorize',
        expiresAt: expect.any(String)
      })
    )
    expect(session).not.toHaveProperty('state')
    expect(session).not.toHaveProperty('codeVerifier')
    expect(session).not.toHaveProperty('clientSecret')
  })

  test('imports manual credentials by creating a persisted created-state account', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1712345678902)

    const result = await kiroAuthSessionService.importCredentials({
      method: 'manual',
      mode: 'manual_import',
      authenticationMethod: 'manual',
      name: 'Manual Smoke',
      refreshToken: 'refresh-token',
      accessToken: 'access-token',
      region: 'us-east-1',
      startUrl: 'https://example.awsapps.com/start'
    })

    expect(mockRedis.setKiroAccount).toHaveBeenCalledWith(
      'kiro_1712345678902',
      expect.objectContaining({
        id: 'kiro_1712345678902',
        name: 'Manual Smoke',
        platform: 'kiro',
        authenticationMethod: 'manual',
        status: 'created',
        isActive: 'true',
        schedulable: 'false',
        refreshToken: 'refresh-token',
        accessToken: 'access-token',
        region: 'us-east-1',
        startUrl: 'https://example.awsapps.com/start'
      })
    )

    expect(result).toEqual({
      accountId: 'kiro_1712345678902',
      imported: true,
      method: 'manual',
      status: 'created'
    })
  })

  test('rejects manual imports that do not include a refresh token', async () => {
    await expect(
      kiroAuthSessionService.importCredentials({
        method: 'manual',
        mode: 'manual_import',
        authenticationMethod: 'manual',
        name: 'Missing Refresh Token'
      })
    ).rejects.toThrow('refreshToken is required')

    expect(mockRedis.setKiroAccount).not.toHaveBeenCalled()
  })

  test('adds a numeric suffix when the base session id already exists', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1712345678905)

    await mockRedis.setKiroLoginSession('kiro_sess_1712345678905', {
      sessionId: 'kiro_sess_1712345678905',
      status: 'pending'
    })

    const session = await kiroAuthSessionService.startLoginSession({
      method: 'builder_id',
      mode: 'auth_code',
      name: 'Collision Retry'
    })

    expect(mockRedis.setKiroLoginSession).toHaveBeenLastCalledWith(
      'kiro_sess_1712345678905_1',
      expect.objectContaining({
        sessionId: 'kiro_sess_1712345678905_1',
        name: 'Collision Retry'
      }),
      900
    )
    expect(session.sessionId).toBe('kiro_sess_1712345678905_1')
  })

  test('fails auth-code completion on state mismatch before exchanging the code', async () => {
    await mockRedis.setKiroLoginSession('sess_123', {
      sessionId: 'sess_123',
      status: 'pending',
      method: 'builder_id',
      mode: 'auth_code',
      name: 'Browser Flow',
      state: 'expected-state',
      codeVerifier: 'stored-code-verifier',
      codeChallenge: 'stored-code-challenge',
      redirectUri: 'https://admin.example.test/admin/kiro-accounts/oauth/callback?sessionId=sess_123',
      clientId: 'oidc-client-id',
      clientSecret: 'oidc-client-secret',
      expiresAt: '2099-01-01T00:00:00.000Z'
    })

    const result = await kiroAuthSessionService.completeLoginSession({
      sessionId: 'sess_123',
      query: { code: 'auth-code', state: 'wrong-state' }
    })

    expect(kiroOidcClient.exchangeAuthCode).not.toHaveBeenCalled()
    expect(mockRedis.updateKiroLoginSession).toHaveBeenCalledWith(
      'sess_123',
      expect.objectContaining({
        status: 'failed',
        error: expect.stringMatching(/state/i),
        state: '',
        codeVerifier: '',
        codeChallenge: '',
        clientSecret: ''
      })
    )

    expect(result).toEqual(
      expect.objectContaining({
        sessionId: 'sess_123',
        status: 'failed',
        error: expect.stringMatching(/state/i)
      })
    )
  })

  test('completes a real auth-code callback exchange and persists the canonical account payload', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1712345678910)

    await mockRedis.setKiroLoginSession('sess_456', {
      sessionId: 'sess_456',
      status: 'pending',
      method: 'builder_id',
      mode: 'auth_code',
      name: 'Browser Flow',
      region: 'us-east-1',
      startUrl: 'https://view.awsapps.com/start',
      state: 'opaque-state',
      codeVerifier: 'stored-code-verifier',
      codeChallenge: 'stored-code-challenge',
      redirectUri: 'https://admin.example.test/admin/kiro-accounts/oauth/callback?sessionId=sess_456',
      clientId: 'oidc-client-id',
      clientSecret: 'oidc-client-secret',
      expiresAt: '2099-01-01T00:00:00.000Z'
    })

    kiroOidcClient.exchangeAuthCode.mockResolvedValue({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      expiresIn: 3600
    })

    const upsertFromAuthSessionSpy = jest
      .spyOn(kiroAccountService, 'upsertFromAuthSession')
      .mockResolvedValue({
        id: 'kiro_completed_1',
        authenticationMethod: 'builder_id'
      })

    const result = await kiroAuthSessionService.completeLoginSession({
      sessionId: 'sess_456',
      query: { code: 'auth-code', state: 'opaque-state' }
    })

    expect(kiroOidcClient.exchangeAuthCode).toHaveBeenCalledWith({
      region: 'us-east-1',
      clientId: 'oidc-client-id',
      clientSecret: 'oidc-client-secret',
      code: 'auth-code',
      codeVerifier: 'stored-code-verifier',
      redirectUri: 'https://admin.example.test/admin/kiro-accounts/oauth/callback?sessionId=sess_456'
    })

    expect(upsertFromAuthSessionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        authenticationMethod: 'builder_id',
        method: 'builder_id',
        name: 'Browser Flow',
        accountType: 'shared',
        status: 'created',
        schedulable: 'false',
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
        tokenExpiresAt: '2024-04-05T20:34:38.910Z',
        clientId: 'oidc-client-id',
        clientSecret: 'oidc-client-secret',
        region: 'us-east-1',
        startUrl: 'https://view.awsapps.com/start'
      })
    )

    expect(mockRedis.updateKiroLoginSession).toHaveBeenCalledWith(
      'sess_456',
      expect.objectContaining({
        status: 'completed',
        accountId: 'kiro_completed_1',
        error: '',
        state: '',
        codeVerifier: '',
        codeChallenge: '',
        clientSecret: ''
      })
    )

    expect(result).toEqual(
      expect.objectContaining({
        sessionId: 'sess_456',
        status: 'completed',
        accountId: 'kiro_completed_1'
      })
    )
  })

  test('returns expired when redis has no stored session record', async () => {
    await expect(kiroAuthSessionService.getLoginSessionStatus('sess_missing')).resolves.toEqual({
      sessionId: 'sess_missing',
      status: 'expired'
    })

    expect(mockRedis.getKiroLoginSession).toHaveBeenCalledWith('sess_missing')
  })
})

describe('kiroAccountService auth-session helpers', () => {
  let kiroAccountService

  beforeEach(() => {
    jest.resetModules()
    jest.restoreAllMocks()
    kiroAccountService = require('../src/services/account/kiroAccountService')
  })

  test('normalizes builder-id and defaults unknown methods to manual', () => {
    expect(kiroAccountService.normalizeAuthenticationMethod('builder-id')).toBe('builder_id')
    expect(kiroAccountService.normalizeAuthenticationMethod('idc')).toBe('idc')
    expect(kiroAccountService.normalizeAuthenticationMethod('anything-else')).toBe('manual')
  })

  test('creates an auth-session account shape using the normalized method', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1712345678903)

    const account = await kiroAccountService.upsertFromAuthSession({
      method: 'builder-id'
    })

    expect(account).toEqual({
      id: 'kiro_1712345678903',
      authenticationMethod: 'builder_id'
    })
  })

  test('keeps builder_id as the canonical normalized method during auth-session upserts', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1712345678904)

    const account = await kiroAccountService.upsertFromAuthSession({
      method: 'builder_id'
    })

    expect(account).toEqual({
      id: 'kiro_1712345678904',
      authenticationMethod: 'builder_id'
    })
  })
})
