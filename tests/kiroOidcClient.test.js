jest.mock('axios', () => ({
  post: jest.fn()
}))

const axios = require('axios')
const {
  buildAuthorizationUrl,
  buildOidcHeaders,
  exchangeDeviceCode,
  registerAuthCodeClient,
  registerDeviceClient,
  BUILDER_ID_START_URL,
  DEFAULT_OIDC_REGION
} = require('../src/services/account/kiroOidcClient')

describe('kiroOidcClient', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  test('buildAuthorizationUrl uses region-specific endpoints and PKCE query parameters', () => {
    const authorizationUrl = buildAuthorizationUrl({
      region: 'eu-west-1',
      clientId: 'client-123',
      redirectUri: 'https://example.test/callback',
      scopes: 'codewhisperer:completions,codewhisperer:analysis,codewhisperer:conversations',
      state: 'state-abc',
      codeChallenge: 'challenge-xyz'
    })

    const parsedUrl = new URL(authorizationUrl)
    expect(`${parsedUrl.origin}${parsedUrl.pathname}`).toBe(
      'https://oidc.eu-west-1.amazonaws.com/authorize'
    )
    expect(parsedUrl.searchParams.get('response_type')).toBe('code')
    expect(parsedUrl.searchParams.get('client_id')).toBe('client-123')
    expect(parsedUrl.searchParams.get('redirect_uri')).toBe('https://example.test/callback')
    expect(parsedUrl.searchParams.get('scopes')).toBe(
      'codewhisperer:completions,codewhisperer:analysis,codewhisperer:conversations'
    )
    expect(parsedUrl.searchParams.get('state')).toBe('state-abc')
    expect(parsedUrl.searchParams.get('code_challenge')).toBe('challenge-xyz')
    expect(parsedUrl.searchParams.get('code_challenge_method')).toBe('S256')
  })

  test('buildAuthorizationUrl rejects invalid region strings', () => {
    expect(() =>
      buildAuthorizationUrl({
        region: 'us-east-1@evil.com',
        clientId: 'client-123',
        redirectUri: 'https://example.test/callback',
        scopes: 'codewhisperer:completions',
        state: 'state-abc',
        codeChallenge: 'challenge-xyz'
      })
    ).toThrow(/region/i)
  })

  test('registerDeviceClient sends CodeWhisperer scopes', async () => {
    axios.post.mockResolvedValueOnce({
      status: 200,
      data: { clientId: 'device-client' }
    })

    await registerDeviceClient({ region: 'eu-west-1' })

    expect(axios.post).toHaveBeenCalledWith(
      'https://oidc.eu-west-1.amazonaws.com/client/register',
      {
        clientName: 'Kiro IDE',
        clientType: 'public',
        scopes: [
          'codewhisperer:completions',
          'codewhisperer:analysis',
          'codewhisperer:conversations',
          'codewhisperer:transformations',
          'codewhisperer:taskassist'
        ],
        grantTypes: ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token']
      },
      expect.any(Object)
    )
  })

  test('registerAuthCodeClient sends CodeWhisperer scopes', async () => {
    axios.post.mockResolvedValueOnce({
      status: 200,
      data: { clientId: 'auth-code-client' }
    })

    await registerAuthCodeClient({
      region: 'eu-west-1',
      redirectUri: 'https://example.test/callback',
      issuerUrl: 'https://example.awsapps.com/start'
    })

    expect(axios.post).toHaveBeenCalledWith(
      'https://oidc.eu-west-1.amazonaws.com/client/register',
      {
        clientName: 'Kiro IDE',
        clientType: 'public',
        scopes: [
          'codewhisperer:completions',
          'codewhisperer:analysis',
          'codewhisperer:conversations',
          'codewhisperer:transformations',
          'codewhisperer:taskassist'
        ],
        grantTypes: ['authorization_code', 'refresh_token'],
        redirectUris: ['https://example.test/callback'],
        issuerUrl: 'https://example.awsapps.com/start'
      },
      expect.any(Object)
    )
  })

  test('registerAuthCodeClient uses BUILDER_ID_START_URL fallback for missing issuerUrl', async () => {
    axios.post.mockResolvedValueOnce({
      status: 200,
      data: { clientId: 'auth-code-client' }
    })

    await registerAuthCodeClient({
      region: 'eu-west-1',
      redirectUri: 'https://example.test/callback'
    })

    expect(axios.post).toHaveBeenCalledWith(
      'https://oidc.eu-west-1.amazonaws.com/client/register',
      expect.objectContaining({
        issuerUrl: BUILDER_ID_START_URL
      }),
      expect.any(Object)
    )
  })

  test('exchangeDeviceCode maps authorization_pending and slow_down into typed results', async () => {
    axios.post
      .mockResolvedValueOnce({
        status: 400,
        data: {
          error: 'authorization_pending'
        }
      })
      .mockResolvedValueOnce({
        status: 400,
        data: {
          error: 'slow_down'
        }
      })

    await expect(
      exchangeDeviceCode({
        region: DEFAULT_OIDC_REGION,
        clientId: 'device-client-id',
        clientSecret: 'device-client-secret',
        deviceCode: 'device-code-1'
      })
    ).resolves.toEqual({ status: 'authorization_pending' })

    await expect(
      exchangeDeviceCode({
        region: DEFAULT_OIDC_REGION,
        clientId: 'device-client-id',
        clientSecret: 'device-client-secret',
        deviceCode: 'device-code-2'
      })
    ).resolves.toEqual({ status: 'slow_down' })

    const firstCallConfig = axios.post.mock.calls[0][2]
    expect(firstCallConfig.timeout).toBe(30000)
    const expectedHeaders = buildOidcHeaders()
    expect(firstCallConfig.headers).toEqual(
      expect.objectContaining({
        'Content-Type': 'application/json',
        'amz-sdk-request': expectedHeaders['amz-sdk-request'],
        'amz-sdk-invocation-id': expect.any(String)
      })
    )
    expect(firstCallConfig.headers['x-amz-user-agent']).toBe(expectedHeaders['x-amz-user-agent'])
    expect(firstCallConfig.headers['User-Agent']).toBe(expectedHeaders['User-Agent'])
    expect(firstCallConfig.validateStatus(200)).toBe(true)
    expect(firstCallConfig.validateStatus(400)).toBe(true)

    expect(axios.post).toHaveBeenNthCalledWith(
      1,
      'https://oidc.us-east-1.amazonaws.com/token',
      {
        clientId: 'device-client-id',
        clientSecret: 'device-client-secret',
        deviceCode: 'device-code-1',
        grantType: 'urn:ietf:params:oauth:grant-type:device_code'
      },
      expect.any(Object)
    )
  })

  test('exchangeDeviceCode rejects non-mapped token errors', async () => {
    axios.post.mockResolvedValueOnce({
      status: 400,
      data: {
        error: 'invalid_grant'
      }
    })

    await expect(
      exchangeDeviceCode({
        region: DEFAULT_OIDC_REGION,
        clientId: 'device-client-id',
        clientSecret: 'device-client-secret',
        deviceCode: 'device-code-3'
      })
    ).rejects.toMatchObject({ statusCode: 400 })
  })

  test('exchangeDeviceCode does not map pending errors when status is not 400', async () => {
    axios.post.mockResolvedValueOnce({
      status: 200,
      data: {
        error: 'slow_down'
      }
    })

    await expect(
      exchangeDeviceCode({
        region: DEFAULT_OIDC_REGION,
        clientId: 'device-client-id',
        clientSecret: 'device-client-secret',
        deviceCode: 'device-code-4'
      })
    ).rejects.toMatchObject({ statusCode: 200 })
  })

  test('buildOidcHeaders emits reference-style fingerprinted OIDC headers', () => {
    const headers = buildOidcHeaders({
      invocationId: '00000000-0000-4000-8000-000000000000'
    })

    expect(headers).toEqual(
      expect.objectContaining({
        'Content-Type': 'application/json',
        'amz-sdk-request': 'attempt=1; max=4',
        'amz-sdk-invocation-id': '00000000-0000-4000-8000-000000000000'
      })
    )
    expect(headers['x-amz-user-agent']).toMatch(/^aws-sdk-js\/3\.\d+\.\d+ KiroIDE$/)
    expect(headers['User-Agent']).toMatch(
      /^aws-sdk-js\/3\.\d+\.\d+ ua\/2\.1 os\/(darwin|windows|linux)#[^ ]+ lang\/js md\/nodejs#[^ ]+ api\/sso-oidc#3\.\d+\.\d+ m\/E KiroIDE$/
    )
  })
})
