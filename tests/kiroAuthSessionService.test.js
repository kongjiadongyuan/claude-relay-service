jest.mock('../src/models/redis', () => ({
  getAllKiroAccounts: jest.fn()
}))

describe('kiroAuthSessionService', () => {
  let kiroAuthSessionService

  beforeEach(() => {
    jest.resetModules()
    jest.restoreAllMocks()
    kiroAuthSessionService = require('../src/services/account/kiroAuthSessionService')
  })

  test('starts a pending Builder ID auth-code session with an auth URL', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1712345678901)

    const session = await kiroAuthSessionService.startLoginSession({
      method: 'builder_id',
      mode: 'auth_code',
      name: 'Kiro Builder'
    })

    expect(session).toEqual({
      sessionId: 'kiro_sess_1712345678901',
      status: 'pending',
      method: 'builder_id',
      mode: 'auth_code',
      name: 'Kiro Builder',
      startUrl: '',
      region: '',
      authUrl: 'https://example.invalid/authorize',
      verificationUrl: ''
    })
  })

  test('returns pending status for an existing login session', async () => {
    const status = await kiroAuthSessionService.getLoginSessionStatus('sess_123')

    expect(status).toEqual({
      sessionId: 'sess_123',
      status: 'pending'
    })
  })

  test('imports manual credentials and returns the imported account metadata', async () => {
    const result = await kiroAuthSessionService.importCredentials({
      method: 'manual',
      accessToken: 'token'
    })

    expect(result).toEqual({
      accountId: 'kiro_imported_1',
      imported: true,
      method: 'manual'
    })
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
    jest.spyOn(Date, 'now').mockReturnValue(1712345678902)

    const account = await kiroAccountService.upsertFromAuthSession({
      method: 'builder-id'
    })

    expect(account).toEqual({
      id: 'kiro_1712345678902',
      authenticationMethod: 'builder_id'
    })
  })

  test('keeps builder_id as the canonical normalized method during auth-session upserts', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1712345678903)

    const account = await kiroAccountService.upsertFromAuthSession({
      method: 'builder_id'
    })

    expect(account).toEqual({
      id: 'kiro_1712345678903',
      authenticationMethod: 'builder_id'
    })
  })
})
