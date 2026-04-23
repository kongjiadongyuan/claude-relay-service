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
  DEFAULT_DEVICE_POLL_SECONDS: 5,
  registerDeviceClient: jest.fn(),
  startDeviceAuthorization: jest.fn(),
  exchangeDeviceCode: jest.fn(),
  registerAuthCodeClient: jest.fn(),
  buildAuthorizationUrl: jest.fn(),
  exchangeAuthCode: jest.fn(),
  fetchUserEmail: jest.fn(),
  fetchProfileArn: jest.fn()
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
    kiroOidcClient.registerDeviceClient.mockReset()
    kiroOidcClient.registerDeviceClient.mockResolvedValue({
      clientId: 'device-client-id',
      clientSecret: 'device-client-secret',
      clientSecretExpiresAt: '2099-01-01T00:00:00.000Z',
      clientIdIssuedAt: '2026-04-18T00:00:00.000Z'
    })
    kiroOidcClient.startDeviceAuthorization.mockReset()
    kiroOidcClient.startDeviceAuthorization.mockResolvedValue({
      deviceCode: 'device-code',
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://device.example.test/verify',
      verificationUriComplete: 'https://device.example.test/verify?user_code=ABCD-EFGH',
      expiresIn: 600,
      interval: 5
    })
    kiroOidcClient.exchangeDeviceCode.mockReset()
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
    kiroOidcClient.fetchUserEmail.mockReset()
    kiroOidcClient.fetchUserEmail.mockResolvedValue('')
    kiroOidcClient.fetchProfileArn.mockReset()
    kiroOidcClient.fetchProfileArn.mockResolvedValue('')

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
      publicBaseUrl: 'http://localhost:3011'
    })

    expect(kiroOidcClient.registerAuthCodeClient).toHaveBeenCalledWith({
      region: 'us-east-1',
      redirectUri: 'http://127.0.0.1:3011/oauth/callback',
      issuerUrl: 'https://view.awsapps.com/start'
    })

    expect(kiroOidcClient.buildAuthorizationUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        region: 'us-east-1',
        clientId: 'oidc-client-id',
        redirectUri: 'http://127.0.0.1:3011/oauth/callback',
        state: expect.stringMatching(/^kiro_sess_1712345678901:/),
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
        redirectUri: 'http://127.0.0.1:3011/oauth/callback',
        issuerUrl: 'https://view.awsapps.com/start',
        state: expect.stringMatching(/^kiro_sess_1712345678901:/),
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

  test('defaults auth-code redirect uris to a loopback callback when no public base url is provided', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(17123456789015)

    await kiroAuthSessionService.startLoginSession({
      method: 'builder_id',
      mode: 'auth_code',
      name: 'Local Builder'
    })

    expect(kiroOidcClient.registerAuthCodeClient).toHaveBeenCalledWith(
      expect.objectContaining({
        redirectUri: 'http://127.0.0.1:3000/oauth/callback'
      })
    )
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

  test('creates an IDC device-code session with verification metadata and polling state', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1712345678904)

    const session = await kiroAuthSessionService.startLoginSession({
      method: 'idc',
      mode: 'device_code',
      name: 'IDC Device Flow',
      description: 'AWS IDC tenant login',
      accountType: 'group',
      groupId: 'group_1',
      groupIds: ['group_1'],
      startUrl: 'https://d-example.awsapps.com/start',
      region: 'us-west-2'
    })

    expect(kiroOidcClient.registerDeviceClient).toHaveBeenCalledWith({
      region: 'us-west-2'
    })
    expect(kiroOidcClient.startDeviceAuthorization).toHaveBeenCalledWith({
      region: 'us-west-2',
      clientId: 'device-client-id',
      clientSecret: 'device-client-secret',
      startUrl: 'https://d-example.awsapps.com/start'
    })

    expect(mockRedis.setKiroLoginSession).toHaveBeenCalledWith(
      'kiro_sess_1712345678904',
      expect.objectContaining({
        sessionId: 'kiro_sess_1712345678904',
        status: 'pending',
        method: 'idc',
        mode: 'device_code',
        name: 'IDC Device Flow',
        description: 'AWS IDC tenant login',
        accountType: 'group',
        groupId: 'group_1',
        groupIds: ['group_1'],
        startUrl: 'https://d-example.awsapps.com/start',
        region: 'us-west-2',
        authUrl: 'https://device.example.test/verify?user_code=ABCD-EFGH',
        verificationUrl: 'https://device.example.test/verify',
        verificationUri: 'https://device.example.test/verify',
        verificationUriComplete: 'https://device.example.test/verify?user_code=ABCD-EFGH',
        userCode: 'ABCD-EFGH',
        deviceCode: 'device-code',
        clientId: 'device-client-id',
        clientSecret: 'device-client-secret',
        intervalSeconds: 5,
        nextPollAt: '2024-04-05T19:34:43.904Z',
        expiresAt: '2024-04-05T19:44:38.904Z'
      }),
      900
    )

    expect(session).toEqual(
      expect.objectContaining({
        sessionId: 'kiro_sess_1712345678904',
        status: 'pending',
        method: 'idc',
        mode: 'device_code',
        authUrl: 'https://device.example.test/verify?user_code=ABCD-EFGH',
        verificationUrl: 'https://device.example.test/verify',
        verificationUri: 'https://device.example.test/verify',
        verificationUriComplete: 'https://device.example.test/verify?user_code=ABCD-EFGH',
        userCode: 'ABCD-EFGH',
        intervalSeconds: 5,
        nextPollAt: '2024-04-05T19:34:43.904Z'
      })
    )
    expect(session).not.toHaveProperty('deviceCode')
    expect(session).not.toHaveProperty('clientSecret')
  })

  test('creates a Builder ID device-code session without requiring a start url', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(17123456789045)

    const session = await kiroAuthSessionService.startLoginSession({
      method: 'builder_id',
      mode: 'device_code',
      name: 'Builder Device Flow',
      description: 'Builder device authorization',
      accountType: 'shared',
      region: 'us-east-1'
    })

    expect(kiroOidcClient.registerDeviceClient).toHaveBeenCalledWith({
      region: 'us-east-1'
    })
    expect(kiroOidcClient.startDeviceAuthorization).toHaveBeenCalledWith({
      region: 'us-east-1',
      clientId: 'device-client-id',
      clientSecret: 'device-client-secret',
      startUrl: 'https://view.awsapps.com/start'
    })

    expect(mockRedis.setKiroLoginSession).toHaveBeenCalledWith(
      'kiro_sess_17123456789045',
      expect.objectContaining({
        sessionId: 'kiro_sess_17123456789045',
        status: 'pending',
        method: 'builder_id',
        mode: 'device_code',
        name: 'Builder Device Flow',
        description: 'Builder device authorization',
        accountType: 'shared',
        startUrl: 'https://view.awsapps.com/start',
        region: 'us-east-1',
        verificationUri: 'https://device.example.test/verify',
        verificationUriComplete: 'https://device.example.test/verify?user_code=ABCD-EFGH',
        userCode: 'ABCD-EFGH'
      }),
      900
    )

    expect(session).toEqual(
      expect.objectContaining({
        sessionId: 'kiro_sess_17123456789045',
        status: 'pending',
        method: 'builder_id',
        mode: 'device_code',
        startUrl: 'https://view.awsapps.com/start',
        verificationUri: 'https://device.example.test/verify',
        verificationUriComplete: 'https://device.example.test/verify?user_code=ABCD-EFGH',
        userCode: 'ABCD-EFGH'
      })
    )
  })

  test('keeps a device-code session pending when the upstream exchange is still awaiting authorization', async () => {
    await mockRedis.setKiroLoginSession('sess_device_pending', {
      sessionId: 'sess_device_pending',
      status: 'pending',
      method: 'idc',
      mode: 'device_code',
      name: 'IDC Pending Flow',
      region: 'us-west-2',
      startUrl: 'https://d-example.awsapps.com/start',
      deviceCode: 'device-code',
      clientId: 'device-client-id',
      clientSecret: 'device-client-secret',
      intervalSeconds: 5,
      nextPollAt: '2024-04-05T19:34:40.000Z',
      expiresAt: '2099-01-01T00:00:00.000Z'
    })

    kiroOidcClient.exchangeDeviceCode.mockResolvedValue({
      status: 'authorization_pending'
    })

    const result = await kiroAuthSessionService.getLoginSessionStatus('sess_device_pending', {
      now: Date.parse('2024-04-05T19:34:45.000Z')
    })

    expect(kiroOidcClient.exchangeDeviceCode).toHaveBeenCalledWith({
      region: 'us-west-2',
      clientId: 'device-client-id',
      clientSecret: 'device-client-secret',
      deviceCode: 'device-code'
    })
    expect(mockRedis.updateKiroLoginSession).toHaveBeenCalledWith(
      'sess_device_pending',
      expect.objectContaining({
        status: 'pending',
        lastPollStatus: 'authorization_pending',
        lastPollAt: '2024-04-05T19:34:45.000Z',
        nextPollAt: '2024-04-05T19:34:50.000Z'
      })
    )
    expect(result).toEqual(
      expect.objectContaining({
        sessionId: 'sess_device_pending',
        status: 'pending',
        lastPollStatus: 'authorization_pending',
        nextPollAt: '2024-04-05T19:34:50.000Z'
      })
    )
  })

  test('backs off the next device-code poll when upstream asks for slow_down', async () => {
    await mockRedis.setKiroLoginSession('sess_device_slow', {
      sessionId: 'sess_device_slow',
      status: 'pending',
      method: 'idc',
      mode: 'device_code',
      region: 'us-west-2',
      startUrl: 'https://d-example.awsapps.com/start',
      deviceCode: 'device-code',
      clientId: 'device-client-id',
      clientSecret: 'device-client-secret',
      intervalSeconds: 5,
      nextPollAt: '2024-04-05T19:34:40.000Z',
      expiresAt: '2099-01-01T00:00:00.000Z'
    })

    kiroOidcClient.exchangeDeviceCode.mockResolvedValue({
      status: 'slow_down'
    })

    const result = await kiroAuthSessionService.getLoginSessionStatus('sess_device_slow', {
      now: Date.parse('2024-04-05T19:34:45.000Z')
    })

    expect(mockRedis.updateKiroLoginSession).toHaveBeenCalledWith(
      'sess_device_slow',
      expect.objectContaining({
        status: 'pending',
        lastPollStatus: 'slow_down',
        intervalSeconds: 10,
        nextPollAt: '2024-04-05T19:34:55.000Z'
      })
    )
    expect(result).toEqual(
      expect.objectContaining({
        sessionId: 'sess_device_slow',
        status: 'pending',
        lastPollStatus: 'slow_down',
        intervalSeconds: 10,
        nextPollAt: '2024-04-05T19:34:55.000Z'
      })
    )
  })

  test('normalizes stored device-code poll intervals back into numbers when sessions are reloaded', async () => {
    await mockRedis.setKiroLoginSession('sess_device_string_interval', {
      sessionId: 'sess_device_string_interval',
      status: 'pending',
      method: 'builder_id',
      mode: 'device_code',
      region: 'us-east-1',
      startUrl: 'https://view.awsapps.com/start',
      deviceCode: 'device-code',
      clientId: 'device-client-id',
      clientSecret: 'device-client-secret',
      intervalSeconds: '5',
      nextPollAt: '2099-01-01T00:00:00.000Z',
      expiresAt: '2099-01-01T00:10:00.000Z'
    })

    const result = await kiroAuthSessionService.getLoginSessionStatus(
      'sess_device_string_interval',
      {
        now: Date.parse('2024-04-05T19:34:41.000Z')
      }
    )

    expect(result).toEqual(
      expect.objectContaining({
        sessionId: 'sess_device_string_interval',
        status: 'pending',
        intervalSeconds: 5
      })
    )
  })

  test('completes a device-code session when polling returns tokens and persists the canonical account payload', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1712345678912)

    await mockRedis.setKiroLoginSession('sess_device_success', {
      sessionId: 'sess_device_success',
      status: 'pending',
      method: 'idc',
      mode: 'device_code',
      name: 'IDC Success Flow',
      description: 'Device authorization success',
      accountType: 'group',
      groupId: 'group_1',
      groupIds: ['group_1'],
      region: 'us-west-2',
      startUrl: 'https://d-example.awsapps.com/start',
      deviceCode: 'device-code',
      clientId: 'device-client-id',
      clientSecret: 'device-client-secret',
      intervalSeconds: 5,
      nextPollAt: '2024-04-05T19:34:40.000Z',
      expiresAt: '2099-01-01T00:00:00.000Z'
    })

    kiroOidcClient.exchangeDeviceCode.mockResolvedValue({
      status: 'success',
      data: {
        accessToken: 'device-access-token',
        refreshToken: 'device-refresh-token',
        expiresIn: 3600
      }
    })

    const upsertFromAuthSessionSpy = jest
      .spyOn(kiroAccountService, 'upsertFromAuthSession')
      .mockResolvedValue({
        id: 'kiro_device_completed_1',
        authenticationMethod: 'idc'
      })

    const result = await kiroAuthSessionService.getLoginSessionStatus('sess_device_success', {
      now: Date.parse('2024-04-05T19:34:45.000Z')
    })

    expect(upsertFromAuthSessionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        authenticationMethod: 'idc',
        method: 'idc',
        name: 'IDC Success Flow',
        description: 'Device authorization success',
        accountType: 'group',
        groupId: 'group_1',
        groupIds: ['group_1'],
        status: 'active',
        schedulable: 'true',
        accessToken: 'device-access-token',
        refreshToken: 'device-refresh-token',
        tokenExpiresAt: '2024-04-05T20:34:45.000Z',
        clientId: 'device-client-id',
        clientSecret: 'device-client-secret',
        region: 'us-west-2',
        startUrl: 'https://d-example.awsapps.com/start'
      })
    )

    expect(mockRedis.updateKiroLoginSession).toHaveBeenCalledWith(
      'sess_device_success',
      expect.objectContaining({
        status: 'completed',
        accountId: 'kiro_device_completed_1',
        completedAt: '2024-04-05T19:34:45.000Z',
        tokenExpiresAt: '2024-04-05T20:34:45.000Z',
        error: '',
        lastPollStatus: 'success',
        lastPollAt: '2024-04-05T19:34:45.000Z',
        clientSecret: ''
      })
    )

    expect(result).toEqual(
      expect.objectContaining({
        sessionId: 'sess_device_success',
        status: 'completed',
        accountId: 'kiro_device_completed_1'
      })
    )
  })

  test('completes a Builder ID device-code session without attempting profile discovery', async () => {
    await mockRedis.setKiroLoginSession('sess_builder_device_success', {
      sessionId: 'sess_builder_device_success',
      status: 'pending',
      method: 'builder_id',
      mode: 'device_code',
      name: 'Builder Device Success',
      description: 'Builder device authorization success',
      accountType: 'shared',
      region: 'us-east-1',
      startUrl: 'https://view.awsapps.com/start',
      deviceCode: 'device-code',
      clientId: 'device-client-id',
      clientSecret: 'device-client-secret',
      intervalSeconds: 5,
      nextPollAt: '2024-04-05T19:34:40.000Z',
      expiresAt: '2099-01-01T00:00:00.000Z'
    })

    kiroOidcClient.exchangeDeviceCode.mockResolvedValue({
      status: 'success',
      data: {
        accessToken: 'builder-device-access-token',
        refreshToken: 'builder-device-refresh-token',
        expiresIn: 3600
      }
    })
    kiroOidcClient.fetchUserEmail.mockResolvedValue('builder@example.test')

    const upsertFromAuthSessionSpy = jest
      .spyOn(kiroAccountService, 'upsertFromAuthSession')
      .mockResolvedValue({
        id: 'kiro_builder_device_completed_1',
        authenticationMethod: 'builder_id'
      })

    const result = await kiroAuthSessionService.getLoginSessionStatus(
      'sess_builder_device_success',
      {
        now: Date.parse('2024-04-05T19:34:45.000Z')
      }
    )

    expect(kiroOidcClient.fetchUserEmail).toHaveBeenCalledWith({
      accessToken: 'builder-device-access-token',
      clientId: 'device-client-id',
      refreshToken: 'builder-device-refresh-token',
      region: 'us-east-1'
    })
    expect(kiroOidcClient.fetchProfileArn).not.toHaveBeenCalled()
    expect(upsertFromAuthSessionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        authenticationMethod: 'builder_id',
        method: 'builder_id',
        name: 'Builder Device Success',
        description: 'Builder device authorization success',
        status: 'active',
        schedulable: 'true',
        accessToken: 'builder-device-access-token',
        refreshToken: 'builder-device-refresh-token',
        tokenExpiresAt: '2024-04-05T20:34:45.000Z',
        clientId: 'device-client-id',
        clientSecret: 'device-client-secret',
        region: 'us-east-1',
        startUrl: 'https://view.awsapps.com/start',
        ownerEmail: 'builder@example.test'
      })
    )
    expect(result).toEqual(
      expect.objectContaining({
        sessionId: 'sess_builder_device_success',
        status: 'completed',
        accountId: 'kiro_builder_device_completed_1'
      })
    )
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
      state: 'sess_123:expected-state',
      codeVerifier: 'stored-code-verifier',
      codeChallenge: 'stored-code-challenge',
      redirectUri: 'http://127.0.0.1:3011/oauth/callback',
      clientId: 'oidc-client-id',
      clientSecret: 'oidc-client-secret',
      expiresAt: '2099-01-01T00:00:00.000Z'
    })

    const result = await kiroAuthSessionService.completeLoginSession({
      sessionId: 'sess_123',
      query: { code: 'auth-code', state: 'sess_123:wrong-state' }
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
      state: 'sess_456:opaque-state',
      codeVerifier: 'stored-code-verifier',
      codeChallenge: 'stored-code-challenge',
      redirectUri: 'http://127.0.0.1:3011/oauth/callback',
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
      query: { code: 'auth-code', state: 'sess_456:opaque-state' }
    })

    expect(kiroOidcClient.exchangeAuthCode).toHaveBeenCalledWith({
      region: 'us-east-1',
      clientId: 'oidc-client-id',
      clientSecret: 'oidc-client-secret',
      code: 'auth-code',
      codeVerifier: 'stored-code-verifier',
      redirectUri: 'http://127.0.0.1:3011/oauth/callback'
    })

    expect(upsertFromAuthSessionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        authenticationMethod: 'builder_id',
        method: 'builder_id',
        name: 'Browser Flow',
        accountType: 'shared',
        status: 'active',
        schedulable: 'true',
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

  test('does not invent token expiry metadata when the auth-code exchange omits expiresIn', async () => {
    await mockRedis.setKiroLoginSession('sess_no_expiry', {
      sessionId: 'sess_no_expiry',
      status: 'pending',
      method: 'builder_id',
      mode: 'auth_code',
      name: 'No Expiry Flow',
      region: 'us-east-1',
      startUrl: 'https://view.awsapps.com/start',
      state: 'sess_no_expiry:opaque-state',
      codeVerifier: 'stored-code-verifier',
      redirectUri: 'http://127.0.0.1:3011/oauth/callback',
      clientId: 'oidc-client-id',
      clientSecret: 'oidc-client-secret',
      expiresAt: '2099-01-01T00:00:00.000Z'
    })

    kiroOidcClient.exchangeAuthCode.mockResolvedValue({
      accessToken: 'access-token',
      refreshToken: 'refresh-token'
    })

    const upsertFromAuthSessionSpy = jest
      .spyOn(kiroAccountService, 'upsertFromAuthSession')
      .mockResolvedValue({ id: 'kiro_completed_2', authenticationMethod: 'builder_id' })

    await kiroAuthSessionService.completeLoginSession({
      sessionId: 'sess_no_expiry',
      query: { code: 'auth-code', state: 'sess_no_expiry:opaque-state' }
    })

    expect(upsertFromAuthSessionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        tokenExpiresAt: ''
      })
    )

    expect(mockRedis.updateKiroLoginSession).toHaveBeenCalledWith(
      'sess_no_expiry',
      expect.objectContaining({
        tokenExpiresAt: ''
      })
    )
  })

  test('resolves the target session from state when the callback omits sessionId', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1712345678911)

    await mockRedis.setKiroLoginSession('sess_state_lookup', {
      sessionId: 'sess_state_lookup',
      status: 'pending',
      method: 'builder_id',
      mode: 'auth_code',
      name: 'State Lookup Flow',
      region: 'us-east-1',
      startUrl: 'https://view.awsapps.com/start',
      state: 'sess_state_lookup:opaque-state',
      codeVerifier: 'stored-code-verifier',
      redirectUri: 'http://127.0.0.1:3011/oauth/callback',
      clientId: 'oidc-client-id',
      clientSecret: 'oidc-client-secret',
      expiresAt: '2099-01-01T00:00:00.000Z'
    })

    kiroOidcClient.exchangeAuthCode.mockResolvedValue({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      expiresIn: 3600
    })

    jest.spyOn(kiroAccountService, 'upsertFromAuthSession').mockResolvedValue({
      id: 'kiro_completed_state',
      authenticationMethod: 'builder_id'
    })

    const result = await kiroAuthSessionService.completeLoginSession({
      query: { code: 'auth-code', state: 'sess_state_lookup:opaque-state' }
    })

    expect(kiroOidcClient.exchangeAuthCode).toHaveBeenCalledWith(
      expect.objectContaining({
        redirectUri: 'http://127.0.0.1:3011/oauth/callback'
      })
    )
    expect(result).toEqual(
      expect.objectContaining({
        sessionId: 'sess_state_lookup',
        status: 'completed',
        accountId: 'kiro_completed_state'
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

  test('does not leak placeholder example.invalid URLs from the pending-session helper', () => {
    const session = kiroAuthSessionService._test.buildPendingSession({
      method: 'builder_id',
      mode: 'auth_code',
      name: 'Pending Session',
      now: 1712345678900,
      sessionId: 'sess_pending'
    })

    expect(session).toEqual(
      expect.objectContaining({
        sessionId: 'sess_pending',
        authUrl: '',
        verificationUrl: ''
      })
    )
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
