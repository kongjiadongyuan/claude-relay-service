const webSearch = require('../src/services/relay/kiroWebSearchService')

describe('kiroWebSearchService', () => {
  test('intercepts single-tool web_search requests', async () => {
    const intercepted = await webSearch.maybeHandle({
      body: {
        tools: [{ name: 'web_search', description: 'search', input_schema: { type: 'object' } }]
      }
    })

    expect(intercepted.intercepted).toBe(true)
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
})
