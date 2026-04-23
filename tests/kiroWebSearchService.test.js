jest.mock('axios', () => ({
  post: jest.fn()
}))

jest.mock('../src/utils/proxyHelper', () => ({
  createProxyAgent: jest.fn(() => null)
}))

const axios = require('axios')
const webSearch = require('../src/services/relay/kiroWebSearchService')

describe('kiroWebSearchService', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    webSearch.resetCachedStateForTests()
  })

  test('intercepts single-tool web_search requests and extracts the query text', async () => {
    const intercepted = await webSearch.maybeHandle({
      body: {
        tools: [{ name: 'web_search', description: 'search', input_schema: { type: 'object' } }],
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: 'Perform a web search for the query: latest kiro pricing'
              }
            ]
          }
        ]
      }
    })

    expect(intercepted.intercepted).toBe(true)
    expect(intercepted.query).toBe('latest kiro pricing')
  })

  test('does not intercept mixed or non-web_search tool requests', async () => {
    const mixed = await webSearch.maybeHandle({
      body: {
        tools: [
          { name: 'web_search', description: 'search', input_schema: { type: 'object' } },
          { name: 'shell', description: 'run shell', input_schema: { type: 'object' } }
        ]
      }
    })
    const differentTool = await webSearch.maybeHandle({
      body: {
        tools: [{ name: 'shell', description: 'run shell', input_schema: { type: 'object' } }]
      }
    })

    expect(mixed).toEqual({ intercepted: false })
    expect(differentTool).toEqual({ intercepted: false })
  })

  test('replaces the web_search tool definition with the minimal re-search version', () => {
    const updated = webSearch.replaceWebSearchToolDescription({
      tools: [
        {
          name: 'web_search',
          description: 'original description',
          input_schema: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              locale: { type: 'string' }
            }
          }
        }
      ]
    })

    expect(updated.tools).toEqual([
      {
        name: 'web_search',
        description: expect.stringContaining('Search the web for information'),
        input_schema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'The search query to execute'
            }
          },
          required: ['query'],
          additionalProperties: false
        }
      }
    ])
  })

  test('injects assistant tool_use, tool_result, and follow-up search guidance', () => {
    const updated = webSearch.injectToolResults(
      {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Perform a web search for the query: latest kiro pricing' }
            ]
          }
        ]
      },
      {
        toolUseId: 'srvtoolu_test123',
        query: 'latest kiro pricing',
        results: {
          results: [
            {
              title: 'Kiro pricing',
              url: 'https://example.com/kiro',
              snippet: 'Kiro pricing details'
            }
          ]
        }
      }
    )

    expect(updated.messages).toHaveLength(3)
    expect(updated.messages[1]).toEqual({
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id: 'srvtoolu_test123',
          name: 'web_search',
          input: { query: 'latest kiro pricing' }
        }
      ]
    })
    expect(updated.messages[2].role).toBe('user')
    expect(updated.messages[2].content[0]).toEqual(
      expect.objectContaining({
        type: 'tool_result',
        tool_use_id: 'srvtoolu_test123'
      })
    )
    expect(updated.messages[2].content[1]).toEqual(
      expect.objectContaining({
        type: 'text',
        text: expect.stringContaining('<search_guidance>')
      })
    )
  })

  test('prepends search indicators to a non-streaming Claude response', () => {
    const updated = webSearch.injectSearchIndicatorsInResponse(
      {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: 'Here is the answer.' }]
      },
      [
        {
          toolUseId: 'srvtoolu_test123',
          query: 'latest kiro pricing',
          results: {
            results: [
              {
                title: 'Kiro pricing',
                url: 'https://example.com/kiro',
                snippet: 'Kiro pricing details'
              }
            ]
          }
        }
      ]
    )

    expect(updated.content).toEqual([
      {
        type: 'server_tool_use',
        id: 'srvtoolu_test123',
        name: 'web_search',
        input: { query: 'latest kiro pricing' }
      },
      {
        type: 'web_search_tool_result',
        tool_use_id: 'srvtoolu_test123',
        content: [
          {
            type: 'web_search_result',
            title: 'Kiro pricing',
            url: 'https://example.com/kiro',
            encrypted_content: 'Kiro pricing details',
            page_age: null
          }
        ]
      },
      { type: 'text', text: 'Here is the answer.' }
    ])
  })

  test('passes custom auth-style headers through MCP requests like the reference executor', async () => {
    const account = {
      id: 'kiro-1',
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      clientId: 'client-id',
      apiRegion: 'us-east-1',
      attributes: {
        'header:X-Test-Trace': 'trace-123'
      }
    }

    axios.post
      .mockResolvedValueOnce({
        status: 200,
        data: {
          result: {
            tools: [{ name: 'web_search', description: 'Fetched remote web_search description' }]
          }
        }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: {
          result: {
            content: [{ type: 'text', text: JSON.stringify({ results: [] }) }]
          }
        }
      })

    await webSearch.search(account, 'latest kiro pricing')

    expect(axios.post.mock.calls[0][2].headers['X-Test-Trace']).toBe('trace-123')
    expect(axios.post.mock.calls[1][2].headers['X-Test-Trace']).toBe('trace-123')
  })

  test('search retries retryable MCP failures and caches the fetched tool description', async () => {
    const account = {
      id: 'kiro-1',
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      clientId: 'client-id',
      apiRegion: 'us-east-1'
    }
    const sleep = jest.fn().mockResolvedValue(undefined)

    axios.post
      .mockResolvedValueOnce({
        status: 200,
        data: {
          result: {
            tools: [
              {
                name: 'web_search',
                description: 'Fetched remote web_search description'
              }
            ]
          }
        }
      })
      .mockResolvedValueOnce({
        status: 503,
        data: { message: 'retry later' }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: {
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  results: [
                    {
                      title: 'Kiro pricing',
                      url: 'https://example.com/kiro',
                      snippet: 'Kiro pricing details'
                    }
                  ]
                })
              }
            ]
          }
        }
      })

    const result = await webSearch.search(account, 'latest kiro pricing', {
      axiosClient: axios,
      sleep
    })

    expect(axios.post).toHaveBeenNthCalledWith(
      1,
      'https://q.us-east-1.amazonaws.com/mcp',
      expect.objectContaining({ method: 'tools/list' }),
      expect.objectContaining({
        responseType: 'json',
        headers: expect.objectContaining({
          'amz-sdk-request': 'attempt=1; max=3',
          'User-Agent': expect.stringContaining('api/codewhispererstreaming#')
        })
      })
    )
    expect(axios.post).toHaveBeenNthCalledWith(
      2,
      'https://q.us-east-1.amazonaws.com/mcp',
      expect.objectContaining({
        method: 'tools/call',
        params: expect.objectContaining({
          name: 'web_search',
          arguments: expect.objectContaining({ query: 'latest kiro pricing' })
        })
      }),
      expect.objectContaining({ responseType: 'json' })
    )
    expect(axios.post).toHaveBeenNthCalledWith(
      3,
      'https://q.us-east-1.amazonaws.com/mcp',
      expect.objectContaining({ method: 'tools/call' }),
      expect.objectContaining({ responseType: 'json' })
    )
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(webSearch.getCachedWebSearchDescription()).toBe('Fetched remote web_search description')
    expect(result.results.results[0]).toEqual(expect.objectContaining({ title: 'Kiro pricing' }))

    axios.post.mockReset()
    axios.post.mockResolvedValueOnce({
      status: 200,
      data: {
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ results: [] })
            }
          ]
        }
      }
    })

    await webSearch.search(account, 'another query', {
      axiosClient: axios,
      sleep
    })

    expect(axios.post).toHaveBeenCalledTimes(1)
    expect(axios.post).toHaveBeenCalledWith(
      'https://q.us-east-1.amazonaws.com/mcp',
      expect.objectContaining({ method: 'tools/call' }),
      expect.objectContaining({ responseType: 'json' })
    )
  })

  test('uses streaming-style fingerprint headers for MCP requests to match runtime parity', async () => {
    axios.post
      .mockResolvedValueOnce({
        status: 200,
        data: {
          result: {
            tools: []
          }
        }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: {
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ results: [] })
              }
            ]
          }
        }
      })

    await webSearch.search(
      {
        id: 'kiro-headers',
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
        clientId: 'client-id',
        apiRegion: 'us-east-1'
      },
      'header parity',
      {
        axiosClient: axios,
        sleep: jest.fn()
      }
    )

    expect(axios.post).toHaveBeenNthCalledWith(
      2,
      'https://q.us-east-1.amazonaws.com/mcp',
      expect.objectContaining({ method: 'tools/call' }),
      expect.objectContaining({
        headers: expect.objectContaining({
          'amz-sdk-request': 'attempt=1; max=3',
          'User-Agent': expect.stringContaining('api/codewhispererstreaming#'),
          'x-amz-user-agent': expect.stringContaining('aws-sdk-js/1.0.27')
        })
      })
    )
  })
})
