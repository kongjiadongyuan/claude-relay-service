const kiroRuntimeClient = require('../src/services/account/kiroRuntimeClient')

describe('kiroRuntimeClient', () => {
  test('builds non-stream runtime headers with the reference runtime retry budget', () => {
    const headers = kiroRuntimeClient.buildRuntimeHeaders({
      accessToken: 'access-token',
      clientId: 'client-a'
    })

    expect(headers.Authorization).toBe('Bearer access-token')
    expect(headers['amz-sdk-request']).toBe('attempt=1; max=1')
    expect(headers['User-Agent']).toContain('api/codewhispererruntime#')
    expect(headers['x-amz-user-agent']).toContain('aws-sdk-js/')
  })

  test('builds deterministic streaming-style headers per account', () => {
    const first = kiroRuntimeClient.buildStreamingHeaders({
      accessToken: 'access-token',
      clientId: 'client-a'
    })
    const second = kiroRuntimeClient.buildStreamingHeaders({
      accessToken: 'access-token',
      clientId: 'client-a'
    })
    const differentAccount = kiroRuntimeClient.buildStreamingHeaders({
      accessToken: 'access-token',
      clientId: 'client-b'
    })

    expect(first.Authorization).toBe('Bearer access-token')
    expect(first['amz-sdk-request']).toBe('attempt=1; max=3')
    expect(first['User-Agent']).toContain('api/codewhispererstreaming#')
    expect(first['x-amz-user-agent']).toContain('aws-sdk-js/')
    expect(first['User-Agent']).toBe(second['User-Agent'])
    expect(first['x-amz-user-agent']).toBe(second['x-amz-user-agent'])
    expect(first['User-Agent']).not.toBe(differentAccount['User-Agent'])
  })

  test('applies custom headers from auth-style attribute maps on top of built-in headers', () => {
    const headers = kiroRuntimeClient.buildStreamingHeaders({
      accessToken: 'access-token',
      clientId: 'client-a',
      attributes: {
        'header:X-Test-Trace': 'trace-123',
        'header:Accept': 'application/custom'
      }
    })

    expect(headers['X-Test-Trace']).toBe('trace-123')
    expect(headers.Accept).toBe('application/custom')
    expect(headers.Authorization).toBe('Bearer access-token')
  })

  test('builds q-first endpoint configs and honors preferred endpoint aliases', () => {
    expect(
      kiroRuntimeClient.getKiroEndpointConfigs({
        profileArn: 'arn:aws:codewhisperer:us-west-2:123456789012:profile/demo'
      })
    ).toEqual([
      expect.objectContaining({
        name: 'AmazonQ',
        origin: 'AI_EDITOR',
        url: 'https://q.us-west-2.amazonaws.com/generateAssistantResponse'
      }),
      expect.objectContaining({
        name: 'CodeWhisperer',
        origin: 'AI_EDITOR',
        url: 'https://codewhisperer.us-west-2.amazonaws.com/generateAssistantResponse'
      })
    ])

    expect(
      kiroRuntimeClient.getKiroEndpointConfigs({
        apiRegion: 'us-east-1',
        preferredEndpoint: 'codewhisperer'
      })[0]
    ).toEqual(
      expect.objectContaining({
        name: 'CodeWhisperer',
        url: 'https://codewhisperer.us-east-1.amazonaws.com/generateAssistantResponse'
      })
    )
  })

  test('prefers explicit apiRegion overrides over the region embedded in profileArn', () => {
    expect(
      kiroRuntimeClient.getKiroEndpointConfigs({
        profileArn: 'arn:aws:codewhisperer:us-west-2:123456789012:profile/demo',
        apiRegion: 'eu-central-1'
      })[0]
    ).toEqual(
      expect.objectContaining({
        name: 'AmazonQ',
        url: 'https://q.eu-central-1.amazonaws.com/generateAssistantResponse'
      })
    )
  })

  test('buildUsageLimitsRequest matches reference query semantics for profile and non-profile requests', () => {
    expect(
      kiroRuntimeClient.buildUsageLimitsRequest({
        profileArn: 'arn:aws:codewhisperer:us-west-2:123456789012:profile/demo'
      })
    ).toEqual({
      url: 'https://q.us-west-2.amazonaws.com/getUsageLimits',
      params: {
        origin: 'AI_EDITOR',
        resourceType: 'AGENTIC_REQUEST',
        profileArn: 'arn:aws:codewhisperer:us-west-2:123456789012:profile/demo'
      }
    })

    expect(kiroRuntimeClient.buildUsageLimitsRequest()).toEqual({
      url: 'https://q.us-east-1.amazonaws.com/getUsageLimits',
      params: {
        origin: 'AI_EDITOR',
        resourceType: 'AGENTIC_REQUEST',
        isEmailRequired: 'true'
      }
    })
  })
})
